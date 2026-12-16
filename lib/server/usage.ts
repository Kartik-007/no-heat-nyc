// Usage counters: how many address checks were run, how many action packs were delivered, how often a pack was copied.
// Counts only. No address, tax lot, IP address, visitor id or anything else that identifies a person or a building is
// ever part of a key or a value: every key is `use:<New York day>:<event>` or `use:total:<event>`, and <event> must be
// one of the names in USAGE_EVENTS below.
//
// Counting never sits on a response's path: trackUsage schedules the writes with Next.js `after()` (they run once the
// response has been sent) and returns at once. Every failure (Redis down, quota used up, called outside a request) is
// swallowed; at most one warning per process is logged, naming no key, value or address.
import { after } from "next/server";
import { nyDayKey } from "./limits";
import { store, type KV } from "./store";

const DAY = 24 * 3600_000;
/** Per-day counters: kept a little over a year, so a year-over-year look is possible. */
const DAY_TTL = 400 * DAY;
/** All-time counters never expire; this TTL is used only by a store without bumpCounters (ten years). */
const TOTAL_TTL = 3650 * DAY;

export const BOROUGH_EVENTS = ["search.manhattan", "search.bronx", "search.brooklyn", "search.queens", "search.staten_island"] as const;
/** Every event that may be counted. Anything else is ignored. */
export const USAGE_EVENTS = ["search", ...BOROUGH_EVENTS, "run", "pack.copy"] as const;
export type UsageEvent = (typeof USAGE_EVENTS)[number];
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

const g = globalThis as unknown as { __nhUsageWarned?: boolean };
function warnOnce() {
  if (g.__nhUsageWarned) return;
  g.__nhUsageWarned = true;
  console.warn("[usage] a usage counter could not be written; counting is best effort and the request was not affected");
}

/**
 * Increment the counters now, in one store round trip (one pipeline request on Redis: SET NX PX + INCR for each day
 * key, a plain INCR for each total key). Resolves when done and never rejects (failures are swallowed). For code that
 * already has its own background queue (the agent route's `after()` drain); everything else should call trackUsage.
 */
export function countUsage(events: readonly string[], kv: KV = store, now = new Date()): Promise<void> {
  try {
    const ok = [...new Set(events)].filter(isUsageEvent);
    if (!ok.length) return Promise.resolve();
    const day = nyDayKey(now);
    const items = ok.flatMap((e) => [{ key: dayKey(day, e), ttlMs: DAY_TTL }, { key: totalKey(e) }]);
    const write: Promise<unknown> =
      typeof kv.bumpCounters === "function"
        ? kv.bumpCounters(items)
        : Promise.all(items.map((i) => kv.incr(i.key, i.ttlMs ?? TOTAL_TTL)));
    return write.then(() => undefined, warnOnce);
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
    try {
      after(() => countUsage(events, kv));
    } catch {
      void countUsage(events, kv);
    }
  } catch {
    // never let counting affect the caller
  }
}

export type UsageDay = { day: string } & Record<UsageEvent, number>;

/** New York dates, newest first, for the last `days` days including today. */
function lastDays(days: number, now = new Date()): string[] {
  const out: string[] = [];
  // Step back from noon New York time so a 23- or 25-hour day (DST) never skips or repeats a date.
  const today = nyDayKey(now);
  const base = Date.parse(`${today}T12:00:00Z`);
  for (let i = 0; i < days; i++) out.push(new Date(base - i * DAY).toISOString().slice(0, 10));
  return out;
}

/**
 * Per-day counts for the last `days` days (newest first) and all-time totals, for every known event, in ONE read
 * (one MGET on Redis). Throws if the store fails: the caller decides what to answer.
 */
export async function readUsage(days: number, kv: KV = store, now = new Date()): Promise<{ days: UsageDay[]; totals: Record<UsageEvent, number> }> {
  const n = Math.min(400, Math.max(1, Math.floor(days) || 1));
  const dates = lastDays(n, now);
  const keys = [...USAGE_EVENTS.map(totalKey), ...dates.flatMap((d) => USAGE_EVENTS.map((e) => dayKey(d, e)))];
  const vals = (await kv.mget<number>(keys)).map((v) => Number(v ?? 0) || 0);
  const totals = Object.fromEntries(USAGE_EVENTS.map((e, i) => [e, vals[i]])) as Record<UsageEvent, number>;
  const per = USAGE_EVENTS.length;
  const rows = dates.map((day, di) => {
    const row = { day } as UsageDay;
    USAGE_EVENTS.forEach((e, ei) => (row[e] = vals[per + di * per + ei]));
    return row;
  });
  return { days: rows, totals };
}

/** The all-time number of address checks (`search` events: a lookup that matched a building and started a run; the
 * same building checked twice counts twice). One GET. Throws if the store fails. */
export async function addressChecks(kv: KV = store): Promise<number> {
  return Number((await kv.get<number>(totalKey("search"))) ?? 0) || 0;
}
