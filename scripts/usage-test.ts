// Checks lib/server/usage.ts against the in-memory store: counting, the event allowlist, borough mapping, that a
// failing store is swallowed, and the stats read. No network, no paid calls. Run: npx tsx scripts/usage-test.ts
import { MemoryKV, type KV } from "../lib/server/store";
import { nyDayKey } from "../lib/server/limits";
import { RedisKV } from "../lib/server/redis-store";
import { USAGE_EVENTS, addressChecks, boroughEvent, countUsage, readUsage, trackUsage } from "../lib/server/usage";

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
  check("unknown events rejected", r0.totals.search === 3 && Object.keys(r0.totals).length === USAGE_EVENTS.length);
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

  console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
}
main();
