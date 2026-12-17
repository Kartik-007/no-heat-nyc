// Durable store on Upstash Redis, spoken to over its REST API with plain fetch (no client library).
// Switched on by lib/server/store.ts only when a REST URL and token are both set; otherwise the in-memory store is used.
//
// Upstash REST (https://upstash.com/docs/redis/features/restapi):
// - POST <url> with a JSON array ["SET","k","v","PX","1000"] runs one command; the answer is {"result": ...} (200) or
//   {"error": "..."} (400 bad command, 401 bad token).
// - POST <url>/pipeline and <url>/multi-exec take an array of such arrays and answer an array of {"result"} /
//   {"error"} items, one per command. /multi-exec runs them as one MULTI/EXEC transaction (atomic); a request it
//   rejects as a whole (syntax, unsupported command, size) answers a single {"error"} object instead.
// - Auth: "Authorization: Bearer <token>".
//
// Every request: a short timeout (STORE_TIMEOUT_MS) and cache: "no-store" (Next.js must never cache these).
// After a request that timed out, the store answers "unavailable" at once for SKIP_AFTER_TIMEOUT_MS without sending
// anything, so one slow Redis can't add a 2 second wait to every store call of the same request. A fast failure (an
// error status, a refused connection) sets no such window: trying again costs nothing. One log line when a run of
// failures starts and one when Redis answers again: counts and status only, never the URL, the token, keys or values.
//
// Repair writes (giving a daily slot back, releasing a lock, saving paid results) go through `repair()`: they ignore
// the skip window and retry a few times with short backoff (REPAIR_BACKOFF_MS). Idempotent commands (SET, GET, the
// compare-and-delete) are retried after any failure. Commands that change a count or take a lock (incr, decr,
// setIfAbsent) are retried only when the request certainly never reached Redis (nothing sent, connection refused, bad
// configuration). Any answer from the server, even an error status such as 500, 503 or 429, may come after the
// command ran, so it is never retried: a give-back is never applied twice. The cost: a give-back answered with an error
// is not retried, and that slot can stay used for the rest of the day.
//
// BudgetKV wraps the store for one run: once the run has spent RUN_STORE_BUDGET_MS waiting on Redis (a Redis that
// answers every call just under the timeout), the rest of the run treats the store as unavailable (label "budget").
//
// Command counts (what Upstash bills): get, set, mget, setIfAbsent, decr, deleteIfEquals: 1 command each. incr: 3
// commands (SET NX PX, INCR, PTTL) in one /multi-exec request (plus one PEXPIRE if a counter was found without expiry).
// mgetBump: MGET + SET NX PX + INCR in one /multi-exec request (3 commands). bumpCounters (usage counts): one /pipeline
// request for all its counters, 2 commands per counter with a TTL (SET NX PX, INCR or INCRBY) and 1 per counter without.
import type { KV } from "./store";

export const STORE_TIMEOUT_MS = 2000;
// One request makes its store calls back to back, within milliseconds of each other: 1 second covers the calls that
// follow a timeout in the same request, and a Redis that answers again is used again after at most 1 second.
export const SKIP_AFTER_TIMEOUT_MS = 1000;
export const REPAIR_BACKOFF_MS = [250, 500, 1000, 2000]; // 5 tries over about 4 seconds plus the requests themselves
// A whole run normally waits well under 1 second on Redis in total (about 40 requests in the same region); 6 seconds
// means Redis is answering, but too slowly to be worth waiting for.
export const RUN_STORE_BUDGET_MS = 6000;

/** Thrown for any store failure (timeout, network, non-200, malformed answer, a command error, bad configuration). */
export class StoreUnavailableError extends Error {
  constructor(public label: string) {
    super(`store unavailable (${label})`);
    this.name = "StoreUnavailableError";
  }
}

/** The request certainly never reached Redis: nothing was sent, or the connection was never made. Any answer from the
 * server (even 500, 503 or 429) is not proof the command did not run. */
export const notApplied = (label: string) => label === "skipped" || label === "budget" || label === "refused" || label === "config";

export type RedisEnv = { url: string; token: string };

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** A usable REST URL: https (plain http only for this machine, for local testing), no credentials, query or fragment.
 * Returned without trailing slashes; undefined if unusable. */
export function cleanRestUrl(raw: string): string | undefined {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(u.hostname))) return undefined;
  if (u.username || u.password || u.search || u.hash || !u.hostname) return undefined;
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

type EnvResult = { env?: RedisEnv; problem?: string };

function readEnv(env: NodeJS.ProcessEnv): EnvResult {
  const pair = (un: string, tn: string): EnvResult | undefined => {
    const url = env[un]?.trim();
    const token = env[tn]?.trim();
    if (!url && !token) return undefined;
    if (!url || !token) return { problem: `${url ? tn : un} is empty while ${url ? un : tn} is set` };
    const clean = cleanRestUrl(url);
    return clean ? { env: { url: clean, token } } : { problem: `${un} is not a valid https URL` };
  };
  // A complete, valid pair wins (Upstash's names first); a half or invalid pair is a problem only if no pair works.
  const a = pair("UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN");
  const b = pair("KV_REST_API_URL", "KV_REST_API_TOKEN");
  return (a?.env ? a : b?.env ? b : a ?? b) ?? {};
}

/**
 * The REST URL and token, from Upstash's own names (UPSTASH_REDIS_REST_URL / _TOKEN) or the names the Vercel
 * Marketplace integration sets (KV_REST_API_URL / KV_REST_API_TOKEN). A pair is used only when both halves are set
 * and the URL is valid. Server-side only: never sent to the browser, never logged.
 */
export function redisEnv(env: NodeJS.ProcessEnv = process.env): RedisEnv | undefined {
  return readEnv(env).env;
}

/** A configuration problem (half a pair set, or an unusable URL), named by variable only, never by value. */
export function redisEnvProblem(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return readEnv(env).problem;
}

/** Key prefix per environment (production, preview, development), so preview deployments don't share counters. */
export function envPrefix(env: NodeJS.ProcessEnv = process.env): string {
  const name = (env.VERCEL_ENV || env.NODE_ENV || "development").toLowerCase().replace(/[^a-z0-9-]/g, "") || "development";
  return `nh:${name}:`;
}

// Lua is used only where a transaction can't express the rule (a conditional write):
// decrement only a live counter above 0 (DECR on a missing key would create it at -1 with no expiry), and
// delete a lock only if it still holds the owner's token.
export const DECR_IF_POSITIVE = "local v=redis.call('GET',KEYS[1]) if v and tonumber(v) and tonumber(v)>0 then return redis.call('DECR',KEYS[1]) end return 0";
export const DEL_IF_EQUALS = "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0";

type Item = { result?: unknown; error?: unknown };

/** Failure bookkeeping shared by a store and its repair view: one log line per run of failures. */
type Health = { skipUntil: number; burst: number; labels: Map<string, number> };

export type RedisKVOptions = RedisEnv & { prefix: string; timeoutMs?: number; skipMs?: number; fetch?: typeof fetch };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const REFUSED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

export class RedisKV implements KV {
  readonly kind = "redis";
  private h: Health;
  private usage?: RedisKV;

  /** `isolated`: the usage-counter view (see usageView): its own Health, never starts a skip window, logs nothing. */
  constructor(private o: RedisKVOptions, private repairing = false, shared?: Health, private isolated = false) {
    this.o = { ...o, url: o.url.replace(/\/+$/, "") };
    this.h = shared ?? { skipUntil: 0, burst: 0, labels: new Map() };
  }

  /**
   * The same database, prefix and credentials for best-effort usage counters and the stats read (lib/server/usage.ts),
   * with its own failure bookkeeping: a slow or failed counter write never opens the shared skip window (so real
   * requests don't see the store as down because of it), and the skip window never blocks a counter write. No log
   * lines (usage.ts logs once per process). No retries, as before.
   */
  usageView(): KV {
    if (this.isolated) return this;
    return (this.usage ??= new RedisKV(this.o, false, undefined, true));
  }

  /** Which database and prefix this is (for in-process caches keyed per store; never logged). */
  get scope(): string {
    return `${this.o.url}|${this.o.prefix}`;
  }

  /** The same store for repair writes: no skip window, a few retries with backoff (see the file comment). */
  repair(): KV {
    return this.repairing ? this : new RedisKV(this.o, true, this.h);
  }

  private k(key: string) {
    return this.o.prefix + key;
  }

  private fail(label: string): never {
    if (this.isolated) throw new StoreUnavailableError(label);
    const first = this.h.burst === 0;
    this.h.burst++;
    this.h.labels.set(label, (this.h.labels.get(label) ?? 0) + 1);
    if (label === "timeout") this.h.skipUntil = Date.now() + (this.o.skipMs ?? SKIP_AFTER_TIMEOUT_MS);
    if (first) console.warn(`[store] redis unavailable (${label}); paid research is paused and free routes count in memory until it answers`);
    throw new StoreUnavailableError(label);
  }

  private ok() {
    if (!this.h.burst) return;
    const labels = [...this.h.labels].map(([l, n]) => `${l}=${n}`).join(" ");
    console.warn(`[store] redis answering again after ${this.h.burst} failed or skipped requests (${labels})`);
    this.h.burst = 0;
    this.h.labels.clear();
  }

  /** One HTTP request, its answer checked by `check`. */
  private async attempt<R>(path: "" | "/pipeline" | "/multi-exec", body: unknown, check: (j: unknown) => R): Promise<R> {
    if (!this.repairing && !this.isolated && Date.now() < this.h.skipUntil) this.fail("skipped");
    let res: Response;
    try {
      res = await (this.o.fetch ?? fetch)(this.o.url + path, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.o.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(this.o.timeoutMs ?? STORE_TIMEOUT_MS),
      });
    } catch (e) {
      const n = (e as { name?: string })?.name;
      const code = (e as { cause?: { code?: string } })?.cause?.code;
      this.fail(n === "TimeoutError" || n === "AbortError" ? "timeout" : code && REFUSED.has(code) ? "refused" : "network");
    }
    let text: string;
    try {
      text = await res.text();
    } catch (e) {
      const n = (e as { name?: string })?.name;
      this.fail(n === "TimeoutError" || n === "AbortError" ? "timeout" : "network"); // the body did not arrive whole
    }
    if (res.status !== 200) this.fail(String(res.status));
    let j: unknown;
    try {
      j = JSON.parse(text);
    } catch {
      this.fail("malformed");
    }
    const r = check(j);
    this.ok();
    return r;
  }

  /** `attempt`, retried with backoff in repair mode: always if `idempotent`, else only when the command never ran. */
  private async send<R>(path: "" | "/pipeline" | "/multi-exec", body: unknown, idempotent: boolean, check: (j: unknown) => R): Promise<R> {
    const delays = this.repairing ? REPAIR_BACKOFF_MS : [];
    for (let i = 0; ; i++) {
      try {
        return await this.attempt(path, body, check);
      } catch (e) {
        const label = e instanceof StoreUnavailableError ? e.label : "network";
        if (i >= delays.length || !(idempotent || notApplied(label))) throw e;
        await sleep(delays[i]);
      }
    }
  }

  private one(cmd: (string | number)[], idempotent: boolean): Promise<unknown> {
    return this.send("", cmd.map(String), idempotent, (j) => {
      const x = j as Item | null;
      if (!x || typeof x !== "object" || Array.isArray(x) || x.error !== undefined || !("result" in x)) this.fail(x && typeof x === "object" && "error" in x ? "error" : "malformed");
      return x.result;
    });
  }

  private many(path: "/pipeline" | "/multi-exec", cmds: (string | number)[][], idempotent: boolean): Promise<unknown[]> {
    return this.send(path, cmds.map((c) => c.map(String)), idempotent, (j) => {
      const x = j as Item[] | Item | null;
      if (!Array.isArray(x)) this.fail(x && typeof x === "object" && "error" in x ? "error" : "malformed");
      if (x.length !== cmds.length || x.some((y) => !y || typeof y !== "object" || y.error !== undefined || !("result" in y))) this.fail("error");
      return x.map((y) => y.result);
    });
  }

  private parse<T>(raw: unknown): T | undefined {
    if (raw === null || raw === undefined) return undefined;
    if (typeof raw !== "string") return raw as T; // integers come back as numbers
    try {
      return JSON.parse(raw) as T;
    } catch {
      return this.fail("malformed");
    }
  }

  async get<T>(key: string): Promise<T | undefined> {
    return this.parse<T>(await this.one(["GET", this.k(key)], true));
  }

  async mget<T>(keys: string[]): Promise<(T | undefined)[]> {
    if (!keys.length) return [];
    const r = await this.one(["MGET", ...keys.map((k) => this.k(k))], true);
    if (!Array.isArray(r) || r.length !== keys.length) this.fail("malformed");
    return r.map((x) => this.parse<T>(x));
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    await this.one(["SET", this.k(key), JSON.stringify(value) ?? "null", "PX", px(ttlMs)], true);
  }

  async incr(key: string, ttlMs: number): Promise<{ value: number; expiresAt: number }> {
    const k = this.k(key);
    const t0 = Date.now();
    // One transaction: create at 0 with the TTL if absent, add one (INCR keeps the TTL), read the TTL left.
    const [, n, pttl] = await this.many("/multi-exec", [["SET", k, "0", "NX", "PX", px(ttlMs)], ["INCR", k], ["PTTL", k]], false);
    if (typeof n !== "number" || typeof pttl !== "number") this.fail("malformed");
    if (pttl === -1) {
      // A counter without expiry (should never exist; a key written by hand) would never reset: give it the TTL. Only
      // the expiry is set, never the value, so concurrent increments are kept. Best effort: the count is right anyway.
      await this.one(["PEXPIRE", k, px(ttlMs)], true).catch(() => undefined);
      return { value: n, expiresAt: t0 + ttlMs };
    }
    return { value: n, expiresAt: t0 + (pttl > 0 ? pttl : ttlMs) };
  }

  async mgetBump<T>(keys: string[], counterKey: string, ttlMs: number): Promise<(T | undefined)[]> {
    const c = this.k(counterKey);
    const cmds: (string | number)[][] = [["SET", c, "0", "NX", "PX", px(ttlMs)], ["INCR", c]];
    if (keys.length) cmds.unshift(["MGET", ...keys.map((k) => this.k(k))]);
    const r = await this.many("/multi-exec", cmds, false);
    if (!keys.length) return [];
    if (!Array.isArray(r[0]) || r[0].length !== keys.length) this.fail("malformed");
    return (r[0] as unknown[]).map((x) => this.parse<T>(x));
  }

  async bumpCounters(items: { key: string; ttlMs?: number; by?: number }[]): Promise<void> {
    if (!items.length) return;
    // Not a transaction and never retried: a lost or doubled usage count matters less than an extra request.
    const cmds = items.flatMap(({ key, ttlMs, by }) => {
      const k = this.k(key);
      const n = Math.max(1, Math.floor(by ?? 1));
      const add = n === 1 ? ["INCR", k] : ["INCRBY", k, String(n)];
      return ttlMs === undefined ? [add] : [["SET", k, "0", "NX", "PX", px(ttlMs)], add];
    });
    await this.many("/pipeline", cmds, false);
  }

  async decr(key: string): Promise<void> {
    await this.one(["EVAL", DECR_IF_POSITIVE, 1, this.k(key)], false);
  }

  async setIfAbsent<T>(key: string, value: T, ttlMs: number): Promise<boolean> {
    return (await this.one(["SET", this.k(key), JSON.stringify(value) ?? "null", "NX", "PX", px(ttlMs)], false)) === "OK";
  }

  async deleteIfEquals<T>(key: string, value: T): Promise<boolean> {
    return Number(await this.one(["EVAL", DEL_IF_EQUALS, 1, this.k(key), JSON.stringify(value) ?? "null"], true)) === 1;
  }
}

/**
 * One run's view of the store: counts the time spent waiting on each call, and once the total passes `budgetMs`,
 * every later call fails at once with label "budget" (the run's existing "store unavailable" handling then applies:
 * no new paid work, the calm notice). Repairs (`repair()`) are not limited: they go straight to the store.
 */
export class BudgetKV implements KV {
  private spent = 0;
  private logged = false;
  constructor(private inner: KV, private budgetMs = RUN_STORE_BUDGET_MS) {}
  get kind() { return (this.inner as { kind?: string }).kind; }
  get scope() { return (this.inner as { scope?: string }).scope; }
  /** Time spent waiting on the store so far in this run (ms). */
  get spentMs() { return this.spent; }
  repair(): KV { return typeof this.inner.repair === "function" ? this.inner.repair() : this.inner; }
  private async run<R>(f: () => Promise<R>): Promise<R> {
    if (this.spent >= this.budgetMs) {
      if (!this.logged) {
        this.logged = true;
        console.warn(`[store] redis too slow: this run spent ${Math.round(this.spent)} ms waiting on it; the rest of the run treats it as unavailable`);
      }
      throw new StoreUnavailableError("budget");
    }
    const t = Date.now();
    try {
      return await f();
    } finally {
      this.spent += Date.now() - t;
    }
  }
  get<T>(key: string) { return this.run(() => this.inner.get<T>(key)); }
  mget<T>(keys: string[]) { return this.run(() => this.inner.mget<T>(keys)); }
  set<T>(key: string, value: T, ttlMs: number) { return this.run(() => this.inner.set(key, value, ttlMs)); }
  incr(key: string, ttlMs: number) { return this.run(() => this.inner.incr(key, ttlMs)); }
  mgetBump<T>(keys: string[], counterKey: string, ttlMs: number) { return this.run(() => this.inner.mgetBump<T>(keys, counterKey, ttlMs)); }
  decr(key: string) { return this.run(() => this.inner.decr(key)); }
  setIfAbsent<T>(key: string, value: T, ttlMs: number) { return this.run(() => this.inner.setIfAbsent(key, value, ttlMs)); }
  deleteIfEquals<T>(key: string, value: T) { return this.run(() => this.inner.deleteIfEquals(key, value)); }
}

/** The store when the Redis settings are present but unusable: every call fails, so paid work stays paused and free
 * routes use memory, instead of silently running on per-instance counters. */
export class MisconfiguredKV implements KV {
  readonly kind = "misconfigured";
  private no(): never {
    throw new StoreUnavailableError("config");
  }
  async get<T>(): Promise<T | undefined> { return this.no(); }
  async mget<T>(): Promise<(T | undefined)[]> { return this.no(); }
  async set(): Promise<void> { return this.no(); }
  async incr(): Promise<{ value: number; expiresAt: number }> { return this.no(); }
  async mgetBump<T>(): Promise<(T | undefined)[]> { return this.no(); }
  async decr(): Promise<void> { return this.no(); }
  async setIfAbsent(): Promise<boolean> { return this.no(); }
  async deleteIfEquals(): Promise<boolean> { return this.no(); }
}

const px = (ms: number) => String(Math.max(1, Math.round(Number.isFinite(ms) ? ms : 1)));
