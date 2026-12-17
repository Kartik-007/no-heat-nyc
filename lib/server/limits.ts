// Per-IP rate limits and global daily caps. Backed by lib/server/store.ts (read its note on serverless hosting).
// No raw IP address is written to the store: rate-limit keys hold a keyed hash of it (visitorId).
import { createHash, createHmac, randomBytes } from "node:crypto";
import { failover, memoryStore, repairKv, store, type KV } from "./store";
import { redisEnv } from "./redis-store";
import { nyDayKey } from "./nyday";
import { countLater } from "./usage";

export { nyDayKey };

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const MINUTE = 60_000;

function envInt(name: string, dflt: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
}

export const limits = () => ({
  runsPerHour: envInt("RATE_LIMIT_RUNS_PER_HOUR", 5),
  runsPerDay: envInt("RATE_LIMIT_RUNS_PER_DAY", 15),
  freePerMinute: envInt("RATE_LIMIT_FREE_PER_MINUTE", 60),
  webRunCap: envInt("DAILY_WEB_RUN_CAP", 30),
  packRunCap: envInt("DAILY_PACK_RUN_CAP", 150),
  // Pause switch for provider failures (lib/server/providers.ts), in minutes / a count.
  // At least 1 minute each: 0 would mean no pause at all, so a refused provider would be called on every run.
  breakerShortMin: Math.max(1, envInt("BREAKER_SHORT_PAUSE_MIN", 2)),
  breakerLongMin: Math.max(1, envInt("BREAKER_LONG_PAUSE_MIN", 45)),
  breakerFailsInRow: envInt("BREAKER_FAILS_IN_ROW", 5),
  // How long /api/citywide keeps the citywide map dots before asking NYC Open Data again.
  citywideCacheMin: envInt("CITYWIDE_CACHE_MIN", 360),
});

/**
 * Client identity for rate limits, taken only from a source the host controls:
 * - On Vercel (process.env.VERCEL set): the `x-vercel-forwarded-for` header (its last entry if it holds a list).
 *   Vercel's docs say it is the same as `x-forwarded-for` and is not overwritten by a proxy in front of Vercel; they
 *   don't say whether a client can set it. Not tested on a live deployment. It is not used anywhere else.
 * - Else, with TRUSTED_PROXY_HOPS=n (n >= 1): the n-th entry from the RIGHT of `x-forwarded-for`. Each trusted proxy
 *   appends the address it received the request from, so entries to the left of that are caller-controlled.
 * - Else: forwarding headers are ignored and every caller shares one bucket ("shared"). Without a trusted proxy
 *   there is no honest way to tell callers apart; fine for local development, too strict for a public deployment.
 */
// An IPv4 or IPv6 address (optionally IPv4-mapped), at most 45 characters. Anything else is not used as a key.
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
export function looksLikeIp(s: string | undefined): s is string {
  if (!s || s.length > 45) return false;
  if (IPV4.test(s)) return true;
  if (!/^[0-9a-fA-F:.]+$/.test(s) || !s.includes(":")) return false;
  // An IPv4 tail ("::ffff:192.0.2.1") counts as two 16-bit groups.
  let head = s;
  const last = s.lastIndexOf(":");
  const tail = s.slice(last + 1);
  if (tail.includes(".")) {
    if (!IPV4.test(tail)) return false;
    head = `${s.slice(0, last + 1)}0:0`;
  }
  const HEX = /^[0-9a-fA-F]{1,4}$/;
  const groups = (x: string) => (x === "" ? [] : x.split(":"));
  const halves = head.split("::");
  if (halves.length > 2) return false;
  if (halves.length === 2) {
    const all = [...groups(halves[0]), ...groups(halves[1])];
    return all.every((h) => HEX.test(h)) && all.length <= 7; // "::" stands for at least one zero group
  }
  const all = head.split(":");
  return all.length === 8 && all.every((h) => HEX.test(h));
}

export function clientIp(req: Request): string {
  if (process.env.VERCEL) {
    // If the header holds a list, a client-supplied value would be on the left: take the last entry.
    const parts = (req.headers.get("x-vercel-forwarded-for") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
    const v = parts[parts.length - 1];
    return looksLikeIp(v) ? v : "shared";
  }
  const hops = Math.floor(Number(process.env.TRUSTED_PROXY_HOPS));
  if (Number.isFinite(hops) && hops >= 1) {
    const parts = (req.headers.get("x-forwarded-for") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
    const ip = parts[parts.length - hops];
    if (looksLikeIp(ip)) return ip;
  }
  return "shared";
}

// Key for the visitor hash: STORE_IP_HASH_KEY if set; else derived from the Redis token, so every instance agrees
// without another setting; else (memory store, one process) a random key made once per process.
let ipKey: Buffer | undefined;
function ipHashKey(): Buffer {
  if (ipKey) return ipKey;
  const explicit = process.env.STORE_IP_HASH_KEY?.trim();
  const token = redisEnv()?.token;
  ipKey = explicit
    ? createHash("sha256").update(explicit).digest()
    : token
      ? createHmac("sha256", token).update("no-heat-nyc visitor id v1").digest()
      : randomBytes(32);
  return ipKey;
}

/** The visitor's id in store keys: HMAC-SHA256 of the client IP (or "shared"), 96 bits, base64url. Not reversible
 * without the key, and the key never leaves the server. */
export function visitorId(ip: string): string {
  return createHmac("sha256", ipHashKey()).update(ip).digest("base64url").slice(0, 16);
}

export type LimitResult = { ok: true } | { ok: false; retryAfterSec: number; message: string };

function tooMany(expiresAt: number): LimitResult {
  const sec = Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000));
  const min = Math.max(1, Math.ceil(sec / 60));
  return {
    ok: false,
    retryAfterSec: sec,
    message: `You've checked several buildings in a short time. Please try again in ${min} minute${min === 1 ? "" : "s"}.`,
  };
}

/**
 * Full agent runs: N per hour and M per 24 hours per IP, fixed windows from the first counted run. A request this limit
 * refuses is not counted. If the store fails, counted in this process's memory instead: the run itself then finds the
 * store down and does no paid work (lib/agent/run.ts), so this only bounds the free part.
 */
export async function limitRun(ip: string, kv: KV = store): Promise<LimitResult> {
  try {
    return await limitRunOn(ip, kv);
  } catch {
    return limitRunOn(ip, memoryStore);
  }
}

async function limitRunOn(ip: string, kv: KV): Promise<LimitResult> {
  const l = limits();
  const id = visitorId(ip);
  const hk = `rl:run:h:${id}`;
  const dk = `rl:run:d:${id}`;
  const h = await kv.incr(hk, HOUR);
  let d: { value: number; expiresAt: number };
  try {
    d = await kv.incr(dk, DAY);
  } catch (e) {
    // The day counter failed after the hour counter was raised: lower the hour counter again before falling back.
    await repairKv(kv).decr(hk).catch(() => undefined);
    throw e;
  }
  if (d.value > l.runsPerDay || h.value > l.runsPerHour) {
    countLater("ratelimit.run"); // counts only, batched per instance (lib/server/usage.ts); never on the response path
    const r = repairKv(kv);
    await Promise.all([r.decr(hk).catch(() => undefined), r.decr(dk).catch(() => undefined)]);
    return tooMany(d.value > l.runsPerDay ? d.expiresAt : h.expiresAt);
  }
  return { ok: true };
}

/** Free routes (/api/building, /api/nearby, /api/geocode, and the address check in /api/agent): per IP per minute.
 * If the store fails, counted in this process's memory instead (the route keeps working). */
export async function limitFree(ip: string, kv: KV = store): Promise<LimitResult> {
  kv = failover(kv);
  const k = `rl:free:${visitorId(ip)}`;
  const m = await kv.incr(k, MINUTE);
  if (m.value > limits().freePerMinute) {
    countLater("ratelimit.free"); // counts only, batched per instance (lib/server/usage.ts); never on the response path
    await kv.decr(k).catch(() => undefined);
    return tooMany(m.expiresAt);
  }
  return { ok: true };
}

export function tooManyResponse(r: Extract<LimitResult, { ok: false }>) {
  return Response.json({ error: r.message }, { status: 429, headers: { "Retry-After": String(r.retryAfterSec) } });
}

// --- Global daily caps (New York calendar day) ---

/** Count one run against a daily cap; false once the cap for `day` (New York date, default today) is used up. */
async function takeDaily(name: "web" | "pack", cap: number, kv: KV, day = nyDayKey()): Promise<boolean> {
  const k = `cap:${name}:${day}`;
  const r = await kv.incr(k, 26 * HOUR);
  if (r.value <= cap) return true;
  await repairKv(kv).decr(k).catch(() => undefined); // if this fails, one slot stays used: never more spend
  return false;
}

/** A run that will actually call Tavily. */
export const takeWebRun = (kv: KV = store, day?: string) => takeDaily("web", limits().webRunCap, kv, day);
/** A run that will call Claude. */
export const takePackRun = (kv: KV = store, day?: string) => takeDaily("pack", limits().packRunCap, kv, day);

/**
 * Give a slot back when the provider refused the work it was taken for (nothing was done, so it doesn't count).
 * `day` is the New York day the slot was taken from (a run that started before midnight gives back to that day).
 * Never below 0 (the store's decrement stops at 0). A repair write: never skipped after a store failure, and retried
 * only while the request certainly never reached Redis. Never rejects: if Redis answers with an error (the decrement
 * may or may not have run), it is not repeated and the slot stays used for the day, so the cap can never be exceeded.
 */
async function giveBack(name: "web" | "pack", kv: KV, day = nyDayKey()) {
  try {
    await repairKv(kv).decr(`cap:${name}:${day}`);
  } catch (e) {
    const label = (e as { label?: string })?.label ?? "error";
    console.warn(`[store] a ${name} slot could not be given back (${label}); it stays used for today`);
  }
}
export const giveBackWebRun = (kv: KV = store, day?: string) => giveBack("web", kv, day);
export const giveBackPackRun = (kv: KV = store, day?: string) => giveBack("pack", kv, day);
