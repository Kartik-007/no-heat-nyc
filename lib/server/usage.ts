// Usage counters: how many address checks were run, how many action packs were delivered, how often a pack was copied,
// and the operational counts behind them (paid provider calls, errors and pauses, daily caps, where packs and web
// findings came from, lookups that failed, requests the rate limits refused).
// Counts only. No address, tax lot, IP address, visitor id or anything else that identifies a person or a building is
// ever part of a key or a value: every key is `use:<New York day>:<event>` or `use:total:<event>`, and <event> must be
// one of the names in USAGE_EVENTS below.
//
// Counting never sits on a response's path: trackUsage schedules the writes with Next.js `after()` (they run once the
// response has been sent) and returns at once. Every failure (Redis down, quota used up, called outside a request) is
// swallowed; at most one warning per process is logged, naming no key, value or address. A run collects its counts in
// a UsageTally and writes them in one round trip at the end; bulk-prone events go through countLater (batched).
import { after } from "next/server";
import { nyDayKey } from "./nyday";
import { ERROR_LABELS, PROVIDERS, type ErrorLabel } from "./provider-labels";
import { RedisKV } from "./redis-store";
import { store, type KV } from "./store";

const DAY = 24 * 3600_000;
/** Per-day counters: kept a little over a year, so a year-over-year look is possible. */
const DAY_TTL = 400 * DAY;
/** All-time counters never expire; this TTL is used only by a store without bumpCounters (ten years). */
const TOTAL_TTL = 3650 * DAY;

export const BOROUGH_EVENTS = ["search.manhattan", "search.bronx", "search.brooklyn", "search.queens", "search.staten_island"] as const;
/** Visits: shown flat in each /api/stats row (their original field names). */
export const VISIT_EVENTS = ["search", ...BOROUGH_EVENTS, "run", "pack.copy"] as const;
/** Paid providers: calls made (mirrors the short-lived `stat:<day>:tavily.lane` / `claude.call`) and pauses started. */
export const PROVIDER_EVENTS = ["tavily.lane", "claude.call", "pause.tavily", "pause.claude"] as const;
type ErrEvent = `err.${(typeof PROVIDERS)[number]}.${ErrorLabel}`;
/** Provider failures by provider and label (mirrors `stat:<day>:err.<provider>.<label>`). */
export const ERROR_EVENTS = PROVIDERS.flatMap((p) => ERROR_LABELS.map((l) => `err.${p}.${l}`)) as ErrEvent[];
/** Daily caps (slot taken, refused because the cap was reached, given back) and runs that started paused. */
export const LIMIT_EVENTS = ["cap.web.taken", "cap.web.full", "cap.web.returned", "cap.pack.taken", "cap.pack.full", "cap.pack.returned", "run.paused.provider", "run.paused.store"] as const;
/** Per run: who wrote the action pack, and where the web findings came from (exactly one web.* per run). */
export const OUTCOME_EVENTS = ["pack.claude", "pack.template", "pack.claude_failed", "web.fresh", "web.retry", "web.joined", "web.cache", "web.seed", "web.none"] as const;
/** Friction: lookups that didn't lead straight to a run, and requests the per-visitor limits refused. Counted with
 * countLater (batched per instance), since they can arrive in bulk. */
export const FRICTION_EVENTS = ["lookup.not_found", "lookup.outside_nyc", "lookup.chooser", "ratelimit.free", "ratelimit.run"] as const;

/** Every event that may be counted. Anything else is ignored. Names are stable: they are store keys. */
export const USAGE_EVENTS: readonly UsageEvent[] = [...VISIT_EVENTS, ...PROVIDER_EVENTS, ...ERROR_EVENTS, ...LIMIT_EVENTS, ...OUTCOME_EVENTS, ...FRICTION_EVENTS];
type VisitEvent = (typeof VISIT_EVENTS)[number];
type ProviderEvent = (typeof PROVIDER_EVENTS)[number];
type LimitEvent = (typeof LIMIT_EVENTS)[number];
type OutcomeEvent = (typeof OUTCOME_EVENTS)[number];
type FrictionEvent = (typeof FRICTION_EVENTS)[number];
export type UsageEvent = VisitEvent | ProviderEvent | ErrEvent | LimitEvent | OutcomeEvent | FrictionEvent;
/** The events a browser may report through POST /api/track. */
export const CLIENT_EVENTS: readonly UsageEvent[] = ["pack.copy"];

const KNOWN = new Set<string>(USAGE_EVENTS);
export const isUsageEvent = (e: unknown): e is UsageEvent => typeof e === "string" && KNOWN.has(e);

/** "Staten Island" -> "search.staten_island"; undefined for anything that isn't one of the five boroughs. */
export function boroughEvent(borough: string | undefined): UsageEvent | undefined {
  const e = `search.${(borough ?? "").trim().toLowerCase().replace(/\s+/g, "_")}`;
  return isUsageEvent(e) ? e : undefined;
}

const dayKey = (day: string, e: UsageEvent) => `use:${day}:${e}`;
const totalKey = (e: UsageEvent) => `use:total:${e}`;

const g = globalThis as unknown as { __nhUsageWarned?: boolean; __nhUsageLater?: { buf: Map<string, number>; last: number } };
function warnOnce() {
  if (g.__nhUsageWarned) return;
  g.__nhUsageWarned = true;
  console.warn("[usage] a usage counter could not be written; counting is best effort and the request was not affected");
}

type Entry = { day: string; e: UsageEvent; n: number };

/** The store as used for counters and the stats read: on Redis, a view with its own failure bookkeeping, so a slow or
 * failed counter write never makes the shared store look down to real requests (RedisKV.usageView). */
const forUsage = (kv: KV): KV => (kv instanceof RedisKV ? kv.usageView() : kv);

/** Write counts in one store round trip (one pipeline on Redis: SET NX PX + INCR/INCRBY per day key, INCR/INCRBY per
 * total key). Writes to the shared store also carry whatever countLater has buffered in this instance. Never rejects. */
function write(entries: Entry[], kv: KV): Promise<void> {
  try {
    const all = kv === store ? entries.concat(drainLater()) : entries;
    kv = forUsage(kv);
    // Per event (in first-seen order): its day keys, then its total key.
    const byEvent = new Map<UsageEvent, Map<string, number>>();
    for (const { day, e, n } of all) {
      if (!isUsageEvent(e) || !Number.isFinite(n) || n < 1) continue;
      const days = byEvent.get(e) ?? new Map<string, number>();
      days.set(day, (days.get(day) ?? 0) + Math.floor(n));
      byEvent.set(e, days);
    }
    if (!byEvent.size) return Promise.resolve();
    const items: { key: string; ttlMs?: number; by?: number }[] = [];
    for (const [e, days] of byEvent) {
      let total = 0;
      for (const [day, n] of days) {
        items.push({ key: dayKey(day, e), ttlMs: DAY_TTL, by: n });
        total += n;
      }
      items.push({ key: totalKey(e), by: total });
    }
    const w: Promise<unknown> =
      typeof kv.bumpCounters === "function"
        ? kv.bumpCounters(items)
        : Promise.all(items.map(async (i) => { for (let k = 0; k < (i.by ?? 1); k++) await kv.incr(i.key, i.ttlMs ?? TOTAL_TTL); }));
    return w.then(() => undefined, warnOnce);
  } catch {
    warnOnce();
    return Promise.resolve();
  }
}

/** Run `f` after the response (Next.js `after()`), or in the background outside a request scope. Never throws. */
function later(f: () => Promise<void>): void {
  try {
    try {
      after(f);
    } catch {
      void f();
    }
  } catch {
    // never let counting affect the caller
  }
}

/**
 * Increment the counters now, in one store round trip (one pipeline request on Redis: SET NX PX + INCR for each day
 * key, a plain INCR for each total key). Each event counts once per call (duplicates are dropped). Resolves when done
 * and never rejects (failures are swallowed). For code that already has its own background queue (the agent route's
 * `after()` drain); everything else should call trackUsage.
 */
export function countUsage(events: readonly string[], kv: KV = store, now = new Date()): Promise<void> {
  try {
    const day = nyDayKey(now);
    return write([...new Set(events)].filter(isUsageEvent).map((e) => ({ day, e, n: 1 })), kv);
  } catch {
    warnOnce();
    return Promise.resolve();
  }
}

/** Add `n` to each event's counters now (INCRBY), in one round trip. Never rejects. */
export function addUsage(counts: Partial<Record<UsageEvent, number>>, kv: KV = store, now = new Date()): Promise<void> {
  try {
    const day = nyDayKey(now);
    return write(Object.entries(counts).map(([e, n]) => ({ day, e: e as UsageEvent, n: Number(n) })), kv);
  } catch {
    warnOnce();
    return Promise.resolve();
  }
}

/**
 * Count these events after the response has been sent. Returns immediately and never throws. Unknown event names are
 * dropped. Outside a request scope (scripts, tests), the writes simply run in the background.
 */
export function trackUsage(events: readonly string[], kv: KV = store): void {
  try {
    if (!events.some(isUsageEvent)) return;
    later(() => countUsage(events, kv));
  } catch {
    // never let counting affect the caller
  }
}

/** Where code that counts several things over time puts them (a run's tally; see UsageTally). `day`: the New York
 * day to count it on (default today; the cap events pass the day their slot was taken from). */
export interface UsageSink {
  add(e: UsageEvent, n?: number, day?: string): void;
}

/**
 * One run's counts, kept in memory. The agent route writes them in ONE round trip with flush() as soon as the run
 * ends, and calls close() when its `after()` drain is over: that writes anything added meanwhile (a lane that ended
 * late), in a second round trip only if there is something. An event added after close() is written on its own,
 * handed to `after()` when possible. Each event is dated by the New York day it was added on (or `day`). Never throws.
 */
export class UsageTally implements UsageSink {
  private counts = new Map<string, Entry>();
  private closed = false;
  constructor(private kv: KV = store) {}
  add(e: UsageEvent, n = 1, day = nyDayKey()): void {
    try {
      if (!isUsageEvent(e) || !Number.isFinite(n) || n < 1) return;
      if (this.closed) {
        const kv = this.kv;
        later(() => write([{ day, e, n }], kv));
        return;
      }
      const k = `${day}|${e}`;
      const cur = this.counts.get(k);
      this.counts.set(k, { day, e, n: (cur?.n ?? 0) + n });
    } catch {
      // never let counting affect the run
    }
  }
  /** What has been added and not written yet: event -> count (all days together). */
  pending(): Partial<Record<UsageEvent, number>> {
    const out: Partial<Record<UsageEvent, number>> = {};
    for (const { e, n } of this.counts.values()) out[e] = (out[e] ?? 0) + n;
    return out;
  }
  /** Write everything added so far (one round trip; none if nothing is waiting). Never rejects. */
  flush(): Promise<void> {
    const entries = [...this.counts.values()];
    this.counts.clear();
    return entries.length ? write(entries, this.kv) : Promise.resolve();
  }
  /** flush(), and from now on write each add on its own. Never rejects. */
  close(): Promise<void> {
    this.closed = true;
    return this.flush();
  }
}

// ---------- Events that can come in bulk (friction): buffered per instance ----------
//
// A refused request or a failed lookup costs the abuser nothing, so it must cost the store next to nothing too. These
// are added to an in-memory buffer; the buffer is written (one pipeline, INCRBY) at most once per LATER_FLUSH_MS per
// instance, by the first such event after that time, and is also carried along by any other counter write to the
// shared store from this instance (a search, a run, a copy), at no extra request. Every event is counted; what is lost
// is only a buffer still waiting when an instance is recycled.
export const LATER_FLUSH_MS = 5 * 60_000;
const laterState = (g.__nhUsageLater ??= { buf: new Map(), last: 0 });

function drainLater(): Entry[] {
  const out: Entry[] = [];
  for (const [k, n] of laterState.buf) {
    const i = k.indexOf("|");
    out.push({ day: k.slice(0, i), e: k.slice(i + 1) as UsageEvent, n });
  }
  laterState.buf.clear();
  return out;
}

/** Count a friction event cheaply (see above). Returns at once and never throws. */
export function countLater(e: UsageEvent, kv: KV = store, now = new Date()): void {
  try {
    if (!isUsageEvent(e)) return;
    const k = `${nyDayKey(now)}|${e}`;
    if (laterState.buf.size < 200 || laterState.buf.has(k)) laterState.buf.set(k, (laterState.buf.get(k) ?? 0) + 1);
    if (now.getTime() - laterState.last < LATER_FLUSH_MS) return;
    laterState.last = now.getTime();
    const entries = drainLater();
    later(() => write(entries, kv));
  } catch {
    // never let counting affect the caller
  }
}

/** Write the friction buffer now (tests; a write to the shared store does this by itself). Never rejects. */
export function flushLater(kv: KV = store): Promise<void> {
  laterState.last = Date.now();
  return write(drainLater(), kv);
}

// ---------- Reading (GET /api/stats) ----------

type Group<E extends string> = Record<E, number>;
/** One day's counts (or the all-time totals), grouped. Visit counts keep their original flat field names. */
export type UsageCounts = Record<VisitEvent, number> & {
  providers: Group<ProviderEvent> & { errors: Record<string, number> }; // errors: "<provider>.<label>", non-zero only
  limits: Group<LimitEvent>;
  outcomes: Group<OutcomeEvent>;
  friction: Group<FrictionEvent>;
};
export type UsageDay = { day: string } & UsageCounts;

function pick<E extends string>(list: readonly E[], get: (e: UsageEvent) => number): Group<E> {
  return Object.fromEntries(list.map((e) => [e, get(e as unknown as UsageEvent)])) as Group<E>;
}

function shape(get: (e: UsageEvent) => number): UsageCounts {
  const errors: Record<string, number> = {};
  for (const e of ERROR_EVENTS) { const v = get(e); if (v) errors[e.slice(4)] = v; }
  return {
    ...pick(VISIT_EVENTS, get),
    providers: { ...pick(PROVIDER_EVENTS, get), errors },
    limits: pick(LIMIT_EVENTS, get),
    outcomes: pick(OUTCOME_EVENTS, get),
    friction: pick(FRICTION_EVENTS, get),
  };
}

/** New York dates, newest first, for the last `days` days including today. */
function lastDays(days: number, now = new Date()): string[] {
  const out: string[] = [];
  // Step back from noon New York time so a 23- or 25-hour day (DST) never skips or repeats a date.
  const today = nyDayKey(now);
  const base = Date.parse(`${today}T12:00:00Z`);
  for (let i = 0; i < days; i++) out.push(new Date(base - i * DAY).toISOString().slice(0, 10));
  return out;
}

/** Keys per MGET. 30 days of every event (about 2,500 keys) is one MGET; 400 days is about 9, each well under a
 * megabyte of request. Upstash bills an MGET as one command whatever its key count. */
export const MGET_CHUNK = 4000;

/**
 * Per-day counts for the last `days` days (newest first) and all-time totals, for every known event, grouped (see
 * UsageCounts). One MGET per MGET_CHUNK keys, sent together. Throws if the store fails: the caller decides what to answer.
 */
export async function readUsage(days: number, kv: KV = store, now = new Date()): Promise<{ days: UsageDay[]; totals: UsageCounts }> {
  const n = Math.min(400, Math.max(1, Math.floor(days) || 1));
  const dates = lastDays(n, now);
  const keys = [...USAGE_EVENTS.map(totalKey), ...dates.flatMap((d) => USAGE_EVENTS.map((e) => dayKey(d, e)))];
  const parts: string[][] = [];
  for (let i = 0; i < keys.length; i += MGET_CHUNK) parts.push(keys.slice(i, i + MGET_CHUNK));
  const rk = forUsage(kv);
  const vals = (await Promise.all(parts.map((p) => rk.mget<number>(p)))).flat().map((v) => Number(v ?? 0) || 0);
  const per = USAGE_EVENTS.length;
  const index = new Map<UsageEvent, number>(USAGE_EVENTS.map((e, i) => [e, i]));
  const totals = shape((e) => vals[index.get(e)!]);
  const rows = dates.map((day, di) => ({ day, ...shape((e) => vals[per + di * per + index.get(e)!]) }));
  return { days: rows, totals };
}

/** The all-time number of address checks (`search` events: a lookup that matched a building and started a run; the
 * same building checked twice counts twice). One GET. Throws if the store fails. */
export async function addressChecks(kv: KV = store): Promise<number> {
  return Number((await forUsage(kv).get<number>(totalKey("search"))) ?? 0) || 0;
}
