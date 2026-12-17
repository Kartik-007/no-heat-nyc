// Small key-value store used for the per-building web cache, rate limits, daily caps, pause flags and counters.
//
// Two implementations behind one interface:
// - RedisKV (lib/server/redis-store.ts), on Upstash Redis over its REST API, used when a REST URL and token are both
//   set (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN, or the Vercel integration's KV_REST_API_URL +
//   KV_REST_API_TOKEN). Shared by every server instance, so limits and caps hold on serverless hosting.
// - MemoryKV, in this server process, used otherwise (local development). On serverless hosting every instance has
//   its own copy and loses it on a cold start, so limits and caps are per instance there.
//
// Failure policy with Redis (a RedisKV call throws StoreUnavailableError): free routes count their per-minute limit in
// this process's memory instead (`failover`); paid work treats the run as "research paused" (lib/agent/run.ts) and
// never runs without a confirmed slot. Repair writes go through `repairKv` (retried, not skipped). A half-set or invalid
// Redis setting gives MisconfiguredKV (every call unavailable) and a `store-config` warning on /api/health.
// The citywide dots and dataset dates never use this shared store: they stay in this process's memory.
import { BudgetKV, MisconfiguredKV, RedisKV, envPrefix, redisEnv, redisEnvProblem } from "./redis-store";

export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  /** Several keys in one call (one command on Redis). Missing or expired keys are undefined. */
  mget<T>(keys: string[]): Promise<(T | undefined)[]>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  /** Increment a counter; the TTL is set when the key is created and not extended by later increments. */
  incr(key: string, ttlMs: number): Promise<{ value: number; expiresAt: number }>;
  /** Read several keys and add one to a counter (created with the TTL if absent), in one round trip. */
  mgetBump<T>(keys: string[], counterKey: string, ttlMs: number): Promise<(T | undefined)[]>;
  /** Undo one increment (used when a request is refused, so refused requests don't count). Never below 0. */
  decr(key: string): Promise<void>;
  /** Set only if the key is absent (or expired); true if this call set it. Used for locks. */
  setIfAbsent<T>(key: string, value: T, ttlMs: number): Promise<boolean>;
  /** Delete the key only if it still holds `value` (a lock released only by its owner); true if deleted. */
  deleteIfEquals<T>(key: string, value: T): Promise<boolean>;
  /** The same store for repair writes (give-backs, lock release, saving paid results): retried, never skipped. */
  repair?(): KV;
  /**
   * Add `by` (default one) to several counters in one round trip (one pipeline request on Redis), for best-effort usage
   * counts. A counter with `ttlMs` gets that TTL when it is created (not extended later); one without never expires.
   * Optional: callers fall back to `incr` per key where a store lacks it.
   */
  bumpCounters?(items: { key: string; ttlMs?: number; by?: number }[]): Promise<void>;
}

/** `kv`'s repair view if it has one (Redis), else `kv` itself. */
export const repairKv = (kv: KV): KV => (typeof kv.repair === "function" ? kv.repair() : kv);

type Entry = { value: unknown; expiresAt: number };

export class MemoryKV implements KV {
  readonly kind = "memory";
  private m = new Map<string, Entry>();
  private live(key: string): Entry | undefined {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (e.expiresAt <= Date.now()) {
      this.m.delete(key);
      return undefined;
    }
    return e;
  }
  async get<T>(key: string): Promise<T | undefined> {
    return this.live(key)?.value as T | undefined;
  }
  async mget<T>(keys: string[]): Promise<(T | undefined)[]> {
    return keys.map((k) => this.live(k)?.value as T | undefined);
  }
  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    // undefined is kept as null, as JSON (and so Redis) keeps it.
    this.m.set(key, { value: value === undefined ? null : value, expiresAt: Date.now() + ttlMs });
    if (this.m.size > 5000) this.sweep();
  }
  async incr(key: string, ttlMs: number): Promise<{ value: number; expiresAt: number }> {
    const e = this.live(key);
    if (!e) {
      const fresh = { value: 1, expiresAt: Date.now() + ttlMs };
      this.m.set(key, fresh);
      return { value: 1, expiresAt: fresh.expiresAt };
    }
    e.value = (e.value as number) + 1;
    return { value: e.value as number, expiresAt: e.expiresAt };
  }
  async bumpCounters(items: { key: string; ttlMs?: number; by?: number }[]): Promise<void> {
    for (const { key, ttlMs, by } of items) {
      const n = Math.max(1, Math.floor(by ?? 1));
      await this.incr(key, ttlMs ?? Number.POSITIVE_INFINITY);
      const e = this.live(key);
      if (e && n > 1) e.value = (e.value as number) + n - 1;
    }
  }
  async mgetBump<T>(keys: string[], counterKey: string, ttlMs: number): Promise<(T | undefined)[]> {
    const r = await this.mget<T>(keys);
    await this.incr(counterKey, ttlMs);
    return r;
  }
  async decr(key: string): Promise<void> {
    const e = this.live(key);
    if (e && (e.value as number) > 0) e.value = (e.value as number) - 1;
  }
  async setIfAbsent<T>(key: string, value: T, ttlMs: number): Promise<boolean> {
    if (this.live(key)) return false;
    this.m.set(key, { value, expiresAt: Date.now() + ttlMs });
    return true;
  }
  async deleteIfEquals<T>(key: string, value: T): Promise<boolean> {
    const e = this.live(key);
    if (!e || JSON.stringify(e.value) !== JSON.stringify(value)) return false;
    this.m.delete(key);
    return true;
  }
  private sweep() {
    const now = Date.now();
    for (const [k, e] of this.m) if (e.expiresAt <= now) this.m.delete(k);
  }
}

/**
 * Tries `primary`; when it throws (Redis unreachable or erroring), uses `fallback` (this process's memory). For free
 * routes and free caches only: their per-minute limit and cached city data keep working, per instance, while Redis is
 * down. Never used for daily caps or anything that decides paid work.
 */
export class FailoverKV implements KV {
  constructor(private primary: KV, private fallback: KV) {}
  private async try<R>(f: (kv: KV) => Promise<R>): Promise<R> {
    try {
      return await f(this.primary);
    } catch {
      return f(this.fallback);
    }
  }
  get<T>(key: string) { return this.try((kv) => kv.get<T>(key)); }
  mget<T>(keys: string[]) { return this.try((kv) => kv.mget<T>(keys)); }
  set<T>(key: string, value: T, ttlMs: number) { return this.try((kv) => kv.set(key, value, ttlMs)); }
  incr(key: string, ttlMs: number) { return this.try((kv) => kv.incr(key, ttlMs)); }
  mgetBump<T>(keys: string[], counterKey: string, ttlMs: number) { return this.try((kv) => kv.mgetBump<T>(keys, counterKey, ttlMs)); }
  decr(key: string) { return this.try((kv) => kv.decr(key)); }
  setIfAbsent<T>(key: string, value: T, ttlMs: number) { return this.try((kv) => kv.setIfAbsent(key, value, ttlMs)); }
  deleteIfEquals<T>(key: string, value: T) { return this.try((kv) => kv.deleteIfEquals(key, value)); }
}

// One memory store per server process (kept on globalThis so dev hot reloads don't reset it).
const g = globalThis as unknown as { __nhStore?: KV; __nhRedis?: RedisKV };
// (A store left by an older version of this file without the newer methods is replaced.)
export const memoryStore: KV = typeof g.__nhStore?.setIfAbsent === "function" && typeof g.__nhStore?.mget === "function" ? g.__nhStore : (g.__nhStore = new MemoryKV());

const redis = redisEnv();
const problem = redisEnvProblem();
const isProduction = process.env.VERCEL_ENV ? process.env.VERCEL_ENV === "production" : process.env.NODE_ENV === "production";

/** "redis" when the durable store is configured, "misconfigured" when its settings are present but unusable, else "memory". */
export const storeKind: "redis" | "memory" | "misconfigured" = redis ? "redis" : problem ? "misconfigured" : "memory";

/** Configuration warnings for /api/health (names only, never values). */
export const storeWarnings: string[] = [];
if (problem) storeWarnings.push(`store-config: ${problem}`);
if (!redis && !problem && process.env.VERCEL_ENV === "production") storeWarnings.push("memory-store-in-production");
if (redis && isProduction && !process.env.STORE_IP_HASH_KEY?.trim()) storeWarnings.push("ip-hash-key-missing");

const gw = globalThis as unknown as { __nhStoreWarned?: boolean };
if (storeWarnings.length && !gw.__nhStoreWarned) {
  gw.__nhStoreWarned = true;
  if (problem) console.warn(`[store] configuration problem: ${problem}. Paid research stays paused until it is fixed; free routes use memory.`);
  if (storeWarnings.includes("memory-store-in-production")) console.warn("[store] running on the in-memory store in Vercel production: limits and caps are per instance. Set the Upstash REST URL and token.");
  if (storeWarnings.includes("ip-hash-key-missing")) console.warn("[store] STORE_IP_HASH_KEY is not set: visitor hashes use a key derived from the Redis token. Set it in production.");
}

export const store: KV = redis ? (g.__nhRedis ??= new RedisKV({ ...redis, prefix: envPrefix() })) : problem ? new MisconfiguredKV() : memoryStore;

/** `kv` with this process's memory as the fallback when it fails (free routes only). */
export function failover(kv: KV): KV {
  return kv instanceof MemoryKV || kv instanceof FailoverKV ? kv : new FailoverKV(kv, memoryStore);
}

/** The shared store for one request, with its store-time budget (Redis only; the memory store is returned as is). */
export const runStore = (kv: KV = store): KV => (typeof kv.repair === "function" ? new BudgetKV(kv) : kv);
