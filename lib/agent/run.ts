// Agent pipeline: city data first (fast paint), then four Tavily lanes in parallel, then one Claude call.
import { owedHeat } from "../heat-law";
import type { AgentEvent, AgentRequest, BuildingRecord, Geo, HeatVerdict, LaneId, WarmPlace, Weather } from "../types";
import { synthesize } from "./claude";
import { LANE_TIMEOUT_MS, laneDossier, laneEntity, laneNews, laneTenants, laneWarm, withTimeout, type LaneContext, type LaneResult } from "../tavily/lanes";
import { resolveOwner } from "./entity";

export type Emit = (e: AgentEvent) => void;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Fallback if the data layer's weather is unavailable: Open-Meteo, no key.
async function weatherFallback(lat: number, lng: number): Promise<Weather> {
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m&temperature_unit=fahrenheit`);
  const j = await r.json();
  return { outdoorF: j.current.temperature_2m, observedAt: new Date().toISOString(), source: "Open-Meteo" };
}

type DataLayer = typeof import("../data");
async function loadData(): Promise<DataLayer> {
  try {
    return await import("../data");
  } catch (e) {
    const fail = async () => { throw new Error(`data layer unavailable: ${msg(e)}`); };
    return { geocode: fail, getBuilding: fail, getWarmPlaces: fail, getWeather: fail, getNearbyComplaints: fail } as unknown as DataLayer;
  }
}

export async function runAgent(req: AgentRequest, emit: Emit): Promise<void> {
  const t0 = Date.now();
  const { geocode, getBuilding, getWarmPlaces, getWeather } = await loadData();
  const language = req.language || "English";
  try {
    emit({ type: "step", label: "Finding your building", tool: "geosearch" });
    let geo: Geo | undefined;
    try {
      geo = await withTimeout(geocode(req.address), 10000, "geocode");
      emit({ type: "geo", geo });
    } catch (e) {
      emit({ type: "step", label: `Couldn't pin the address on the city map (${msg(e)}); searching the web anyway` });
    }
    const lat = geo?.lat ?? 40.7128;
    const lng = geo?.lng ?? -73.935;

    // --- City data in parallel ---
    let verdict: HeatVerdict | undefined;
    const weatherP = (async () => {
      emit({ type: "step", label: "Checking the temperature outside", tool: "weather" });
      let w: Weather;
      try { w = await withTimeout(getWeather(lat, lng), 8000, "weather"); }
      catch { w = await withTimeout(weatherFallback(lat, lng), 8000, "weather fallback"); }
      emit({ type: "weather", weather: w });
      verdict = owedHeat(new Date(), w.outdoorF, req.indoorF);
      emit({ type: "verdict", verdict });
    })().catch((e) => emit({ type: "step", label: `Weather unavailable: ${msg(e)}` }));

    let building: BuildingRecord | undefined;
    const buildingP = (async () => {
      if (!geo) return;
      emit({ type: "step", label: "Pulling HPD and 311 records", tool: "nyc-open-data" });
      building = await withTimeout(getBuilding(geo), 20000, "building");
      emit({ type: "building", building });
    })().catch((e) => emit({ type: "step", label: `City records unavailable: ${msg(e)}` }));

    let warmDataset: WarmPlace | undefined;
    const warmP = (async () => {
      if (!geo) return;
      const places = await withTimeout(getWarmPlaces(lat, lng, 3), 10000, "warm places");
      warmDataset = places[0];
    })().catch(() => {});

    // Start lanes once we have the owner, or after 6s on the address alone.
    await Promise.race([buildingP, sleep(6000)]);
    const ctx: LaneContext = { address: geo?.label ?? req.address, owner: building?.owner?.name, headOfficer: building?.owner?.headOfficer, borough: geo?.borough };

    emit({ type: "step", label: "Searching the live web (5 lanes)", tool: "tavily" });
    const runLane = async (id: LaneId, fn: (progress: (m: string, s?: number) => void) => Promise<LaneResult>): Promise<LaneResult | null> => {
      emit({ type: "lane", lane: id, status: "start" });
      try {
        const r = await withTimeout(fn((m, s) => emit({ type: "lane", lane: id, status: "progress", message: m, sources: s })), LANE_TIMEOUT_MS[id], id);
        const n = r.lane === "dossier" ? r.sources.length : r.docs.length;
        emit({ type: "lane", lane: id, status: "done", sources: n });
        return r;
      } catch (e) {
        emit({ type: "lane", lane: id, status: "error", message: msg(e) });
        return null;
      }
    };

    const dossierP = runLane("dossier", (p) => laneDossier(ctx, p));
    // Owner identity (Tavily Entity skill): runs on its own, never blocks the pack or the rows.
    const entityP = (async () => {
      await buildingP; // needs the registered owner; doesn't block the other lanes
      const o = building?.owner;
      const r = await runLane("entity", (p) => laneEntity({ ...ctx, owner: o?.name, headOfficer: o?.headOfficer, businessAddress: o?.businessAddress }, p));
      if (!r || r.lane !== "entity" || !o) return;
      const profile = await withTimeout(resolveOwner(o, ctx.address, r), 30000, "owner identity");
      emit({ type: "owner_profile", profile });
    })().catch((e) => emit({ type: "step", label: `Owner identity unavailable: ${msg(e)}` }));
    const fastP = Promise.all([
      runLane("news", async (p) => {
        const r = await laneNews(ctx, p);
        if (r.image) emit({ type: "image", url: r.image.url, sourceUrl: r.image.sourceUrl });
        return r;
      }),
      runLane("tenants", (p) => laneTenants(ctx, p)),
      runLane("warm", async (p) => {
        await warmP;
        const r = await laneWarm(ctx, p, warmDataset);
        if (r.place) emit({ type: "warm_place", place: r.place });
        return r;
      }),
    ]);

    // Action pack: as soon as city record, verdict and the fast lanes are in (runs while the dossier researches).
    const packP = (async () => {
      const [fast] = await Promise.all([fastP, weatherP, buildingP, warmP]);
      const ok = fast.filter((l): l is LaneResult => !!l);
      const warmPlace = (ok.find((l) => l.lane === "warm") as { place?: WarmPlace } | undefined)?.place ?? warmDataset;
      if (warmPlace && !ok.some((l) => l.lane === "warm")) emit({ type: "warm_place", place: warmPlace });
      emit({ type: "step", label: "Claude is writing your action pack", tool: "claude" });
      const out = await withTimeout(synthesize({ address: ctx.address, language, verdict, building, lanes: ok, warmPlace, mode: "pack" }), 60000, "claude pack");
      if (verdict) emit({ type: "verdict", verdict, explanation: out.explanation });
      emit({ type: "action_pack", pack: out.pack });
    })().catch((e) => emit({ type: "error", message: `Action pack failed: ${msg(e)}` }));

    // Fact-checked web rows: after all lanes.
    const rowsP = (async () => {
      const lanes = [await dossierP, ...(await fastP)];
      const ok = lanes.filter((l): l is LaneResult => !!l);
      emit({ type: "step", label: "Claude is fact-checking the web findings", tool: "claude" });
      const out = await withTimeout(synthesize({ address: ctx.address, language, verdict, building, lanes: ok, mode: "rows" }), 45000, "claude fact-check");
      emit({ type: "rows", rows: out.rows });
    })().catch((e) => emit({ type: "error", message: `Fact-check failed: ${msg(e)}` }));

    await Promise.all([packP, rowsP, entityP]);
    emit({ type: "done", ms: Date.now() - t0 });
  } catch (e) {
    emit({ type: "error", message: msg(e) });
  }
}
