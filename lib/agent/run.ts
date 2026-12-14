// Agent pipeline: city data first (fast paint), then the Tavily lanes (or their 24-hour cache), then Claude.
// Spend controls live here: per-building web cache shared by concurrent runs, daily caps on web and AI runs,
// a built-in template pack when the AI is capped or fails, and no new AI calls once the client has gone.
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
import { store, type KV } from "../server/store";
import { takePackRun, takeWebRun } from "../server/limits";
import { addRows, getWeb, isComplete, lanesToRetry, markLaneFailed, mergeLane, patchWeb, putWeb, readWeb, shared, trackLane, uncheckedLanes, type WebBundle } from "../server/webcache";

export type Emit = (e: AgentEvent) => void;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
// Details go to the server log only; users see short plain messages.
const logErr = (where: string, e: unknown) => console.error(`[agent] ${where}:`, msg(e));

export const WEB_PAUSED_NOTICE = "Live web research is paused for today because of high demand. City records and your action pack still work.";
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
};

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

type LaneJob = {
  kind: "fresh" | "retry";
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
  ctxP: Promise<Ctx>,
  ownerCtxP: Promise<Ctx>,
  warmFallbackP: Promise<WarmPlace | undefined>,
  deps: Deps,
  base?: WebBundle,
  only?: LaneId[],
): LaneJob {
  const started = slot.catch(() => false);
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
  const late: LaneResult[] = [];
  const settled = new Set<LaneId>();
  let written = false;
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
      send({ type: "lane", lane: id, status: "done", sources: laneCount(r) });
      return r;
    } catch (e) {
      reported = true;
      settled.add(id);
      logErr(`lane ${id}`, e);
      if (e instanceof TimeoutError) {
        // Not abandoned: the call is billed either way, so keep its result when it arrives.
        if (!written) pending.push(id);
        p.then(
          async (r) => {
            if (!written) { drop(pending, id); late.push(r); return; }
            for (let i = 0; i < 3; i++) {
              if (await mergeLane(bbl, r, deps.kv)) { console.warn(`[agent] lane ${id} finished after its timeout; merged into the cache, its rows are checked by the next run`); return; }
              await sleep(1000);
            }
          },
          async (err) => {
            logErr(`lane ${id} (after timeout)`, err);
            if (!written) { drop(pending, id); failed.push(id); failedAt[id] = new Date().toISOString(); return; }
            await markLaneFailed(bbl, id, deps.kv);
          },
        );
      } else if (!written) {
        failed.push(id);
        failedAt[id] = new Date().toISOString();
      } else {
        await markLaneFailed(bbl, id, deps.kv);
      }
      send({ type: "lane", lane: id, status: "error", message: "unavailable" });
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
    await putWeb(bbl, bundle, deps.kv);
    return bundle;
  })();
  job.all = (async (): Promise<WebBundle | undefined> => {
    const b1 = await job.phase1;
    if (!b1 || !job.dossierLate) return b1;
    const r = await dossierRun.catch(() => null); // settles by the dossier's time limit
    if (r) {
      for (let i = 0; i < 3; i++) {
        if (await mergeLane(bbl, r, deps.kv)) break;
        await sleep(200);
      }
    }
    // A failure was already recorded by run(); a timeout leaves the lane pending (merged later if it finishes).
    return (await readWeb(bbl, deps.kv)) ?? b1;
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
  // Stop emitting once the client has disconnected.
  const emit: Emit = (e) => {
    if (!gone()) emitRaw(e);
  };
  const unit = sanitizeUnit(req.unit);
  const indoorF = sanitizeIndoorF(req.indoorF);
  const today = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", dateStyle: "long" }).format(new Date());
  const language = isLanguage(req.language) ? req.language : "English";
  const deps: Deps = {
    data: opts.deps?.data ?? (await loadData()),
    lanes: opts.deps?.lanes ?? { dossier: laneDossier, news: laneNews, tenants: laneTenants, warm: laneWarm, entity: laneEntity },
    synthesize: opts.deps?.synthesize ?? realSynthesize,
    resolveOwner: opts.deps?.resolveOwner ?? realResolveOwner,
    kv: opts.deps?.kv ?? store,
  };
  const { geocode, getBuilding, getWarmPlaces, getWeather } = deps.data;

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
    const buildingP = (async () => {
      emit({ type: "step", label: "Pulling HPD and 311 records", tool: "nyc-open-data" });
      building = await withTimeout(getBuilding(geo), BUILDING_BUDGET_MS + 3000, "building");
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
    // AI: one slot per run that will call Claude. Past the cap, no Claude call at all (template pack).
    const aiOk = await takePackRun(deps.kv);
    const hit = opts.fresh ? undefined : await getWeb(bbl, deps.kv);
    let cached: WebBundle | undefined = hit?.bundle;
    let webNotice: string | undefined;
    let job: LaneJob | undefined;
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
    if (jobs.has(bbl)) {
      job = jobs.get(bbl)!;
    } else if (aiOk && (!hit || retry.length)) {
      const base = hit && retry.length ? hit.bundle : undefined;
      job = startLaneJob(bbl, takeWebRun(deps.kv), ctxP, ownerCtxP, warmP.then(() => warmDataset), deps, base, base ? retry : undefined);
      jobs.set(bbl, job);
    }
    if (job && (await job.started)) {
      cached = undefined;
      emit({
        type: "step",
        label: job.kind === "retry" ? "Using saved web research and retrying what failed earlier" : "Searching the live web (5 lanes)",
        tool: "tavily",
      });
      job.subscribe(emit);
    } else {
      job = undefined; // no web slot left today: nothing was started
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
      } else {
        webNotice = WEB_PAUSED_NOTICE; // AI capped (raw web results can't be shown unchecked) or no web slot today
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
      for (let i = 0; i < 3; i++) {
        const live = await readWeb(bbl, deps.kv);
        const b = live ?? fallback;
        if (!todoOf(b).length) return b.rows ?? [];
        const got = await shared(`rows:${bbl}`, async () => {
          const cur = (await readWeb(bbl, deps.kv)) ?? b;
          const todo = todoOf(cur);
          if (!todo.length) return cur.rows ?? [];
          const out = await withTimeout(deps.synthesize({ address, language: "English", building, lanes: todo, tagLanes: cur.lanes, shownRows: cur.rows, mode: "rows" }), 45000, "claude fact-check");
          return addRows(bbl, todo.map((l) => l.lane), out.rows, deps.kv, cur);
        });
        last = got;
        if (!live) return got; // nothing cached to re-read
      }
      return last;
    };
    // `want`: the lanes this phase checks. `more`: the dossier is still running (phase 1 only).
    const showRows = async (bundle: WebBundle, phase: 1 | 2, want: Set<LaneId>, more = false) => {
      const lanes = bundle.lanes.filter((l) => want.has(l.lane));
      if (!lanes.length && !bundle.rows) {
        // No material for this phase: nothing to check, so no Claude call. (The demo seed has rows and no lane
        // material.) While the dossier is still running the web isn't "down" yet: say nothing until it returns.
        if (!more) emit({ type: "rows", rows: [], notice: WEB_DOWN_NOTICE });
        else emit({ type: "rows", rows: [] });
        return;
      }
      const todo = uncheckedLanes((await readWeb(bbl, deps.kv)) ?? bundle).filter((l) => want.has(l.lane));
      if (todo.length) {
        if (!aiOk) {
          if (phase === 1) emit({ type: "rows", rows: bundle.rows ?? [], notice: bundle.rows?.length ? undefined : WEB_PAUSED_NOTICE });
          return;
        }
        if (gone()) return;
        await buildingP;
        emit({ type: "step", label: phase === 2 ? "Claude is fact-checking the landlord research" : "Claude is fact-checking the web findings", tool: "claude" });
      }
      emit({ type: "rows", rows: await checkRows(bundle, want) });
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
        emit({ type: "error", scope: "web", message: more ? "Some web findings couldn't be checked." : "The web findings couldn't be checked this time." });
      }
      if (!more || !job) return;
      const b2 = await job.all.catch(() => undefined);
      // Client gone: the dossier is merged into the cache and the next run checks it (late merge).
      if (!b2 || gone()) return;
      if (!b2.lanes.some((l) => l.lane === "dossier")) {
        // The dossier failed or timed out: if nothing at all came back, say the web didn't respond.
        if (!b2.lanes.length && !shown) emit({ type: "rows", rows: [], notice: WEB_DOWN_NOTICE });
        return;
      }
      try {
        await showRows(b2, 2, new Set(["dossier"] as LaneId[]));
      } catch (e) {
        logErr("rows phase 2", e);
        emit({ type: "error", scope: "web", message: "The landlord research couldn't be checked this time." });
      }
    })().catch((e) => {
      logErr("rows", e);
      emit({ type: "error", scope: "web", message: "The web findings couldn't be checked this time." });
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
          const cur = await readWeb(bbl, deps.kv);
          if (cur && cur.profile !== undefined) return cur.profile;
          const p = await withTimeout(deps.resolveOwner(o, address, lane), 30000, "owner identity");
          // Saved only while the cache holds this same entity result (a retried entity lane redoes the profile).
          const now = await readWeb(bbl, deps.kv);
          if (now?.lanes.find((l) => l.lane === "entity") && JSON.stringify(now.lanes.find((l) => l.lane === "entity")) === JSON.stringify(lane)) await patchWeb(bbl, { profile: p }, deps.kv);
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
  } catch (e) {
    logErr("run", e);
    emit({ type: "error", message: "Something went wrong on our side. Please try again in a minute." });
  }
}
