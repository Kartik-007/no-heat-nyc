// Small key-value store used for the per-building web cache, rate limits and daily caps.
//
// IMPORTANT for deployment: this in-memory implementation lives in one server process. On serverless hosting
// (e.g. Vercel) every instance has its own memory and instances come and go, so caches, rate limits and daily caps
// are per instance and reset on cold starts. That still stops a single tight loop hitting one warm instance, but not
// a determined client spread over many instances. Before going public, drop a durable store (for example Upstash
// Redis: GET / SET PX / INCR + PEXPIRE NX + PTTL / DECR) in behind this same interface and export it as `store`.

export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  /** Increment a counter; the TTL is set when the key is created and not extended by later increments. */
  incr(key: string, ttlMs: number): Promise<{ value: number; expiresAt: number }>;
  /** Undo one increment (used when a request is refused, so refused requests don't count). */
  decr(key: string): Promise<void>;
}

type Entry = { value: unknown; expiresAt: number };

export class MemoryKV implements KV {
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
  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    this.m.set(key, { value, expiresAt: Date.now() + ttlMs });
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
  async decr(key: string): Promise<void> {
    const e = this.live(key);
    if (e && (e.value as number) > 0) e.value = (e.value as number) - 1;
  }
  private sweep() {
    const now = Date.now();
    for (const [k, e] of this.m) if (e.expiresAt <= now) this.m.delete(k);
  }
}

// One store per server process (kept on globalThis so dev hot reloads don't reset it).
const g = globalThis as unknown as { __nhStore?: KV };
// (A store left by an older version of this file without decr() is replaced.)
export const store: KV = typeof g.__nhStore?.decr === "function" ? g.__nhStore : (g.__nhStore = new MemoryKV());
