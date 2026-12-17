// Agent pipeline: city data first (fast paint), then the Tavily lanes (or their 24-hour cache), then Claude.
// Spend controls live here: per-building web cache shared by concurrent runs, daily caps on web and AI runs,
// a built-in template pack when the AI is capped or fails, and no new AI calls once the client has gone.
import { randomUUID } from "node:crypto";
import { owedHeat } from "../heat-law";
import type { ActionPack, AgentEvent, AgentRequest, BuildingRecord, Geo, HeatVerdict, LaneId, OwnerProfile, ReportRow, WarmPlace, Weather } from "../types";
import { synthesize as realSynthesize } from "./claude";
import {
  LANE_TIMEOUT_MS,
  TimeoutError,
  laneDossier,
  laneEntity,
  laneNews,
  laneTenants,
  laneWarm,
  withTimeout,
  type LaneContext,
  type LaneProgress,
  type LaneResult,
} from "../tavily/lanes";
import { resolveOwner as realResolveOwner } from "./entity";
import { isLanguage } from "../languages";
import { buildTemplatePack, templateNotice } from "../pack-template";
import { MSG_NONE } from "../data/geomatch";
import { OWNER_OFFICER_ROLES } from "../names";
import { BUILDING_BUDGET_MS } from "../data/building";
import { REPORT_DATASETS, datasetsUpdatedAt } from "../data/freshness";
import { ownerScopeFilter } from "./owner-scope";
import { WEB_RESEARCH_PAUSED_TEXT } from "../notices";
import { MemoryKV, failover, memoryStore, repairKv, store, type KV } from "../server/store";
import { BudgetKV, StoreUnavailableError } from "../server/redis-store";
import { giveBackPackRun, giveBackWebRun, nyDayKey, takePackRun, takeWebRun } from "../server/limits";
import { guard, isRefusal, logUsage, newRunTally, pauses, pausesWith, ProviderPausedError, type Provider } from "../server/providers";
import type { UsageSink } from "../server/usage";
import { acquireWebLock, addRows, appendRows, cachedFrom, dropWebIfEmpty, isComplete, lanesToRetry, markLaneFailed, mergeLane, patchWeb, putWeb, readWeb, releaseWebLock, seedFor, shared, trackLane, uncheckedLanes, waitForOtherInstance, webKey, type CachedWeb, type WebBundle } from "../server/webcache";

export type Emit = (e: AgentEvent) => void;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
// Details go to the server log only; users see short plain messages.
const logErr = (where: string, e: unknown) => console.error(`[agent] ${where}:`, msg(e));

export const WEB_PAUSED_NOTICE = "Live web research is paused for today because of high demand. City records and your action pack still work.";
// The pause switch (lib/server/providers.ts) is on: a provider refused us (credits, billing, key, rate limit).
export const WEB_RESEARCH_PAUSED_NOTICE = WEB_RESEARCH_PAUSED_TEXT;
export const WEB_DOWN_NOTICE = "Live web research didn't respond for this building. City records and your action pack still work.";

const laneCount = (l: LaneResult) => (l.lane === "dossier" ? l.sources.length : l.docs.length);
const shortDate = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" }).format(new Date(iso));

// Fallback if the data layer's weather is unavailable: Open-Meteo, no key.
async function weatherFallback(lat: number, lng: number): Promise<Weather> {
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m&temperature_unit=fahrenheit`);
  const j = await r.json();
  return { outdoorF: j.current.temperature_2m, observedAt: new Date().toISOString(), source: "Open-Meteo" };
}

type DataLayer = Pick<typeof import("../data"), "geocode" | "getBuilding" | "getWarmPlaces" | "getWeather">;
async function loadData(): Promise<DataLayer> {
  try {
    return await import("../data");
  } catch (e) {
    const fail = async () => { throw new Error(`data layer unavailable: ${msg(e)}`); };
    return { geocode: fail, getBuilding: fail, getWarmPlaces: fail, getWeather: fail } as unknown as DataLayer;
  }
}

/** Everything that costs money or touches the network, injectable so scripts can stub and count calls. */
export type Deps = {
  data: DataLayer;
  lanes: {
    dossier: typeof laneDossier;
    news: typeof laneNews;
    tenants: typeof laneTenants;
    warm: typeof laneWarm;
    entity: typeof laneEntity;
  };
  synthesize: typeof realSynthesize;
  resolveOwner: typeof realResolveOwner;
  kv: KV;
};

export type RunOptions = {
  geo?: Geo; // already geocoded by the route (the label, never the raw input, goes into prompts and searches)
  signal?: AbortSignal; // client disconnect
  deps?: Partial<Deps>;
  fresh?: boolean; // ignore the web cache and the demo seed (used by the recording script)
  // Work that should outlive the response (a lane that passed its time limit, kept so its result can be cached). The
  // route hands these to Next.js `after()`, so a serverless host waits for them (within maxDuration).
  background?: (p: Promise<unknown>) => void;
  // The request's store with its time budget already running (the route's rate-limit checks spend from it too).
  kv?: KV;
  // Where this run's durable usage counts go (lib/server/usage.ts UsageTally; the route writes them once, after the
  // response). Without it nothing is counted durably (scripts).
  usage?: UsageSink;
};

/** Either pause flag set, or the store unreachable: no new Tavily calls (with the AI paused, web results could not be
 * fact-checked; without the store, nothing could be counted). */
async function webBlocked(kv: KV): Promise<boolean> {
  const p = await pausesWith(kv, []).catch(() => undefined);
  return !p || !!(p.flags.web || p.flags.ai);
}

/** Work that must finish even if nobody waits for it (repairs, cleanups): never rejects, handed to `after()`. */
function task(bg: ((p: Promise<unknown>) => void) | undefined, where: string, f: () => Promise<unknown>): Promise<void> {
  const p = Promise.resolve().then(f).then(() => undefined, (e) => logErr(where, e));
  bg?.(p);
  return p;
}
/** A failure that means the provider refused us (or is paused): not an ordinary lane failure. */
const refusedBy = (e: unknown) => e instanceof ProviderPausedError || isRefusal("tavily", e) || isRefusal("claude", e);
/** Refused or paused, or the store stopped answering mid-run: shown as the one calm paused notice. */
const pausedBy = (e: unknown) => refusedBy(e) || e instanceof StoreUnavailableError;

// Apartment as typed by the tenant: letters, digits, spaces and hyphens only, at most 8 characters.
export function sanitizeUnit(unit?: unknown): string {
  if (typeof unit !== "string" && typeof unit !== "number") return "";
  return String(unit).replace(/[^\p{L}\p{N} -]/gu, "").replace(/\s+/g, " ").trim().slice(0, 8).trim();
}

// Indoor temperature as typed by the tenant: a finite number between 30 and 100 °F, otherwise ignored.
export function sanitizeIndoorF(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 30 && n <= 100 ? n : undefined;
}

// ---------- Shared lane job: one set of Tavily calls per building, fanned out to every run waiting on it ----------

/** Taking the right to run a building's paid searches: the cross-instance lock, then the day's web slot. */
type Claim = { ok: true; token: string } | { ok: false; why: "held" | "cap" | "store" };

async function claimWeb(bbl: string, kv: KV, capDay: string, bg: ((p: Promise<unknown>) => void) | undefined, usage: UsageSink): Promise<Claim> {
  const token = randomUUID();
  // Released in the background, retried: also after a lock request whose answer was lost (it may have been set).
  const release = () => task(bg, "lock release", () => releaseWebLock(bbl, token, repairKv(kv)));
  let got: boolean;
  try {
    got = (await acquireWebLock(bbl, kv, token)) !== undefined;
  } catch {
    release();
    return { ok: false, why: "store" };
  }
  // Another instance is searching this building right now: it took the day's slot, this one takes none.
  if (!got) return { ok: false, why: "held" };
  let slot: boolean | undefined;
  try {
    slot = await takeWebRun(kv, capDay);
  } catch {
    slot = undefined; // store failed: treated as paused (no paid work without a confirmed slot)
  }
  if (slot !== undefined) usage.add(slot ? "cap.web.taken" : "cap.web.full", 1, capDay);
  if (slot) return { ok: true, token };
  release();
  return { ok: false, why: slot === undefined ? "store" : "cap" };
}

type LaneJob = {
  kind: "fresh" | "retry";
  claim?: Promise<Claim>;
  remote?: Promise<WebBundle | undefined>; // another instance holds the lock: its saved bundle, once (one poller per job)
  started: Promise<boolean>; // false: no web slot today, nothing ran (runs that joined fall back on their own)
  subscribe: (emit: Emit) => void;
  warm: Promise<WarmPlace | undefined>; // the warm lane's drop-in center (bounded by that lane's timeout)
  // Phase 1: every lane but the dossier is in (the dossier too if it already finished); saved to the cache.
  phase1: Promise<WebBundle | undefined>;
  // Phase 2: the dossier is in, or failed / timed out at its longer limit; the cache is updated. Same as phase 1 when
  // this job did not run the dossier.
  all: Promise<WebBundle | undefined>;
  dossierLate: boolean; // set once phase 1 is saved: the dossier was still running then
};
const g = globalThis as unknown as { __nhJobs?: Map<string, LaneJob> };
const jobs: Map<string, LaneJob> = g.__nhJobs ?? (g.__nhJobs = new Map());

type Ctx = LaneContext & { businessAddress?: string };
// ctxP resolves once the owner is known or after 6 s on the address alone (dossier, news, tenants, warm);
// ownerCtxP waits for the full city record, because the entity lane needs the registered owner.
// With `base` and `only`, only the listed lanes are run (a retry of lanes that errored); the rest come from `base`.
// The job is created (and put in `jobs`) synchronously, before any await, so every run that arrives later joins it;
// `slot` is the one daily web slot for the job. If it is refused, nothing runs and the job resolves to undefined.
function startLaneJob(
  bbl: string,
  slot: Promise<boolean>,
  capDay: string, // the New York day the web slot is taken from (given back to the same day)
  ctxP: Promise<Ctx>,
  ownerCtxP: Promise<Ctx>,
  warmFallbackP: Promise<WarmPlace | undefined>,
  deps: Deps,
  base?: WebBundle,
  only?: LaneId[],
  bg: (p: Promise<unknown>) => void = () => {},
  usage: UsageSink = { add() {} }, // the creating run's counts (a slot given back is counted there)
): LaneJob {
  const started = slot.catch(() => false);
  const rk = repairKv(deps.kv); // repair writes: retried, never skipped after a store failure
  const repairBg = typeof deps.kv.repair === "function" ? bg : undefined; // handed to after() only when they can take time
  const log: AgentEvent[] = [];
  const subs = new Set<Emit>();
  const send = (e: AgentEvent) => {
    log.push(e);
    for (const s of subs) s(e);
  };
  const failed: LaneId[] = [];
  const failedAt: Partial<Record<LaneId, string>> = {};
  const attemptAt: Partial<Record<LaneId, string>> = {};
  const pending: LaneId[] = [];
  const refused: LaneId[] = []; // skipped (pause switch on) or refused by Tavily: billing, key, quota, rate limit
  let succeeded = 0;
  const late: LaneResult[] = [];
  const settled = new Set<LaneId>();
  let written = false;
  // Phase 1 found every lane refused while the dossier was still running: nothing is cached yet, and the decision
  // (give the slot back, or save) waits for the dossier (job.all).
  let deferred = false;
  // ...and the dossier then timed out: its late outcome decides (refused: slot back, cache dropped). Used once.
  let lateDecides = false;
  const drop = (list: LaneId[], id: LaneId) => { const i = list.indexOf(id); if (i >= 0) list.splice(i, 1); };
  const runs = (id: LaneId) => !only || only.includes(id);
  const run = async (id: LaneId, fn: (p: LaneProgress) => Promise<LaneResult>): Promise<LaneResult | null> => {
    if (!runs(id)) {
      const b = base?.lanes.find((l) => l.lane === id) ?? null;
      if (b) send({ type: "lane", lane: id, status: "done", sources: laneCount(b), foundAt: base!.savedAt });
      else if (base?.failed.includes(id) || base?.pending?.includes(id)) send({ type: "lane", lane: id, status: "error", message: "unavailable" });
      settled.add(id);
      return b;
    }
    // Pause switch on (set by an earlier lane or run): the lane is not started, no call is made, nothing is shown.
    if (await webBlocked(deps.kv)) {
      refused.push(id);
      settled.add(id);
      return null;
    }
    send({ type: "lane", lane: id, status: "start" });
    attemptAt[id] = new Date().toISOString();
    const t = Date.now();
    // Progress after the lane is reported done or timed out is dropped: a timed-out lane keeps running in the
    // background, and its late progress must not overwrite "unavailable" on screen.
    let reported = false;
    const p = fn((m, s) => { if (!reported) send({ type: "lane", lane: id, status: "progress", message: m, sources: s }); });
    trackLane(bbl, id, p);
    if (id === "dossier") {
      // Duration only (no content), to size the dossier's time limit.
      p.then(() => console.log(`[agent] lane dossier took ${((Date.now() - t) / 1000).toFixed(1)}s`), () => console.log(`[agent] lane dossier failed after ${((Date.now() - t) / 1000).toFixed(1)}s`));
    }
    try {
      const r = await withTimeout(p, LANE_TIMEOUT_MS[id], id);
      reported = true;
      settled.add(id);
      succeeded++;
      send({ type: "lane", lane: id, status: "done", sources: laneCount(r) });
      return r;
    } catch (e) {
      reported = true;
      settled.add(id);
      logErr(`lane ${id}`, e);
      if (e instanceof TimeoutError) {
        // Not abandoned: the call is billed either way, so keep its result when it arrives.
        if (!written || deferred) pending.push(id);
        task(bg, `lane ${id} (after timeout)`, () => p.then(
          async (r) => {
            if (!written) { drop(pending, id); late.push(r); return; }
            for (let i = 0; i < 3; i++) {
              if (await mergeLane(bbl, r, rk).catch(() => false)) { console.warn(`[agent] lane ${id} finished after its timeout; merged into the cache, its rows are checked by the next run`); return; }
              await sleep(1000);
            }
          },
          async (err) => {
            logErr(`lane ${id} (after timeout)`, err);
            if (!written) { drop(pending, id); failed.push(id); failedAt[id] = new Date().toISOString(); return; }
            await job.all.catch(() => undefined); // the bundle (if any) is saved first
            if (lateDecides && refusedBy(err)) {
              // Every other lane was refused and this one, the last hope, was refused too: same as all refused at once.
              lateDecides = false;
              usage.add("cap.web.returned", 1, capDay);
              await giveBackWebRun(deps.kv, capDay).catch((e) => logErr("give back", e));
              await dropWebIfEmpty(bbl, rk).catch((e) => logErr("drop entry", e));
              console.warn("[agent] web research refused for every lane (the last one late); slot given back, nothing cached");
              return;
            }
            lateDecides = false;
            await markLaneFailed(bbl, id, rk).catch((e) => logErr("mark lane failed", e));
          },
        ));
      } else if (refusedBy(e) && (!written || deferred)) {
        refused.push(id);
      } else if (!written || deferred) {
        failed.push(id);
        failedAt[id] = new Date().toISOString();
      } else {
        await markLaneFailed(bbl, id, rk).catch((err) => logErr("mark lane failed", err));
      }
      // A lane the provider refused (or that the pause switch stopped) is "paused": the page shows it as not run,
      // next to the one paused notice, not as a failure.
      send({ type: "lane", lane: id, status: "error", message: refusedBy(e) ? "paused" : "unavailable" });
      return null;
    }
  };
  const warmRun = (async () => {
    if (!(await started)) return null;
    const ctx = await ctxP;
    return run("warm", async (p) => deps.lanes.warm(ctx, p, await warmFallbackP));
  })();
  const fast = (async () => {
    if (!(await started)) return [];
    const ctx = await ctxP;
    const out = await Promise.all([
      run("news", (p) => deps.lanes.news(ctx, p)),
      run("tenants", (p) => deps.lanes.tenants(ctx, p)),
      warmRun,
    ]);
    return out.filter((l): l is LaneResult => !!l);
  })();
  let dossierResult: LaneResult | null = null;
  const dossierRun = (async () => {
    if (!(await started)) return null;
    const ctx = await ctxP;
    dossierResult = await run("dossier", (p) => deps.lanes.dossier(ctx, p));
    return dossierResult;
  })();
  const job: LaneJob = {
    kind: only ? "retry" : "fresh",
    started,
    subscribe(emit) {
      for (const e of log) emit(e);
      subs.add(emit);
    },
    warm: warmRun.then((l) => (l && l.lane === "warm" ? l.place : undefined), () => undefined),
    phase1: Promise.resolve(undefined),
    all: Promise.resolve(undefined),
    dossierLate: false,
  };
  job.phase1 = (async (): Promise<WebBundle | undefined> => {
    if (!(await started)) return undefined;
    const [entity, f] = await Promise.all([
      ownerCtxP.then((ctx) => (ctx.owner ? run("entity", (p) => deps.lanes.entity(ctx, p)) : base?.lanes.find((l) => l.lane === "entity") ?? null)),
      fast,
      runs("dossier") ? null : dossierRun, // a retry that doesn't rerun the dossier takes it from the base at once
    ]);
    const dossierStill = runs("dossier") && !settled.has("dossier");
    const lanes: LaneResult[] = [];
    for (const l of [dossierResult, entity, ...f, ...late]) if (l && !lanes.some((x) => x.lane === l.lane)) lanes.push(l);
    const retried = only ?? [];
    const keptFailed = (base?.failed ?? []).filter((id) => !retried.includes(id));
    const entityRedone = retried.includes("entity") && lanes.some((l) => l.lane === "entity");
    const bundle: WebBundle = {
      savedAt: base?.savedAt ?? new Date().toISOString(),
      lanes,
      failed: [...keptFailed, ...failed],
      failedAt: { ...Object.fromEntries(Object.entries(base?.failedAt ?? {}).filter(([id]) => keptFailed.includes(id as LaneId))), ...failedAt },
      // The dossier, if still running, is pending; lanes still running from an earlier job stay pending unless retried.
      pending: [
        ...pending,
        ...(dossierStill && !pending.includes("dossier") ? (["dossier"] as LaneId[]) : []),
        ...(base?.pending ?? []).filter((id) => !retried.includes(id) && !lanes.some((l) => l.lane === id) && !pending.includes(id)),
      ],
      attemptAt: { ...(base?.attemptAt ?? {}), ...attemptAt },
      // Rows already checked stay (rowsLanes says for which lanes); new lanes are checked alone and appended.
      ...(base?.rows ? { rows: base.rows, rowsLanes: base.rowsLanes ?? base.lanes.map((l) => l.lane) } : {}),
      ...(base && !entityRedone ? { profile: base.profile } : {}),
    };
    job.dossierLate = dossierStill;
    written = true;
    if (refused.length && !succeeded && !failed.length && !pending.length && !late.length && !dossierStill) {
      // Every lane this job tried was refused or skipped by the pause switch: nothing was found and nothing is saved
      // (the building is tried again once the pause ends), and the day's web slot is given back (in the background).
      usage.add("cap.web.returned", 1, capDay);
      task(repairBg, "give back web slot", () => giveBackWebRun(deps.kv, capDay));
      console.warn(`[agent] web research refused or paused for all ${refused.length} lanes; slot given back, nothing cached`);
      return base ?? { ...bundle, failed: [], pending: [] };
    }
    if (refused.length && !succeeded && !failed.length && !pending.length && !late.length && dossierStill) {
      // Every other lane was refused and the dossier is still out: cache nothing until it settles (job.all).
      deferred = true;
      return bundle;
    }
    // Some lanes came back: lanes refused alongside them are retried like failed ones (after 60 minutes).
    for (const id of refused) if (!bundle.failed.includes(id)) { bundle.failed.push(id); bundle.failedAt = { ...bundle.failedAt, [id]: new Date().toISOString() }; }
    // Paid results: saved with retries. If the store stays down they are still shown in this run (not cached).
    await putWeb(bbl, bundle, rk).catch((e) => logErr("save web research", e));
    return bundle;
  })();
  job.all = (async (): Promise<WebBundle | undefined> => {
    const b1 = await job.phase1;
    if (!b1 || !job.dossierLate) return b1;
    const r = await dossierRun.catch(() => null); // settles by the dossier's time limit
    if (deferred) {
      deferred = false;
      if (!r && refused.includes("dossier")) {
        // The dossier was refused too: the same as every lane refused in phase 1.
        usage.add("cap.web.returned", 1, capDay);
        task(repairBg, "give back web slot", () => giveBackWebRun(deps.kv, capDay));
        console.warn(`[agent] web research refused or paused for all ${refused.length} lanes; slot given back, nothing cached`);
        return base ?? { ...b1, lanes: [], failed: [], pending: [] };
      }
      // The dossier came back, failed or timed out: save it with the refused lanes marked for a later retry.
      const now = new Date().toISOString();
      const others = refused.filter((id) => id !== "dossier");
      const bundle: WebBundle = {
        ...b1,
        lanes: r ? [...b1.lanes, r] : b1.lanes,
        failed: [...b1.failed, ...failed, ...others.filter((id) => !failed.includes(id))],
        failedAt: { ...b1.failedAt, ...failedAt, ...Object.fromEntries(others.map((id) => [id, now])) },
        pending: [...pending],
      };
      if (!r && !bundle.lanes.length && pending.includes("dossier") && !failed.length) lateDecides = true;
      await putWeb(bbl, bundle, rk).catch((e) => logErr("save web research", e));
      return bundle;
    }
    if (r) {
      for (let i = 0; i < 3; i++) {
        let merged: boolean;
        try {
          merged = await mergeLane(bbl, r, rk); // retried inside if the store fails
        } catch (e) {
          logErr("save landlord research", e);
          break;
        }
        if (merged) break;
        await sleep(200);
      }
    }
    // A failure was already recorded by run(); a timeout leaves the lane pending (merged later if it finishes).
    const saved = await readWeb(bbl, deps.kv).catch(() => undefined);
    return saved ?? (r && !b1.lanes.some((l) => l.lane === r.lane) ? { ...b1, lanes: [...b1.lanes, r], pending: (b1.pending ?? []).filter((x) => x !== r.lane) } : b1);
  })();
  const release = () => { if (jobs.get(bbl) === job) jobs.delete(bbl); };
  job.all.then(release, release);
  return job;
}

// ---------- One run ----------

/** The building record as sent to the browser: only owner/officer registration contacts (agents and site managers are
 * used server-side only, never shown), and no complaint list (it carries apartment numbers). */
function clientBuilding(b: BuildingRecord): BuildingRecord {
  const contacts = b.owner?.contacts?.filter((c) => OWNER_OFFICER_ROLES[c.type]);
  return { ...b, recentComplaints: [], owner: b.owner ? { ...b.owner, agent: undefined, ...(b.owner.contacts ? { contacts } : {}) } : b.owner };
}

export async function runAgent(req: AgentRequest, emitRaw: Emit, opts: RunOptions = {}): Promise<void> {
  const t0 = Date.now();
  const signal = opts.signal;
  const gone = () => !!signal?.aborted;
  // Stop emitting once the client has disconnected. The paused notice is shown once: a later empty "rows" event
  // carrying it again (several store or provider failures in one run) is dropped.
  let pausedShown = false;
  const emit: Emit = (e) => {
    if (gone()) return;
    if (e.type === "rows" && e.notice === WEB_RESEARCH_PAUSED_NOTICE) {
      if (pausedShown && !e.rows.length) return;
      pausedShown = true;
    }
    emitRaw(e);
  };
  const unit = sanitizeUnit(req.unit);
  const indoorF = sanitizeIndoorF(req.indoorF);
  const today = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", dateStyle: "long" }).format(new Date());
  const language = isLanguage(req.language) ? req.language : "English";
  // Redis: this run stops waiting on the store once it has spent RUN_STORE_BUDGET_MS on it (BudgetKV).
  const baseKv = opts.deps?.kv ?? opts.kv ?? store;
  const kv = baseKv instanceof BudgetKV || typeof baseKv.repair !== "function" ? baseKv : new BudgetKV(baseKv);
  const rawLanes = opts.deps?.lanes ?? { dossier: laneDossier, news: laneNews, tenants: laneTenants, warm: laneWarm, entity: laneEntity };
  // Every paid call goes through the pause switch and the daily counters (lib/server/providers.ts). A Tavily lane is
  // refused while either flag is set; a Claude call while the AI flag is set.
  // The lanes' pause flags are read by run() right before each lane (webBlocked), so guard doesn't read them again.
  const web: Provider[] = [];
  const usage: UsageSink = opts.usage ?? { add() {} };
  const tally = newRunTally(usage); // this run counts at most once toward the in-a-row rule per provider
  const deps: Deps = {
    data: opts.deps?.data ?? (await loadData()),
    lanes: {
      dossier: guard("tavily", rawLanes.dossier, kv, web, tally),
      news: guard("tavily", rawLanes.news, kv, web, tally),
      tenants: guard("tavily", rawLanes.tenants, kv, web, tally),
      warm: guard("tavily", rawLanes.warm, kv, web, tally),
      entity: guard("tavily", rawLanes.entity, kv, web, tally),
    },
    synthesize: guard("claude", opts.deps?.synthesize ?? realSynthesize, kv, ["claude"], tally),
    resolveOwner: guard("claude", opts.deps?.resolveOwner ?? realResolveOwner, kv, ["claude"], tally),
    kv,
  };
  const { geocode, getBuilding, getWarmPlaces, getWeather } = deps.data;
  // Repairs that may need retries (Redis) are handed to after(); with the memory store they finish at once.
  const repairBg = typeof kv.repair === "function" ? opts.background : undefined;

  try {
    emit({ type: "step", label: "Finding your building", tool: "geosearch" });
    let geo = opts.geo;
    if (!geo) {
      try {
        geo = await withTimeout(geocode(req.address), 10000, "geocode");
      } catch (e) {
        logErr("geocode", e);
      }
    }
    // No building, no run: nothing paid is called for an address we can't place.
    if (!geo?.bbl) {
      emit({ type: "error", message: MSG_NONE });
      emit({ type: "done", ms: Date.now() - t0 });
      return;
    }
    emit({ type: "geo", geo });
    const { lat, lng, bbl } = geo;
    const address = geo.label;

    // --- City data in parallel (free) ---
    let verdict: HeatVerdict | undefined;
    const weatherP = (async () => {
      emit({ type: "step", label: "Checking the temperature outside", tool: "weather" });
      let w: Weather;
      try { w = await withTimeout(getWeather(lat, lng), 8000, "weather"); }
      catch { w = await withTimeout(weatherFallback(lat, lng), 8000, "weather fallback"); }
      emit({ type: "weather", weather: w });
      verdict = owedHeat(new Date(), w.outdoorF, indoorF);
      emit({ type: "verdict", verdict });
    })().catch((e) => {
      logErr("weather", e);
      emit({ type: "step", label: "The outdoor temperature is unavailable right now" });
    });

    let building: BuildingRecord | undefined;
    // When each city dataset was last updated (free, cached for hours); left out if it isn't back with the record.
    // Free public data: kept in this instance's memory, never in Redis (a test's own store is used if it passes one).
    const freshP = datasetsUpdatedAt(REPORT_DATASETS, opts.deps?.kv ? failover(opts.deps.kv) : memoryStore).catch(() => ({}));
    const buildingP = (async () => {
      emit({ type: "step", label: "Pulling HPD and 311 records", tool: "nyc-open-data" });
      building = await withTimeout(getBuilding(geo), BUILDING_BUDGET_MS + 3000, "building");
      const fresh = await Promise.race([freshP, sleep(1500).then(() => ({}))]);
      if (Object.keys(fresh).length) building = { ...building, dataUpdatedAt: fresh };
      emit({ type: "building", building: clientBuilding(building) });
    })().catch((e) => {
      logErr("building", e);
      emit({ type: "step", label: "City records are unavailable right now" });
    });

    let warmDataset: WarmPlace | undefined;
    const warmP = (async () => {
      const places = await withTimeout(getWarmPlaces(lat, lng, 3), 10000, "warm places");
      warmDataset = places[0];
    })().catch(() => {});

    // --- Budget decisions (made once per run) ---
    // Pause switch: a provider refused us recently (credits, billing, key, rate limit). While the AI is paused no Claude
    // call is made (template pack) and no slot is taken; while either is paused no new Tavily call is made.
    // Store unreachable (Redis down, slow or erroring): the run is treated as "research paused": no Tavily, no Claude,
    // the built-in pack and the paused notice. Paid work never falls back to per-instance counting.
    let storeDown = false;
    const orDown = <T,>(p: Promise<T>, dflt: T) => p.catch(() => { storeDown = true; return dflt; });
    // The pause flags and the saved research in one read, before any slot is taken (a run that can't read them takes none).
    const start = await orDown(pausesWith<WebBundle>(deps.kv, [webKey(bbl)]), { flags: {} as { web?: number; ai?: number }, extra: [] as (WebBundle | undefined)[] });
    const paused = start.flags;
    // The New York day this run's slots are taken from; a slot given back goes back to the same day.
    const capDay = nyDayKey();
    // AI: one slot per run that will call Claude. Past the cap, no Claude call at all (template pack). A slot request
    // that fails counts as "store down" (whether it was counted can't be known; it is not given back, see README).
    const packSlot = !storeDown && !paused.ai ? await orDown<boolean | undefined>(takePackRun(deps.kv, capDay), undefined) : undefined;
    if (packSlot !== undefined) usage.add(packSlot ? "cap.pack.taken" : "cap.pack.full", 1, capDay);
    let aiOk = packSlot === true;
    let hit: CachedWeb | undefined = opts.fresh || storeDown ? undefined : cachedFrom(bbl, start.extra[0], deps.kv);
    if (storeDown) {
      aiOk = false;
      // The demo building's committed recording still shows; nothing else is read or written for the rest of the run
      // (a scratch store, so later reads find nothing instead of failing).
      if (!opts.fresh) hit = seedFor(bbl);
      deps.kv = new MemoryKV();
    }
    const blocked = storeDown || !!(paused.web || paused.ai);
    // A run that starts with research paused: the store can't be reached, or a provider's pause flag is on.
    if (storeDown) usage.add("run.paused.store");
    else if (paused.web || paused.ai) usage.add("run.paused.provider");
    let pausedNotice = blocked ? WEB_RESEARCH_PAUSED_NOTICE : WEB_PAUSED_NOTICE;
    let cached: WebBundle | undefined = hit?.bundle;
    let webNotice: string | undefined;
    let job: LaneJob | undefined;
    let ownJob = false; // this run started the job (and took its web slot); false when it joined another run's job
    let waited = false; // waited for another instance's saved research
    const ctxNow = (): Ctx => {
      const o = building?.owner;
      return { address, owner: o?.name, headOfficer: o?.headOfficer, borough: geo.borough, businessAddress: o?.businessAddress };
    };
    const ctxP = Promise.race([buildingP, sleep(6000)]).then(ctxNow);
    const ownerCtxP = buildingP.then(ctxNow);
    // Lanes that errored more than an hour ago (or were left pending by a process that is gone) are retried, alone,
    // if today's budget allows.
    const retry = hit?.from === "cache" && !isComplete(hit.bundle) ? lanesToRetry(hit.bundle, Date.now(), bbl) : [];

    // No await between this check and jobs.set: the first run to get here claims the building's job and every later
    // run joins it, so concurrent runs make one set of lane calls and spend one daily web slot.
    if (blocked) {
      // Paused: no new lane job, and none joined (its lanes may be the ones being refused). Saved research still shows.
    } else if (jobs.has(bbl)) {
      job = jobs.get(bbl)!;
    } else if (aiOk && (!hit || retry.length)) {
      const base = hit && retry.length ? hit.bundle : undefined;
      // The lock and the slot are taken inside the job (no await here), so runs in this process still join it.
      const claim = claimWeb(bbl, deps.kv, capDay, repairBg, usage);
      const j = startLaneJob(bbl, claim.then((c) => c.ok), capDay, ctxP, ownerCtxP, warmP.then(() => warmDataset), deps, base, base ? retry : undefined, opts.background, usage);
      ownJob = true;
      j.claim = claim;
      const lockKv = repairKv(deps.kv);
      // The lock is released once every lane has settled and the bundle is saved (not held across the 24-hour cache);
      // retried, and handed to after() so a serverless host waits for it.
      task(repairBg, "lock release", async () => {
        const c = await claim;
        if (!c.ok) return;
        await j.all.catch(() => undefined);
        await releaseWebLock(bbl, c.token, lockKv);
      });
      job = j;
      jobs.set(bbl, job);
    }
    const claim = job?.claim ? await job.claim : undefined;
    // The store failed while taking the building's lock or web slot (a run that started with it down is counted above).
    if (claim && !claim.ok && claim.why === "store" && !storeDown) usage.add("run.paused.store");
    if (job && !(await job.started) && claim && !claim.ok && claim.why === "held") {
      // Another instance is searching this building right now: wait for its saved research instead of paying again.
      emit({ type: "step", label: "Another search for this building is running; waiting for its results", tool: "cache" });
      const j = job;
      const b = await (j.remote ??= waitForOtherInstance(bbl, deps.kv));
      if (b) { hit = { bundle: b, from: "cache" }; waited = true; }
      cached = hit?.bundle;
    }
    if (job && (await job.started)) {
      cached = undefined;
      // Where this run's web findings come from (one web.* per run): its own paid searches, or another run's.
      usage.add(!ownJob ? "web.joined" : job.kind === "retry" ? "web.retry" : "web.fresh");
      emit({
        type: "step",
        label: job.kind === "retry" ? "Using saved web research and retrying what failed earlier" : "Searching the live web",
        tool: "tavily",
      });
      job.subscribe(emit);
    } else {
      job = undefined; // no web slot left today: nothing was started
      usage.add(!hit ? "web.none" : hit.from === "seed" ? "web.seed" : waited ? "web.joined" : "web.cache");
      if (hit) {
        const at = hit.from === "seed" ? hit.recordedAt! : hit.bundle.savedAt;
        emit({
          type: "step",
          label: hit.from === "seed" ? `Using web research recorded on ${shortDate(at)}` : "Using web research saved for this building in the last 24 hours",
          tool: "cache",
        });
        const lanes = hit.laneSummary ?? hit.bundle.lanes.map((l) => ({ lane: l.lane, sources: laneCount(l), foundAt: at }));
        for (const l of lanes) emit({ type: "lane", lane: l.lane, status: "done", sources: l.sources, foundAt: l.foundAt });
        for (const id of [...hit.bundle.failed, ...(hit.bundle.pending ?? [])]) emit({ type: "lane", lane: id, status: "error", message: "unavailable" });
      } else if (claim && !claim.ok && claim.why === "held") {
        // The other instance's search saved nothing (it found nothing, failed, or stopped): the calm "didn't respond".
        webNotice = WEB_DOWN_NOTICE;
      } else {
        // Paused by the switch, store unreachable, AI capped (raw web results can't be shown unchecked), or no web slot today.
        webNotice = claim && !claim.ok && claim.why === "store" ? WEB_RESEARCH_PAUSED_NOTICE : pausedNotice;
      }
    }

    // Phase 1 of a running job (or the cache) is enough for the owner profile and the first rows.
    const bundleP: Promise<WebBundle | undefined> = cached ? Promise.resolve(cached) : job ? job.phase1 : Promise.resolve(undefined);
    // The drop-in center: the city dataset first; if it has none, the warm lane's place (bounded by that lane's timeout).
    const warmLaneP: Promise<WarmPlace | undefined> = job
      ? job.warm
      : Promise.resolve(hit?.warmPlace ?? (cached?.lanes.find((l) => l.lane === "warm") as { place?: WarmPlace } | undefined)?.place);

    // --- Action pack: written from the verdict, the city record, the tenant's own inputs and the drop-in center only.
    // No web material goes into it, so it never waits for the web lanes.
    const packP = (async () => {
      await Promise.all([weatherP, buildingP, warmP]);
      const warmPlace = warmDataset ?? (await warmLaneP.catch(() => undefined));
      if (warmPlace) emit({ type: "warm_place", place: warmPlace });
      const template = (notice: string) => buildTemplatePack({ address, unit, today, indoorF, verdict, building, warmPlace, notice });
      let pack: ActionPack;
      if (!aiOk) {
        pack = template(templateNotice(language));
      } else if (gone()) {
        return; // client left: don't start a Claude call nobody will read
      } else {
        emit({ type: "step", label: "Claude is writing your action pack", tool: "claude" });
        try {
          const out = await withTimeout(deps.synthesize({ address, unit, today, indoorF, language, verdict, building, warmPlace, mode: "pack" }), 60000, "claude pack");
          // A field that names someone who may not be named is replaced by the built-in version (no explanation).
          const nf = out.namedFields ?? {};
          if (verdict && out.explanation && !nf.explanation) emit({ type: "verdict", verdict, explanation: out.explanation });
          pack = out.pack;
          if (nf.text311 || nf.demandLetter) {
            const t = template(templateNotice(language));
            pack = { ...pack, ...(nf.text311 ? { text311: t.text311 } : {}), ...(nf.demandLetter ? { demandLetter: t.demandLetter } : {}) };
          }
        } catch (e) {
          logErr("pack", e);
          usage.add("pack.claude_failed");
          // Refused by Anthropic (or paused meanwhile): nothing was written, so the run's AI slot is given back.
          if (refusedBy(e)) {
            // The slot is given back, so this run makes no further Claude call (fact-check, owner lookup) either.
            aiOk = false;
            pausedNotice = WEB_RESEARCH_PAUSED_NOTICE;
            usage.add("cap.pack.returned", 1, capDay);
            task(repairBg, "give back AI slot", () => giveBackPackRun(deps.kv, capDay));
          }
          pack = template(templateNotice(language));
        }
      }
      emit({ type: "action_pack", pack });
    })().catch((e) => {
      logErr("pack outer", e);
      emit({ type: "error", message: "The action pack couldn't be written. Please try again." });
    });

    // --- Fact-checked web rows, in two phases ---
    // Phase 1: the news, tenants, entity and warm lanes (and the dossier if it already finished) are checked as soon as
    // they are in. Phase 2: the dossier, which takes longest, is checked alone when it returns and its rows are
    // appended. Each lane's material is checked once per building: the cache records which lanes are in the rows
    // (rowsLanes), and the shared function re-reads the cache before it calls Claude.
    // Only the lanes of this phase's bundle are checked here: a lane merged meanwhile (the dossier) waits for phase 2,
    // so the first rows are never held back by it.
    const checkRows = async (fallback: WebBundle, want: Set<LaneId>): Promise<ReportRow[]> => {
      const todoOf = (b: WebBundle) => uncheckedLanes(b).filter((l) => want.has(l.lane));
      let last = fallback.rows ?? [];
      let unsaved = false; // checked rows that could not be saved: shown, never checked (paid for) again in this run
      for (let i = 0; i < 3; i++) {
        const live = await readWeb(bbl, deps.kv).catch(() => undefined);
        const b = live ?? fallback;
        if (!todoOf(b).length) return b.rows ?? [];
        const got = await shared(`rows:${bbl}`, async () => {
          const cur = (await readWeb(bbl, deps.kv).catch(() => undefined)) ?? b;
          const todo = todoOf(cur);
          if (!todo.length) return cur.rows ?? [];
          if (!aiOk) throw new ProviderPausedError("claude");
          const out = await withTimeout(deps.synthesize({ address, language: "English", building, lanes: todo, tagLanes: cur.lanes, shownRows: cur.rows, mode: "rows" }), 45000, "claude fact-check");
          // Paid for: saved with retries; if the store stays down, shown anyway.
          let rows: ReportRow[];
          try {
            rows = await addRows(bbl, todo.map((l) => l.lane), out.rows, repairKv(deps.kv), cur);
            // Rows checked without an owner on record stay marked so (null) until they are checked again with one.
            const owner = building?.owner?.name ?? null;
            await patchWeb(bbl, { rowsOwner: cur.rows?.length && cur.rowsOwner === null ? null : owner }, repairKv(deps.kv));
          } catch (e) {
            logErr("save checked rows", e);
            unsaved = true;
            rows = appendRows(cur.rows ?? [], out.rows);
          }
          return rows;
        });
        last = got;
        if (!live || unsaved) return got; // nothing cached to re-read, or the store can't hold it
      }
      return last;
    };
    // `want`: the lanes this phase checks. `more`: the dossier is still running (phase 1 only).
    // Rows as shown: without an owner on record in this run, only rows tied to this building's address (also for rows
    // saved by an earlier run that had one).
    const scoped = async (rows: ReportRow[], from: WebBundle) => {
      await buildingP;
      return ownerScopeFilter(rows, building ?? { geo, owner: undefined }, from.lanes);
    };
    const showRows = async (bundle: WebBundle, phase: 1 | 2, want: Set<LaneId>, more = false) => {
      const lanes = bundle.lanes.filter((l) => want.has(l.lane));
      // Saved rows were checked without an owner on record, and this run has one: check them again against it.
      if (aiOk && lanes.length) {
        await buildingP;
        const live = await readWeb(bbl, deps.kv);
        // Also when every row was left out then (rows: []): the lanes are still there to check. Only the check is redone
        // (one Claude call); the saved search results are reused, and the new rows are marked with the owner, so it runs once.
        if (building?.owner?.name && live?.rowsOwner === null && (live.rows !== undefined || !!live.rowsLanes?.length)) {
          await patchWeb(bbl, { rows: undefined, rowsLanes: undefined, rowsOwner: undefined }, deps.kv);
          bundle = { ...bundle, rows: undefined, rowsLanes: undefined, rowsOwner: undefined };
        }
      }
      if (!lanes.length && !bundle.rows) {
        // No material for this phase: nothing to check, so no Claude call. (The demo seed has rows and no lane
        // material.) While the dossier is still running the web isn't "down" yet: say nothing until it returns.
        if (!more) emit({ type: "rows", rows: [], notice: (await webBlocked(deps.kv)) ? WEB_RESEARCH_PAUSED_NOTICE : WEB_DOWN_NOTICE });
        else emit({ type: "rows", rows: [] });
        return;
      }
      const todo = uncheckedLanes((await readWeb(bbl, deps.kv)) ?? bundle).filter((l) => want.has(l.lane));
      if (todo.length) {
        if (!aiOk || (await pauses(deps.kv)).ai) {
          if (phase === 1) emit({ type: "rows", rows: await scoped(bundle.rows ?? [], bundle), notice: bundle.rows?.length ? undefined : (await webBlocked(deps.kv)) ? WEB_RESEARCH_PAUSED_NOTICE : pausedNotice });
          return;
        }
        if (gone()) return;
        await buildingP;
        emit({ type: "step", label: phase === 2 ? "Claude is fact-checking the landlord research" : "Claude is fact-checking the web findings", tool: "claude" });
      }
      emit({ type: "rows", rows: await scoped(await checkRows(bundle, want), bundle) });
    };
    const rowsP = (async () => {
      if (webNotice) {
        emit({ type: "rows", rows: [], notice: webNotice });
        return;
      }
      const b1 = await bundleP;
      if (!b1) return;
      const more = !!job?.dossierLate;
      const want1 = new Set(b1.lanes.map((l) => l.lane));
      // Each phase has its own error handling: a phase-1 failure doesn't stop the dossier's rows.
      let shown = 0;
      try {
        await showRows(b1, 1, want1, more);
        shown = ((await readWeb(bbl, deps.kv)) ?? b1).rows?.length ?? 0;
      } catch (e) {
        logErr("rows phase 1", e);
        // Claude refused (credits, billing, key) or the pause switch went on: one calm notice, not an error.
        if (pausedBy(e)) emit({ type: "rows", rows: [], notice: WEB_RESEARCH_PAUSED_NOTICE });
        else emit({ type: "error", scope: "web", message: more ? "Some web findings couldn't be checked." : "The web findings couldn't be checked this time." });
      }
      if (!more || !job) return;
      const b2 = await job.all.catch(() => undefined);
      // Client gone: the dossier is merged into the cache and the next run checks it (late merge).
      if (!b2 || gone()) return;
      if (!b2.lanes.some((l) => l.lane === "dossier")) {
        // The dossier failed or timed out: if nothing at all came back, say the web didn't respond.
        if (!b2.lanes.length && !shown) emit({ type: "rows", rows: [], notice: (await webBlocked(deps.kv)) ? WEB_RESEARCH_PAUSED_NOTICE : WEB_DOWN_NOTICE });
        return;
      }
      try {
        await showRows(b2, 2, new Set(["dossier"] as LaneId[]));
      } catch (e) {
        logErr("rows phase 2", e);
        if (!pausedBy(e)) emit({ type: "error", scope: "web", message: "The landlord research couldn't be checked this time." });
      }
    })().catch((e) => {
      logErr("rows", e);
      if (pausedBy(e)) emit({ type: "rows", rows: [], notice: WEB_RESEARCH_PAUSED_NOTICE });
      else emit({ type: "error", scope: "web", message: "The web findings couldn't be checked this time." });
    });

    // --- Owner profile (from the entity lane) ---
    const entityP = (async () => {
      const bundle = await bundleP;
      if (!bundle) return;
      await buildingP;
      const o = building?.owner;
      if (!o) return;
      let profile: OwnerProfile | null | undefined = bundle.profile;
      if (profile === undefined) {
        const lane = bundle.lanes.find((l) => l.lane === "entity");
        if (!lane || lane.lane !== "entity" || !aiOk || gone()) return;
        profile = await shared(`profile:${bbl}`, async () => {
          // Re-read the cache first: an earlier run may have resolved it already.
          const cur = await readWeb(bbl, deps.kv).catch(() => undefined);
          if (cur && cur.profile !== undefined) return cur.profile;
          const p = await withTimeout(deps.resolveOwner(o, address, lane), 30000, "owner identity");
          // Saved only while the cache holds this same entity result (a retried entity lane redoes the profile).
          const now = await readWeb(bbl, deps.kv).catch(() => undefined);
          if (now?.lanes.find((l) => l.lane === "entity") && JSON.stringify(now.lanes.find((l) => l.lane === "entity")) === JSON.stringify(lane)) await patchWeb(bbl, { profile: p }, repairKv(deps.kv)).catch((e) => logErr("save owner profile", e));
          return p;
        });
      }
      if (profile) emit({ type: "owner_profile", profile });
    })().catch((e) => {
      logErr("owner identity", e);
    });

    // "done" only after the lane job has settled, so no lane is left spinning under "done".
    await Promise.all([packP, rowsP, entityP, job ? job.all.catch(() => undefined) : undefined]);
    emit({ type: "done", ms: Date.now() - t0 });
    await logUsage(storeDown ? kv : deps.kv);
  } catch (e) {
    logErr("run", e);
    emit({ type: "error", message: "Something went wrong on our side. Please try again in a minute." });
  }
}
