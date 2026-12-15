// Per-building cache of the paid web work (Tavily lanes, fact-checked web rows, owner profile).
// The verdict, weather and city records are free and always fetched live; the action pack depends on the tenant's
// language, apartment and indoor reading, so it is written fresh for every run.
//
// Completeness rules:
// - A bundle is complete when no lane errored and none is still running. Complete bundles are served for 24 hours.
// - Rows are fact-checked per lane: `rowsLanes` lists the lanes whose material is already in `rows`. A lane added later
//   (the dossier, which runs longest; a lane that finished after its timeout; a retried lane) is fact-checked alone and
//   its rows are appended (see uncheckedLanes / addRows), so earlier rows are never redone.
// - A lane that timed out keeps running; when it finishes, its result is merged in (the Tavily call is billed either way).
// - A lane that errored is retried, alone, by the first run that arrives more than 60 minutes after the failure.
// - A lane left "pending" whose process is gone (not running here) counts as failed for retries, 60 minutes after that
//   lane's last attempt (`attemptAt`), so a durable store can't hold a lane "unavailable" for the full 24 hours and a
//   lane that keeps timing out is tried at most once an hour.
//
// The demo seed (data/hero-web-cache.json) keeps only what a seed-served run shows: the fact-checked rows, the owner
// profile, the drop-in center and, per lane, its id, source count and found time. No page text, answers, quotes outside
// the kept rows, dossier text or entity documents: the file is committed to a public repository.
import type { AgentEvent, LaneId, OwnerProfile, ReportRow, WarmPlace } from "../types";
import type { LaneResult } from "../tavily/lanes";
import { randomUUID } from "node:crypto";
import { store, type KV } from "./store";
import { normUrl } from "../url";
import heroSeed from "../../data/hero-web-cache.json";

export const WEB_TTL_MS = 24 * 3600_000;
export const LANE_RETRY_AFTER_MS = 60 * 60_000;
export const STALE_PENDING_MS = 5 * 60_000;

export type WebBundle = {
  savedAt: string; // when the lanes first finished (the 24-hour clock starts here)
  lanes: LaneResult[]; // lanes that returned
  failed: LaneId[]; // lanes that errored (retried after LANE_RETRY_AFTER_MS)
  failedAt?: Partial<Record<LaneId, string>>; // when each failed lane errored
  pending?: LaneId[]; // lanes that timed out and are still running in this process
  rows?: ReportRow[]; // fact-checked web rows (absent until the fact-check ran)
  rowsLanes?: LaneId[]; // lanes whose material is in `rows` (absent with rows present: all lanes, older entries)
  attemptAt?: Partial<Record<LaneId, string>>; // when each lane was last started
  profile?: OwnerProfile | null; // owner profile; null = resolved, nothing usable
  // Who the rows were fact-checked against: the registered owner's name, or null when the run had no owner on record
  // (owner-level rows were left out then). Absent in older entries.
  rowsOwner?: string | null;
};

/** Per lane: id, number of sources and when it was found (all a seed keeps of a lane). */
export type LaneSummary = { lane: LaneId; sources: number; foundAt: string };

export type CachedWeb = {
  bundle: WebBundle;
  from: "cache" | "seed";
  recordedAt?: string;
  laneSummary?: LaneSummary[]; // seed only: the lanes as they were recorded (bundle.lanes is empty)
  warmPlace?: WarmPlace; // seed only: the drop-in center the recording used
};

export type Seed = {
  bbl: string;
  recordedAt: string;
  lanes: LaneSummary[];
  failed: LaneId[];
  rows: ReportRow[];
  profile: OwnerProfile | null;
  warmPlace?: WarmPlace;
};
const SEED = heroSeed as unknown as Partial<Seed>;

/**
 * The stripped seed from a recorded run's events (used by scripts/agent-record-hero.ts): exactly what the replay shows.
 * Rows are the ones the run fact-checked and showed; lanes that errored or timed out during the recording are listed as
 * failed (a lane that finished after its timeout is not in the rows, so it is not claimed either).
 */
export function seedFromEvents(bbl: string, startMs: number, events: { t: number; event: AgentEvent }[]): Seed {
  const lanes: LaneSummary[] = [];
  const failed: LaneId[] = [];
  let rows: ReportRow[] = [];
  let profile: OwnerProfile | null = null;
  let warmPlace: WarmPlace | undefined;
  for (const { t, event: e } of events) {
    if (e.type === "lane" && e.status === "done") lanes.push({ lane: e.lane, sources: e.sources ?? 0, foundAt: new Date(startMs + t).toISOString() });
    else if (e.type === "lane" && e.status === "error") failed.push(e.lane);
    else if (e.type === "rows") rows = e.rows;
    else if (e.type === "owner_profile") profile = e.profile;
    else if (e.type === "warm_place") warmPlace = e.place;
  }
  return { bbl, recordedAt: new Date(startMs).toISOString(), lanes, failed: failed.filter((id) => !lanes.some((l) => l.lane === id)), rows, profile, ...(warmPlace ? { warmPlace } : {}) };
}

const key = (bbl: string) => `web:${bbl}`;

// Read-modify-write updates of one building's bundle run one at a time in this process, so a profile patch, a rows
// append and a late lane merge can't overwrite each other. Across instances the web lock below keeps the paid searches
// (and so the bundle's first write) to one instance; later small updates (a rows append, a late lane merge) from two
// instances at the same moment could still overwrite each other, and the lost part is redone by the next run.
const gl = globalThis as unknown as { __nhWebLocks?: Map<string, Promise<unknown>> };
const locks: Map<string, Promise<unknown>> = gl.__nhWebLocks ?? (gl.__nhWebLocks = new Map());
function withLock<T>(bbl: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(bbl) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  locks.set(bbl, tail);
  tail.then(() => { if (locks.get(bbl) === tail) locks.delete(bbl); });
  return next;
}

function demoSeedMaxAgeMs() {
  const n = Number(process.env.DEMO_SEED_MAX_AGE_DAYS);
  return (Number.isFinite(n) && n >= 0 ? n : 7) * 86400_000;
}

/** The demo building's saved recording (data/hero-web-cache.json), unless it is older than DEMO_SEED_MAX_AGE_DAYS. */
export function seedFor(bbl: string, now = Date.now()): CachedWeb | undefined {
  if (SEED.bbl !== bbl || !SEED.recordedAt || !Array.isArray(SEED.lanes) || !Array.isArray(SEED.rows)) return undefined;
  const at = Date.parse(SEED.recordedAt);
  if (!Number.isFinite(at) || now - at > demoSeedMaxAgeMs()) return undefined;
  // Rows and profile were fact-checked when recorded: served as they are, with nothing to check again.
  const bundle: WebBundle = { savedAt: SEED.recordedAt, lanes: [], failed: SEED.failed ?? [], rows: SEED.rows, profile: SEED.profile ?? null };
  return { bundle, from: "seed", recordedAt: SEED.recordedAt, laneSummary: SEED.lanes, warmPlace: SEED.warmPlace };
}

/**
 * Cached web work for a building: the live cache first, then (for the demo building only) the saved recording.
 * After the recording is too old, the demo building behaves like any other building.
 */
// With Redis, a run reads its building's bundle many times in a few seconds (each phase re-reads it so concurrent runs
// in this process see each other's rows). A bundle read or written by this process in the last MIRROR_MS is reused
// from memory instead of being fetched again (it can be tens of kilobytes). Writes by this process update the copy at
// once; a write by another instance is seen after at most MIRROR_MS. Read-modify-write updates always read the store.
// Not used with the memory store, where a read costs nothing.
const MIRROR_MS = 5000;
const gm = globalThis as unknown as { __nhWebMirror?: Map<string, { b: WebBundle | undefined; at: number }> };
const mirror: Map<string, { b: WebBundle | undefined; at: number }> = gm.__nhWebMirror ?? (gm.__nhWebMirror = new Map());
const mirrorKey = (kv: KV, bbl: string) => {
  const scope = (kv as { kind?: string; scope?: string }).kind === "redis" ? (kv as { scope?: string }).scope : undefined;
  return scope ? `${scope}|${bbl}` : undefined;
};
function remember(kv: KV, bbl: string, b: WebBundle | undefined) {
  const k = mirrorKey(kv, bbl);
  if (!k) return;
  mirror.set(k, { b, at: Date.now() });
  if (mirror.size > 500) for (const [mk, v] of mirror) if (Date.now() - v.at > MIRROR_MS) mirror.delete(mk);
}

/** The live cached bundle only (never the demo seed). */
export async function readWeb(bbl: string, kv: KV = store): Promise<WebBundle | undefined> {
  const k = mirrorKey(kv, bbl);
  const m = k ? mirror.get(k) : undefined;
  if (m && Date.now() - m.at < MIRROR_MS) return m.b;
  const b = (await kv.get<WebBundle>(key(bbl))) ?? undefined;
  remember(kv, bbl, b);
  return b;
}

/** Cached web work from a bundle already read (or undefined): the bundle, else the demo seed. */
export function cachedFrom(bbl: string, b: WebBundle | null | undefined, kv?: KV): CachedWeb | undefined {
  if (kv) remember(kv, bbl, b ?? undefined);
  if (b) return { bundle: b, from: "cache" };
  return seedFor(bbl);
}

export async function getWeb(bbl: string, kv: KV = store): Promise<CachedWeb | undefined> {
  return cachedFrom(bbl, await kv.get<WebBundle>(key(bbl)), kv);
}

/** The store key of a building's bundle (for a caller that reads it together with other keys). */
export const webKey = key;

export const isComplete = (b: WebBundle) => !b.failed.length && !(b.pending?.length);

// Lanes running in this process, by building (a timed-out lane keeps running after its job has finished).
const gr = globalThis as unknown as { __nhRunningLanes?: Set<string> };
const runningLanes: Set<string> = gr.__nhRunningLanes ?? (gr.__nhRunningLanes = new Set());
export const laneRunning = (bbl: string, id: LaneId) => runningLanes.has(`${bbl}:${id}`);
export function trackLane(bbl: string, id: LaneId, p: Promise<unknown>) {
  const k = `${bbl}:${id}`;
  runningLanes.add(k);
  p.then(() => runningLanes.delete(k), () => runningLanes.delete(k));
}

const lastAttempt = (b: WebBundle, id: LaneId) => Date.parse(b.attemptAt?.[id] ?? b.savedAt);

/** Pending lanes whose process is gone: last attempted more than STALE_PENDING_MS ago and not running here. */
export function stalePending(bbl: string, b: WebBundle, now = Date.now()): LaneId[] {
  return (b.pending ?? []).filter((id) => {
    const at = lastAttempt(b, id);
    return !laneRunning(bbl, id) && (!Number.isFinite(at) || now - at > STALE_PENDING_MS);
  });
}

/** Lanes due for a retry: errored more than LANE_RETRY_AFTER_MS ago, or pending with no process left to finish them. */
export function lanesToRetry(b: WebBundle, now = Date.now(), bbl?: string): LaneId[] {
  const failed = b.failed.filter((id) => {
    const at = Date.parse(b.failedAt?.[id] ?? b.attemptAt?.[id] ?? b.savedAt);
    return !Number.isFinite(at) || now - at > LANE_RETRY_AFTER_MS;
  });
  // A stale pending lane follows the same 60-minute rule, counted from that lane's last attempt.
  const stale = bbl
    ? stalePending(bbl, b, now).filter((id) => { const at = lastAttempt(b, id); return !Number.isFinite(at) || now - at > LANE_RETRY_AFTER_MS; })
    : [];
  return [...failed, ...stale.filter((id) => !failed.includes(id))];
}

/** Lanes whose material has not been fact-checked into the rows yet. */
export function uncheckedLanes(b: WebBundle): LaneResult[] {
  if (!b.rows) return b.lanes;
  const done = b.rowsLanes ?? b.lanes.map((l) => l.lane);
  return b.lanes.filter((l) => !done.includes(l.lane));
}

// Same page = same normUrl (host case, "www.", tracking parameters, fragment and trailing slash ignored; path case kept).
const urlKey = (u?: string) => normUrl(u ?? "") ?? (u ?? "").trim();

const labelKey = (l?: string) => (l ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const domainOf = (u?: string) => { try { return new URL(u ?? "").hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
// Same label from the same site is the same story told twice; the same generic label ("Lawsuit", "Tenant review") from
// two different sites can be two findings, and both are kept (the prompt's one-row-per-story rule covers the rest).
const storyKey = (r: ReportRow) => { const l = labelKey(r.label); return l ? `${l}|${domainOf(r.url)}` : ""; };

/** Existing rows keep their order; new rows are appended unless their URL is already shown, or a row with the same label
 * (case and punctuation ignored) from the same site is already shown. */
export function appendRows(existing: ReportRow[], add: ReportRow[]): ReportRow[] {
  const out: ReportRow[] = [];
  const seen = new Set<string>();
  const labels = new Set<string>();
  for (const r of [...existing, ...add]) {
    const k = urlKey(r.url);
    const l = storyKey(r);
    if (seen.has(k) || (l && labels.has(l))) continue;
    seen.add(k);
    if (l) labels.add(l);
    out.push(r);
  }
  return out.map((r, i) => ({ ...r, id: `web-${i}` }));
}

/** Append fact-checked rows for `laneIds` to the cached bundle and mark those lanes checked. Returns all rows. */
export function addRows(bbl: string, laneIds: LaneId[], add: ReportRow[], kv: KV = store, fallback?: WebBundle): Promise<ReportRow[]> {
  return withLock(bbl, async () => {
    const live = await kv.get<WebBundle>(key(bbl));
    const cur = live ?? fallback;
    const rows = appendRows(cur?.rows ?? [], add);
    // Counts only: how many new rows were dropped as a link or label already shown.
    const before0 = cur?.rows?.length ?? 0;
    if (rows.length - before0 < add.length) {
      const links = new Set((cur?.rows ?? []).map((r) => urlKey(r.url)));
      const sameLink = add.filter((r, i) => links.has(urlKey(r.url)) || add.slice(0, i).some((x) => urlKey(x.url) === urlKey(r.url))).length;
      console.info(`[rows] appended ${rows.length - before0} of ${add.length}: ${sameLink} dropped as a link already shown, ${add.length - (rows.length - before0) - sameLink} as a label already shown from the same site`);
    }
    if (!live) return rows; // nothing cached (the demo seed is never written)
    const before = live.rows ? live.rowsLanes ?? live.lanes.map((l) => l.lane) : [];
    await setWeb(bbl, { ...live, rows, rowsLanes: [...new Set([...before, ...laneIds])] }, kv);
    return rows;
  });
}

function ttlFor(b: WebBundle, now = Date.now()) {
  const start = Date.parse(b.savedAt);
  const left = Number.isFinite(start) ? start + WEB_TTL_MS - now : WEB_TTL_MS;
  return Math.max(60_000, left);
}

// The news lane's image is never shown from the cache: not saved.
const forSave = (b: WebBundle): WebBundle => ({ ...b, lanes: b.lanes.map((l) => (l.lane === "news" && l.image ? { ...l, image: undefined } : l)) });

async function setWeb(bbl: string, bundle: WebBundle, kv: KV) {
  const b = forSave(bundle);
  await kv.set(key(bbl), b, ttlFor(b));
  remember(kv, bbl, b);
}

export function putWeb(bbl: string, bundle: WebBundle, kv: KV = store): Promise<void> {
  return withLock(bbl, () => setWeb(bbl, bundle, kv));
}

/** Which lane results a bundle holds (and from when), to tell whether rows were checked against the current set. */
export const laneSig = (b: WebBundle) => b.lanes.map((l) => l.lane).sort().join(",");

/**
 * Merge rows or profile into the live cached bundle (never into the demo seed). With `ifSig`, only if the cached
 * bundle still holds the same lanes the rows were checked against (a late lane may have been merged meanwhile).
 */
export function patchWeb(bbl: string, patch: Partial<WebBundle>, kv: KV = store, ifSig?: string): Promise<void> {
  return withLock(bbl, async () => {
    const cur = await kv.get<WebBundle>(key(bbl));
    if (!cur) return;
    if (ifSig !== undefined && laneSig(cur) !== ifSig) return;
    await setWeb(bbl, { ...cur, ...patch }, kv);
  });
}

/**
 * A lane result that arrived late (after its timeout) or from a retry: add it to the cached bundle and drop the lane
 * from failed/pending. The rows already checked stay; the new lane is fact-checked alone by the next run (rowsLanes).
 * The owner profile is redone for the entity lane.
 */
export function mergeLane(bbl: string, lane: LaneResult, kv: KV = store): Promise<boolean> {
  return withLock(bbl, async () => {
    const cur = await kv.get<WebBundle>(key(bbl));
    if (!cur) return false;
    const id = lane.lane;
    const failedAt = { ...(cur.failedAt ?? {}) };
    delete failedAt[id];
    const checked = cur.rows ? (cur.rowsLanes ?? cur.lanes.map((l) => l.lane)).filter((x) => x !== id) : undefined;
    const next: WebBundle = {
      ...cur,
      lanes: [...cur.lanes.filter((l) => l.lane !== id), lane],
      failed: cur.failed.filter((x) => x !== id),
      failedAt,
      pending: (cur.pending ?? []).filter((x) => x !== id),
      rowsLanes: checked,
      profile: id === "entity" ? undefined : cur.profile,
    };
    await setWeb(bbl, next, kv);
    return true;
  });
}

/** Remove the building's cached bundle if it holds nothing found (no lane results, no rows). */
export function dropWebIfEmpty(bbl: string, kv: KV = store): Promise<void> {
  return withLock(bbl, async () => {
    const cur = await kv.get<WebBundle>(key(bbl));
    if (cur && !cur.lanes.length && !cur.rows?.length) {
      await kv.set(key(bbl), null, 1);
      remember(kv, bbl, undefined);
    }
  });
}

/** A timed-out lane that finally errored: move it from pending to failed. */
export function markLaneFailed(bbl: string, id: LaneId, kv: KV = store): Promise<void> {
  return withLock(bbl, async () => {
    const cur = await kv.get<WebBundle>(key(bbl));
    if (!cur) return;
    await setWeb(bbl, {
      ...cur,
      failed: [...cur.failed.filter((x) => x !== id), id],
      failedAt: { ...(cur.failedAt ?? {}), [id]: new Date().toISOString() },
      pending: (cur.pending ?? []).filter((x) => x !== id),
    }, kv);
  });
}

// In-flight work shared by concurrent runs for the same key (same process).
const g = globalThis as unknown as { __nhInflight?: Map<string, Promise<unknown>> };
const inflight: Map<string, Promise<unknown>> = g.__nhInflight ?? (g.__nhInflight = new Map());

export function shared<T>(k: string, fn: () => Promise<T>): Promise<T> {
  const cur = inflight.get(k) as Promise<T> | undefined;
  if (cur) return cur;
  const p = fn().finally(() => inflight.delete(k));
  inflight.set(k, p);
  return p;
}

export function inflightHas(k: string) {
  return inflight.has(k);
}

// ---------- Cross-instance web lock ----------
//
// One instance at a time runs the paid searches for a building. The instance that takes `lock:web:<bbl>` (a random
// token, set only if absent, with a TTL) takes the daily web slot and runs the lanes; it releases the lock (only if the
// lock still holds its token) once every lane has settled and the bundle is saved. An instance that finds the lock
// held pays nothing: it polls the lock until it is released or expires, then reads the saved bundle. The TTL covers
// the longest lane job (the dossier's time limit plus the owner lookup) so a dead owner's lock expires by itself, and
// it is far shorter than the 24-hour cache, which the lock never covers.

export const WEB_LOCK = {
  ttlMs: 140_000, // > 6 s owner wait + 110 s dossier limit + saving
  pollMs: 1000, // first lock check; each later one waits 1.5 times longer, up to maxPollMs (one GET each)
  maxPollMs: 8000,
  rowsPollMs: 5000, // while waiting for the owner's fact-check (one bundle read each)
  rowsWaitMs: 45_000, // after the lock is released, how long to wait for the owner's fact-check (its time limit)
  waitMaxMs: 150_000, // a waiting run never waits longer than this in all (the route allows 180 s)
};

const lockKey = (bbl: string) => `lock:web:${bbl}`;

/** Take the building's web lock with the owner's `token` (a new random one if not given); returns the token, or
 * undefined if another instance holds it. Throws if the store fails. */
export async function acquireWebLock(bbl: string, kv: KV = store, token: string = randomUUID()): Promise<string | undefined> {
  return (await kv.setIfAbsent(lockKey(bbl), token, WEB_LOCK.ttlMs)) ? token : undefined;
}

/** Release the lock, only if it still holds `token` (an expired lock taken over by another instance is left alone). */
export function releaseWebLock(bbl: string, token: string, kv: KV = store): Promise<boolean> {
  return kv.deleteIfEquals(lockKey(bbl), token);
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Another instance holds the building's web lock: wait (without paying) until it releases it or it expires, then
 * return the saved bundle, giving the other instance's fact-check up to WEB_LOCK.rowsWaitMs to land so its rows are
 * not checked twice. Undefined if nothing was saved (the other run found nothing, died, or the store failed).
 */
export async function waitForOtherInstance(bbl: string, kv: KV = store): Promise<WebBundle | undefined> {
  const end = Date.now() + WEB_LOCK.waitMaxMs;
  const lockEnd = Math.min(end, Date.now() + WEB_LOCK.ttlMs + WEB_LOCK.pollMs);
  try {
    let wait = WEB_LOCK.pollMs;
    while (Date.now() < lockEnd) {
      await sleepMs(Math.min(wait, Math.max(0, lockEnd - Date.now())));
      wait = Math.min(WEB_LOCK.maxPollMs, Math.round(wait * 1.5));
      if ((await kv.get<string>(lockKey(bbl))) === undefined) break;
    }
    let b = (await kv.get<WebBundle>(key(bbl))) ?? undefined;
    const rowsEnd = Math.min(end, Date.now() + WEB_LOCK.rowsWaitMs);
    while (b && uncheckedLanes(b).length && Date.now() < rowsEnd) {
      await sleepMs(Math.min(WEB_LOCK.rowsPollMs, Math.max(0, rowsEnd - Date.now())));
      b = (await kv.get<WebBundle>(key(bbl))) ?? b;
    }
    remember(kv, bbl, b);
    return b;
  } catch {
    return undefined;
  }
}
