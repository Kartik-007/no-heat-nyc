// Checks lib/server/usage.ts against the in-memory store: counting, the event allowlist, borough mapping, that a
// failing store is swallowed, and the stats read; then the operational counts (a run's tally, provider calls, errors
// and pauses, daily caps, outcomes, batched friction counts) through stubbed runs. No network, no paid calls.
// Run: npx tsx scripts/usage-test.ts   (without --env-file: the default store must be the in-memory one)
import { MemoryKV, memoryStore, store, type KV } from "../lib/server/store";
import { limitFree, limitRun, nyDayKey } from "../lib/server/limits";
import { RedisKV } from "../lib/server/redis-store";
import { guard, newRunTally } from "../lib/server/providers";
import { runAgent, type Deps } from "../lib/agent/run";
import { REPORT_DATASETS } from "../lib/data/freshness";
import type { AgentEvent, BuildingRecord, Geo } from "../lib/types";
import {
  ERROR_EVENTS, FRICTION_EVENTS, LIMIT_EVENTS, MGET_CHUNK, OUTCOME_EVENTS, PROVIDER_EVENTS, USAGE_EVENTS, UsageTally, VISIT_EVENTS,
  addUsage, addressChecks, boroughEvent, countLater, countUsage, flushLater, readUsage, trackUsage, type UsageEvent,
} from "../lib/server/usage";

let failed = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? "pass" : "FAIL"}  ${name}`);
  if (!ok) failed++;
}
const tick = () => new Promise((r) => setTimeout(r, 20));

async function main() {
  const kv = new MemoryKV();
  const day = nyDayKey();

  await countUsage(["search", "search.bronx"], kv);
  await countUsage(["search", "run"], kv);
  await countUsage(["search", "search"], kv); // duplicates in one call count once
  check("search counted per day", (await kv.get<number>(`use:${day}:search`)) === 3);
  check("search counted in total", (await kv.get<number>("use:total:search")) === 3);
  check("borough counted", (await kv.get<number>(`use:${day}:search.bronx`)) === 1);
  check("run counted", (await kv.get<number>("use:total:run")) === 1);

  await countUsage(["evil", "search.123 Main St", "use:total:search", "__proto__", "constructor"], kv);
  const r0 = await readUsage(1, kv);
  check("unknown events rejected", r0.totals.search === 3 && !("evil" in r0.totals));
  check("no stray keys written", (await kv.get("use:total:evil")) === undefined && (await kv.get(`use:${day}:constructor`)) === undefined);

  check("borough mapping", boroughEvent("Staten Island") === "search.staten_island" && boroughEvent("Manhattan") === "search.manhattan" && boroughEvent("Jersey City") === undefined && boroughEvent(undefined) === undefined);

  // trackUsage outside a request scope: after() throws, the writes run in the background, the call returns at once.
  let threw = false;
  try { trackUsage(["pack.copy"], kv); } catch { threw = true; }
  await tick();
  check("trackUsage outside a request does not throw", !threw);
  check("trackUsage still counts in the background", (await kv.get<number>("use:total:pack.copy")) === 1);

  // A store that fails every way: nothing throws or rejects, the caller is unaffected.
  const boom = () => { throw new Error("store down"); };
  const rejecting: KV = new Proxy({} as KV, { get: () => async () => { throw new Error("store down"); } });
  const throwing: KV = new Proxy({} as KV, { get: () => boom });
  const origWarn = console.warn;
  let warns = 0;
  console.warn = () => { warns++; };
  let ok = true;
  try {
    await countUsage(["search", "run"], rejecting);
    await countUsage(["search"], throwing);
    trackUsage(["search"], rejecting);
    trackUsage(["search"], throwing);
    await tick();
  } catch {
    ok = false;
  }
  console.warn = origWarn;
  check("store errors swallowed (rejecting and throwing stores)", ok);
  check("at most one warning per process", warns <= 1);

  // Stats: newest day first, the right length, clamped, totals intact; yesterday's counts land on yesterday.
  const yesterday = new Date(Date.now() - 24 * 3600_000);
  await countUsage(["run"], kv, yesterday);
  const r = await readUsage(30, kv);
  check("30 days returned", r.days.length === 30 && r.days[0].day === day);
  check("today row", r.days[0].search === 3 && r.days[0].run === 1 && r.days[0]["search.bronx"] === 1);
  check("yesterday row", r.days[1].day === nyDayKey(yesterday) && r.days[1].run === 1 && r.days[1].search === 0);
  check("totals", r.totals.search === 3 && r.totals.run === 2 && r.totals["pack.copy"] === 1);
  check("days clamped to 1..400", (await readUsage(0, kv)).days.length === 1 && (await readUsage(9999, kv)).days.length === 400);
  const dates = (await readUsage(400, kv)).days.map((d) => d.day);
  check("400 distinct consecutive dates", new Set(dates).size === 400);
  let mgets = 0;
  const counting: KV = new Proxy(kv, { get: (t, p) => (p === "mget" ? (k: string[]) => { mgets++; return t.mget(k); } : (t as unknown as Record<string | symbol, unknown>)[p as string]) });
  await readUsage(30, counting);
  check("stats read is one mget", mgets === 1);
  check("addressChecks", (await addressChecks(kv)) === 3);

  // MemoryKV.bumpCounters: a TTL counter expires, one without a TTL doesn't.
  const m2 = new MemoryKV();
  await m2.bumpCounters([{ key: "a", ttlMs: 30 }, { key: "b" }, { key: "a", ttlMs: 30 }]);
  check("MemoryKV bumpCounters counts", (await m2.get<number>("a")) === 2 && (await m2.get<number>("b")) === 1);
  await new Promise((r) => setTimeout(r, 60));
  check("MemoryKV bumpCounters: TTL applies, no-TTL key stays", (await m2.get("a")) === undefined && (await m2.get<number>("b")) === 1);

  // A store without bumpCounters falls back to incr per key.
  const m3 = new MemoryKV();
  const noBump: KV = { get: (k) => m3.get(k), mget: (k) => m3.mget(k), set: (k, v, t) => m3.set(k, v, t), incr: (k, t) => m3.incr(k, t), mgetBump: (k, c, t) => m3.mgetBump(k, c, t), decr: (k) => m3.decr(k), setIfAbsent: (k, v, t) => m3.setIfAbsent(k, v, t), deleteIfEquals: (k, v) => m3.deleteIfEquals(k, v) };
  await countUsage(["search", "search.queens"], noBump);
  check("fallback without bumpCounters", (await m3.get<number>("use:total:search")) === 1 && (await m3.get<number>(`use:${day}:search.queens`)) === 1);

  // RedisKV: one /pipeline request for all counters; day keys SET NX PX + INCR, total keys a plain INCR (no TTL).
  const calls: { url: string; body: string[][] }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as string[][];
    calls.push({ url, body });
    return new Response(JSON.stringify(body.map(() => ({ result: 1 }))), { status: 200 });
  }) as unknown as typeof fetch;
  const rkv = new RedisKV({ url: "https://redis.invalid", token: "t", prefix: "nh:test:", fetch: fakeFetch });
  await countUsage(["search", "search.bronx"], rkv);
  const c = calls[0];
  const cmds = c?.body.map((x) => x.join(" ")) ?? [];
  check("redis: one request", calls.length === 1 && c.url === "https://redis.invalid/pipeline");
  check("redis: 6 commands for 2 events", cmds.length === 6);
  check("redis: day keys SET NX PX then INCR", cmds[0] === `SET nh:test:use:${day}:search 0 NX PX ${400 * 24 * 3600_000}` && cmds[1] === `INCR nh:test:use:${day}:search`);
  check("redis: total keys plain INCR", cmds[2] === "INCR nh:test:use:total:search" && cmds[5] === "INCR nh:test:use:total:search.bronx");
  // A failing Redis (error status) is swallowed.
  const badFetch = (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
  const origWarn2 = console.warn;
  console.warn = () => {};
  let ok2 = true;
  try { await countUsage(["run"], new RedisKV({ url: "https://redis.invalid", token: "t", prefix: "nh:test:", fetch: badFetch })); } catch { ok2 = false; }
  console.warn = origWarn2;
  check("redis error swallowed", ok2);

  await operational();

  console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
}
main();

// ---------- Operational metrics ----------

const total = async (kv: KV, e: UsageEvent) => Number((await kv.get<number>(`use:total:${e}`)) ?? 0);

async function operational() {
  check("default store is the in-memory one (run without --env-file)", store === memoryStore);
  check("allowlist: 80 events, no duplicates", USAGE_EVENTS.length === 80 && new Set(USAGE_EVENTS).size === 80);
  check("allowlist: 46 provider error labels", ERROR_EVENTS.length === 46 && (ERROR_EVENTS as readonly string[]).includes("err.tavily.432") && (ERROR_EVENTS as readonly string[]).includes("err.claude.timeout"));

  // addUsage: n at a time, one round trip; INCRBY on Redis.
  const kv = new MemoryKV();
  const day = nyDayKey();
  await addUsage({ "tavily.lane": 5, "claude.call": 2, "web.fresh": 1 }, kv);
  check("addUsage counts n", (await total(kv, "tavily.lane")) === 5 && (await kv.get<number>(`use:${day}:claude.call`)) === 2);
  await addUsage({ "tavily.lane": 0, "claude.call": -3, "web.fresh": NaN } as Record<string, number>, kv);
  check("addUsage ignores zero, negative and NaN", (await total(kv, "tavily.lane")) === 5 && (await total(kv, "claude.call")) === 2 && (await total(kv, "web.fresh")) === 1);

  // UsageTally: collected in memory, one write at flush, later adds written at once.
  let bumps = 0;
  const counted: KV = new Proxy(kv, { get: (t, p) => (p === "bumpCounters" ? (i: { key: string; ttlMs?: number; by?: number }[]) => { bumps++; return t.bumpCounters!(i); } : (t as unknown as Record<string | symbol, unknown>)[p as string]) });
  const tally = new UsageTally(counted);
  tally.add("claude.call");
  tally.add("claude.call");
  tally.add("cap.pack.taken");
  tally.add("nope" as UsageEvent);
  check("tally holds counts, nothing written yet", bumps === 0 && tally.pending()["claude.call"] === 2 && Object.keys(tally.pending()).length === 2);
  await tally.flush();
  check("tally flush: one write", bumps === 1 && (await total(kv, "claude.call")) === 4 && (await total(kv, "cap.pack.taken")) === 1);
  // Fix 1: the route flushes when the run ends, then close()s after the drain. A late event between the two waits for
  // close() (one more write); close() with nothing waiting sends nothing; an add after close() is written on its own.
  await tally.flush();
  check("tally: a second flush with nothing waiting writes nothing", bumps === 1);
  tally.add("err.tavily.timeout");
  await tick();
  check("tally: an event after the run's flush waits for close()", bumps === 1 && (await total(kv, "err.tavily.timeout")) === 0);
  await tally.close();
  check("tally: close() writes it, in one request", bumps === 2 && (await total(kv, "err.tavily.timeout")) === 1);
  const quiet = new UsageTally(counted);
  await quiet.flush();
  await quiet.close();
  check("tally: flush and close with nothing counted send no request", bumps === 2);
  tally.add("err.tavily.timeout");
  await tick();
  check("tally: an add after close() is written on its own (after() or background)", bumps === 3 && (await total(kv, "err.tavily.timeout")) === 2);
  // Fix 4: an explicit day (a cap slot's day) is used instead of today.
  const dt = new UsageTally(kv);
  dt.add("cap.pack.taken", 1, "2026-01-01");
  await dt.flush();
  check("tally: cap events dated by the slot's day", (await kv.get<number>("use:2026-01-01:cap.pack.taken")) === 1 && (await kv.get<number>(`use:${day}:cap.pack.taken`)) === 1);

  // Fix 2: a counter write that times out never makes the shared store look down to real requests, and a skip window
  // opened by a real request never blocks a counter write.
  {
    let mode: "hang-pipeline" | "hang-get" | "ok" = "hang-pipeline";
    const sent: string[] = [];
    const slowFetch = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as unknown;
      const isPipe = url.endsWith("/pipeline");
      sent.push(isPipe ? "pipeline" : "one");
      if ((mode === "hang-pipeline" && isPipe) || (mode === "hang-get" && !isPipe)) {
        // AbortSignal.timeout's timer doesn't keep Node alive: hold the process open while "hanging".
        const keep = setTimeout(() => {}, 5000);
        await new Promise((_, rej) => init.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "TimeoutError" })))).finally(() => clearTimeout(keep));
      }
      const cmd = body as string[];
      const result = isPipe ? (body as unknown[]).map(() => ({ result: 1 })) : { result: cmd[0] === "MGET" ? cmd.slice(1).map(() => null) : null };
      return new Response(JSON.stringify(result), { status: 200 });
    }) as unknown as typeof fetch;
    const sk = new RedisKV({ url: "https://redis.invalid", token: "t", prefix: "nh:test:", fetch: slowFetch, timeoutMs: 40, skipMs: 60_000 });
    const ow = console.warn;
    console.warn = () => {};
    try {
      await countUsage(["search"], sk); // times out (swallowed)
      let getOk = true;
      try { await sk.get("x"); } catch { getOk = false; }
      check("isolation: a timed-out counter write doesn't make a following get fail", getOk && sent.join(",") === "pipeline,one");
      // The other way round: a real request times out (skip window opens for 60 s), counters still go out.
      mode = "hang-get";
      let getFailed = false;
      try { await sk.get("x"); } catch { getFailed = true; }
      let skipped = false;
      try { await sk.get("y"); } catch (e) { skipped = (e as { label?: string }).label === "skipped"; }
      mode = "ok";
      const n = sent.length;
      await countUsage(["search"], sk);
      check("isolation: the shared skip window still works for real requests", getFailed && skipped);
      check("isolation: a counter write is not blocked by the shared skip window", sent.length === n + 1 && sent[n] === "pipeline");
      let readOk = true;
      try { await readUsage(1, sk); } catch { readOk = false; }
      check("isolation: the stats read is not blocked by the shared skip window", readOk);
    } finally {
      console.warn = ow;
    }
  }

  // Redis: one pipeline, INCRBY for n > 1, plain INCR for 1.
  const calls: string[][][] = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as string[][];
    calls.push(body);
    return new Response(JSON.stringify(body.map(() => ({ result: 1 }))), { status: 200 });
  }) as unknown as typeof fetch;
  const rkv = new RedisKV({ url: "https://redis.invalid", token: "t", prefix: "nh:test:", fetch: fakeFetch });
  const rt = new UsageTally(rkv);
  for (let i = 0; i < 5; i++) rt.add("tavily.lane");
  rt.add("web.fresh");
  await rt.flush();
  const cmds = calls[0]?.map((c) => c.join(" ")) ?? [];
  check("redis tally: one request, 6 commands for 2 events", calls.length === 1 && cmds.length === 6);
  check("redis tally: INCRBY for 5, INCR for 1", cmds[1] === `INCRBY nh:test:use:${day}:tavily.lane 5` && cmds[2] === "INCRBY nh:test:use:total:tavily.lane 5" && cmds[4] === `INCR nh:test:use:${day}:web.fresh`);

  // countLater: the first event writes at once; later ones within LATER_FLUSH_MS wait in memory; a write to the shared
  // store carries them along.
  const lk = new MemoryKV();
  let lw = 0;
  const lcount: KV = new Proxy(lk, { get: (t, p) => (p === "bumpCounters" ? (i: { key: string; by?: number }[]) => { lw++; return t.bumpCounters!(i); } : (t as unknown as Record<string | symbol, unknown>)[p as string]) });
  await flushLater(new MemoryKV()); // start from an empty buffer; the window starts now
  for (let i = 0; i < 100; i++) countLater("ratelimit.free", lcount);
  countLater("lookup.not_found", lcount);
  await tick();
  check("countLater: 101 events within the window, no write yet", lw === 0);
  countLater("lookup.chooser", lcount, new Date(Date.now() + 5 * 60_000 + 1));
  await tick();
  check("countLater: after the window, one write with everything", lw === 1 && (await total(lk, "ratelimit.free")) === 100 && (await total(lk, "lookup.not_found")) === 1 && (await total(lk, "lookup.chooser")) === 1);
  countLater("ratelimit.run", lcount);
  const before = await total(memoryStore, "ratelimit.run");
  await countUsage(["pack.copy"]); // a write to the shared store carries the buffer
  check("countLater: carried by the next shared-store write", (await total(memoryStore, "ratelimit.run")) === before + 1 && lw === 1);

  // Rate-limit refusals are counted (free and run limits separately), the allowed ones not.
  process.env.RATE_LIMIT_FREE_PER_MINUTE = "1";
  process.env.RATE_LIMIT_RUNS_PER_HOUR = "1";
  const rl = new MemoryKV();
  const free0 = await total(memoryStore, "ratelimit.free");
  const run0 = await total(memoryStore, "ratelimit.run");
  const a = await limitFree("192.0.2.1", rl);
  const b = await limitFree("192.0.2.1", rl);
  const c = await limitFree("192.0.2.1", rl);
  const d = await limitRun("192.0.2.1", rl);
  const e = await limitRun("192.0.2.1", rl);
  await flushLater();
  check("limits refuse as before", a.ok && !b.ok && !c.ok && d.ok && !e.ok);
  check("rate-limit refusals counted (2 free, 1 run)", (await total(memoryStore, "ratelimit.free")) === free0 + 2 && (await total(memoryStore, "ratelimit.run")) === run0 + 1);
  delete process.env.RATE_LIMIT_FREE_PER_MINUTE;
  delete process.env.RATE_LIMIT_RUNS_PER_HOUR;

  // guard: a call made is counted once; an error by provider and label; a pause started once, not on every failure.
  const gk = new MemoryKV();
  const gt = new UsageTally(gk);
  const rt2 = newRunTally(gt);
  const ok = guard("claude", async () => 1, gk, ["claude"], rt2);
  const bad = guard("claude", async () => { throw Object.assign(new Error("payment required"), { status: 402 }); }, gk, ["claude"], rt2);
  await ok();
  await bad().catch(() => undefined);
  await bad().catch(() => undefined); // paused now: not called, not counted
  const t3 = guard("tavily", async () => { throw Object.assign(new Error("x"), { status: 432 }); }, gk, [], rt2);
  await t3().catch(() => undefined);
  await t3().catch(() => undefined);
  const pg = gt.pending();
  check("guard: calls counted as made (2 claude, 2 tavily)", pg["claude.call"] === 2 && pg["tavily.lane"] === 2);
  check("guard: matches the short-lived counters", Number(await gk.get(`stat:${day}:claude.call`)) === 2 && Number(await gk.get(`stat:${day}:tavily.lane`)) === 2);
  check("guard: errors by provider and label", pg["err.claude.402"] === 1 && pg["err.tavily.432"] === 2);
  check("guard: one pause started per provider", pg["pause.claude"] === 1 && pg["pause.tavily"] === 1);

  // readUsage: grouped shape, errors non-zero only, chunked MGET for long ranges.
  const sk = new MemoryKV();
  await addUsage({ search: 2, "err.tavily.timeout": 3, "cap.web.full": 1, "web.cache": 4, "lookup.chooser": 1, "pause.claude": 1 }, sk);
  const st = await readUsage(30, sk);
  const t0 = st.days[0];
  check("stats: visit fields flat", t0.search === 2 && t0.run === 0 && t0["pack.copy"] === 0);
  check("stats: groups", t0.providers["pause.claude"] === 1 && t0.providers["tavily.lane"] === 0 && t0.limits["cap.web.full"] === 1 && t0.outcomes["web.cache"] === 4 && t0.friction["lookup.chooser"] === 1);
  check("stats: errors non-zero only", JSON.stringify(t0.providers.errors) === JSON.stringify({ "tavily.timeout": 3 }));
  check("stats: totals same shape", st.totals.search === 2 && st.totals.providers.errors["tavily.timeout"] === 3 && st.totals.outcomes["web.cache"] === 4);
  const groupKeys = VISIT_EVENTS.length + 4; // the visit fields and four groups
  check("stats: every event in each row", Object.keys(t0).length === groupKeys + 1 && Object.keys(t0.providers).length === PROVIDER_EVENTS.length + 1 && Object.keys(t0.limits).length === LIMIT_EVENTS.length && Object.keys(t0.outcomes).length === OUTCOME_EVENTS.length && Object.keys(t0.friction).length === FRICTION_EVENTS.length);
  let mg = 0;
  let maxKeys = 0;
  const mgc: KV = new Proxy(sk, { get: (t, p) => (p === "mget" ? (k: string[]) => { mg++; maxKeys = Math.max(maxKeys, k.length); return t.mget(k); } : (t as unknown as Record<string | symbol, unknown>)[p as string]) });
  await readUsage(30, mgc);
  check("stats: 30 days is one MGET", mg === 1);
  mg = 0;
  const r400 = await readUsage(400, mgc);
  const keys400 = USAGE_EVENTS.length * 401;
  check(`stats: 400 days is ${Math.ceil(keys400 / MGET_CHUNK)} MGETs of at most ${MGET_CHUNK} keys (${keys400} keys)`, mg === Math.ceil(keys400 / MGET_CHUNK) && maxKeys <= MGET_CHUNK && r400.days.length === 400 && r400.days[0].outcomes["web.cache"] === 4);

  await runs();
}

// Stubbed runs (no network): what a run counts, written in one round trip.
async function runs() {
  const kv = new MemoryKV();
  for (const id of REPORT_DATASETS) await kv.set(`fresh:${id}`, { at: null }, 3600_000); // no freshness fetch
  const building = (geo: Geo) => ({ geo, heatComplaints30d: 0, heatComplaintsSeason: 0, openHeatViolations: 0, litigations: 0, repeatSeasons: 0, freezeScore: 0, freezeInputs: {}, recentComplaints: [], rows: [] }) as BuildingRecord;
  let claudeFails = false;
  const deps = (): Partial<Deps> => ({
    kv,
    data: {
      geocode: async () => { throw new Error("not used"); },
      getBuilding: async (geo: Geo) => building(geo),
      getWarmPlaces: async () => [],
      getWeather: async () => ({ outdoorF: 30, observedAt: new Date().toISOString(), source: "stub" }),
    } as unknown as Deps["data"],
    lanes: {
      dossier: async () => ({ lane: "dossier", data: null, sources: [] }),
      news: async () => ({ lane: "news", docs: [] }),
      tenants: async () => ({ lane: "tenants", docs: [] }),
      warm: async () => ({ lane: "warm", docs: [] }),
      entity: async () => ({ lane: "entity", docs: [] }),
    },
    synthesize: (async (a: { mode: string }) => {
      if (claudeFails) throw Object.assign(new Error("payment required"), { status: 402 });
      return a.mode === "rows" ? { rows: [] } : { pack: { language: "English", text311: "t", demandLetter: "d", escalation: [] } };
    }) as unknown as Deps["synthesize"],
    resolveOwner: (async () => null) as unknown as Deps["resolveOwner"],
  });
  // What the route adds when the pack reaches the person.
  const run = async (bbl: string) => {
    const t = new UsageTally(kv);
    let template: boolean | undefined;
    const geo: Geo = { label: "1 Test St, Bronx", lat: 40.85, lng: -73.87, bbl, borough: "Bronx" };
    await runAgent({ address: geo.label }, (e: AgentEvent) => { if (e.type === "action_pack") { template = !!e.pack.template; t.add("run"); t.add(e.pack.template ? "pack.template" : "pack.claude"); } }, { geo, deps: deps(), usage: t });
    return { p: t.pending(), template, flush: () => t.flush() };
  };
  const quiet = console.log;
  const qe = console.error;
  const qw = console.warn;
  const qi = console.info;
  console.log = console.error = console.warn = console.info = () => {};
  let r1, r2, r3, r4, r5, r6;
  try {
    r1 = await run("2000000001"); // new building: fresh searches, Claude pack and fact-check
    r2 = await run("2000000001"); // same building again: the 24-hour cache
    process.env.DAILY_PACK_RUN_CAP = "0";
    r3 = await run("2000000002"); // AI capped: template pack, no web
    delete process.env.DAILY_PACK_RUN_CAP;
    process.env.DAILY_WEB_RUN_CAP = "0";
    r6 = await run("2000000005"); // web capped: Claude pack, no searches
    delete process.env.DAILY_WEB_RUN_CAP;
    claudeFails = true;
    r4 = await run("2000000003"); // Claude refuses (402): slot given back, pause started, template
    r5 = await run("2000000004"); // AI paused: the run starts paused
  } finally {
    console.log = quiet; console.error = qe; console.warn = qw; console.info = qi;
  }
  const p1 = r1.p, p2 = r2.p, p3 = r3.p, p4 = r4.p, p5 = r5.p;
  check("run 1 (fresh): 4 lanes, 2 Claude calls (pack, fact-check), both slots, web.fresh, pack.claude", p1["tavily.lane"] === 4 && p1["claude.call"] === 2 && p1["cap.web.taken"] === 1 && p1["cap.pack.taken"] === 1 && p1["web.fresh"] === 1 && p1["pack.claude"] === 1 && p1.run === 1 && !p1["web.cache"]);
  check("run 2 (cached): no lanes, 1 Claude call, web.cache, no web slot", !p2["tavily.lane"] && p2["claude.call"] === 1 && p2["web.cache"] === 1 && !p2["cap.web.taken"] && p2["cap.pack.taken"] === 1);
  check("run 3 (AI cap 0): cap.pack.full, template, web.none, no calls", p3["cap.pack.full"] === 1 && p3["pack.template"] === 1 && r3.template === true && p3["web.none"] === 1 && !p3["claude.call"] && !p3["tavily.lane"]);
  const p6 = r6.p;
  check("run 6 (web cap 0): cap.web.full, web.none, pack.claude, no lanes", p6["cap.web.full"] === 1 && !p6["cap.web.taken"] && p6["web.none"] === 1 && p6["pack.claude"] === 1 && !p6["tavily.lane"]);
  check("run 4 (Claude 402): error, pause, failed pack, slot given back, template", p4["err.claude.402"] === 1 && p4["pause.claude"] === 1 && p4["pack.claude_failed"] === 1 && p4["cap.pack.returned"] === 1 && p4["pack.template"] === 1);
  check("run 5 (AI paused): run.paused.provider, no pack slot, template, web.none", p5["run.paused.provider"] === 1 && !p5["cap.pack.taken"] && !p5["cap.pack.full"] && p5["pack.template"] === 1 && p5["web.none"] === 1);
  check("exactly one web.* outcome per run", [p1, p2, p3, p4, p5, p6].every((p) => Object.keys(p).filter((k) => k.startsWith("web.")).length === 1));
  check("no address, tax lot or name in any counted event", [p1, p2, p3, p4, p5, p6].every((p) => Object.keys(p).every((k) => USAGE_EVENTS.includes(k as UsageEvent))));
  const k0 = (await kv.mget<number>([`use:total:tavily.lane`]))[0];
  await r1.flush();
  check("run counts written at flush, not before", k0 === undefined && (await total(kv, "tavily.lane")) === 4 && (await total(kv, "web.fresh")) === 1);
}
