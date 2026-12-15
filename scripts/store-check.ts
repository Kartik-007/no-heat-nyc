// Self-test of the configured store (lib/server/store.ts): Upstash Redis when its REST URL and token are set, else
// the in-memory store. Run after creating the database:
//
//   npx tsx --env-file=.env scripts/store-check.ts
//
// Uses its own key prefix (nh:store-check:<random>:), separate from every environment's keys; every key it writes has a
// TTL of a few seconds and is removed at the end. Prints pass or fail per check and which kind of store it used, never
// the URL or the token. Exit code 1 if any check fails. About 320 Redis commands per run.
import { randomUUID } from "node:crypto";
import { MemoryKV, type KV } from "../lib/server/store";
import { RedisKV, redisEnv, redisEnvProblem } from "../lib/server/redis-store";

const env = redisEnv();
const prefix = `nh:store-check:${randomUUID().slice(0, 8)}:`;
// No skip window: one failed check must not turn the following checks into "skipped".
const kv: KV = env ? new RedisKV({ ...env, prefix, skipMs: 0 }) : new MemoryKV();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const written = new Set<string>();
const k = (name: string) => (written.add(name), name);
let failed = 0;

async function check(name: string, fn: () => Promise<boolean | string>) {
  try {
    const r = await fn();
    if (r === true) console.log(`pass  ${name}`);
    else {
      failed++;
      console.log(`FAIL  ${name}${typeof r === "string" ? `: ${r}` : ""}`);
    }
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${(e as Error).name}${(e as { label?: string }).label ? ` (${(e as { label?: string }).label})` : ""}`);
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  const problem = redisEnvProblem();
  if (problem) {
    console.log(`FAIL  configuration: ${problem}. The app treats the store as unavailable (paid research paused) until this is fixed.`);
    process.exit(1);
  }
  console.log(`store: ${env ? "Upstash Redis (REST)" : "in-memory (no UPSTASH_REDIS_REST_URL/TOKEN or KV_REST_API_URL/TOKEN set)"}`);
  console.log(`test prefix: ${prefix}`);

  await check("get of a missing key is undefined", async () => (await kv.get(k("missing"))) === undefined);
  await check("set/get round-trips an object (with null), array, string, number", async () => {
    const v = { a: 1, b: null, c: ["x", 2, null], d: { e: "Ñandú 3°F" } };
    await kv.set(k("obj"), v, 5000);
    await kv.set(k("num"), 42, 5000);
    await kv.set(k("str"), "hello", 5000);
    await kv.set(k("arr"), [1, 2, 3], 5000);
    const got = [await kv.get(k("obj")), await kv.get(k("num")), await kv.get(k("str")), await kv.get(k("arr"))];
    return same(got, [v, 42, "hello", [1, 2, 3]]) || `got ${JSON.stringify(got)}`;
  });
  await check("mget reads several keys, missing ones undefined", async () => {
    const r = await kv.mget([k("num"), k("missing"), k("str")]);
    return same(r, [42, undefined, "hello"]) || `got ${JSON.stringify(r)}`;
  });
  await check("a key expires after its TTL", async () => {
    await kv.set(k("short"), 1, 400);
    const before = await kv.get(k("short"));
    await sleep(900);
    return (before === 1 && (await kv.get(k("short"))) === undefined) || "still there";
  });
  await check("incr creates at 1 with the TTL; later increments don't extend it", async () => {
    const a = await kv.incr(k("ctr"), 1500);
    await sleep(300);
    const b = await kv.incr(k("ctr"), 1500);
    const ttlOk = a.expiresAt - Date.now() < 1500 && Math.abs(a.expiresAt - b.expiresAt) < 250;
    return (a.value === 1 && b.value === 2 && ttlOk) || `values ${a.value},${b.value} expiry drift ${b.expiresAt - a.expiresAt} ms`;
  });
  await check("incr counter expires and starts again at 1", async () => {
    await sleep(1500);
    const c = await kv.incr(k("ctr"), 5000);
    return c.value === 1 || `got ${c.value}`;
  });
  await check("decr undoes one increment and never goes below 0", async () => {
    await kv.incr(k("d"), 5000);
    await kv.incr(k("d"), 5000);
    await kv.decr(k("d"));
    const one = await kv.get(k("d"));
    await kv.decr(k("d"));
    await kv.decr(k("d"));
    return (one === 1 && (await kv.get(k("d"))) === 0) || `got ${one} then ${await kv.get(k("d"))}`;
  });
  await check("decr of a missing key leaves it missing", async () => {
    await kv.decr(k("dmissing"));
    return (await kv.get(k("dmissing"))) === undefined;
  });
  await check("lock: set only if absent; released only by its owner", async () => {
    const a = await kv.setIfAbsent(k("lock"), "owner-a", 5000);
    const b = await kv.setIfAbsent(k("lock"), "owner-b", 5000);
    const wrong = await kv.deleteIfEquals(k("lock"), "owner-b");
    const right = await kv.deleteIfEquals(k("lock"), "owner-a");
    const gone = (await kv.get(k("lock"))) === undefined;
    return (a && !b && !wrong && right && gone) || `take ${a}, second take ${b}, wrong owner release ${wrong}, owner release ${right}, gone ${gone}`;
  });
  await check("lock expires by itself", async () => {
    await kv.setIfAbsent(k("lock2"), "x", 400);
    await sleep(900);
    return (await kv.setIfAbsent(k("lock2"), "y", 5000)) || "still held";
  });
  await check("50 concurrent increments give exactly 1..50", async () => {
    const rs = await Promise.all(Array.from({ length: 50 }, () => kv.incr(k("many"), 10000)));
    const vals = rs.map((r) => r.value).sort((x, y) => x - y);
    const final = await kv.get<number>(k("many"));
    return (vals.every((v, i) => v === i + 1) && final === 50) || `final ${final}, distinct ${new Set(vals).size}`;
  });
  await check("a daily cap of 10 holds under 30 concurrent takers", async () => {
    const take = async () => { const r = await kv.incr(k("cap"), 10000); if (r.value <= 10) return true; await kv.decr(k("cap")); return false; };
    const got = (await Promise.all(Array.from({ length: 30 }, take))).filter(Boolean).length;
    const final = await kv.get<number>(k("cap"));
    return (got === 10 && final === 10) || `taken ${got}, counter ${final}`;
  });

  // Clean up: every key had a short TTL anyway (at most 10 seconds); remove them now and say honestly whether it worked.
  const results = await Promise.all([...written].map((name) => kv.set(name, null, 1).then(() => true, () => false)));
  const notRemoved = results.filter((r) => !r).length;
  await sleep(50);
  let left: number | undefined;
  try {
    left = (await kv.mget([...written])).filter((v) => v !== undefined && v !== null).length;
  } catch {
    left = undefined;
  }
  if (notRemoved || left === undefined || left > 0) {
    console.log(`cleanup: not confirmed (${notRemoved} of ${written.size} removals failed${left === undefined ? ", could not re-read" : `, ${left} still present`}); the test keys expire by themselves within 10 seconds`);
  } else {
    console.log(`cleanup: done (${written.size} test keys removed and confirmed gone)`);
  }
  console.log(failed ? `${failed} check(s) failed` : "all checks passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.log(`FAIL  store check stopped: ${(e as Error).name}`);
  process.exit(1);
});
