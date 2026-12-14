// Per-IP rate limits and global daily caps. Backed by lib/server/store.ts (read its note on serverless hosting).
import { store, type KV } from "./store";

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

/** Full agent runs: N per hour and M per 24 hours per IP, fixed windows from the first counted run. A request this limit refuses is not counted. */
export async function limitRun(ip: string, kv: KV = store): Promise<LimitResult> {
  const l = limits();
  const hk = `rl:run:h:${ip}`;
  const dk = `rl:run:d:${ip}`;
  const h = await kv.incr(hk, HOUR);
  const d = await kv.incr(dk, DAY);
  if (d.value > l.runsPerDay || h.value > l.runsPerHour) {
    await kv.decr(hk);
    await kv.decr(dk);
    return tooMany(d.value > l.runsPerDay ? d.expiresAt : h.expiresAt);
  }
  return { ok: true };
}

/** Free routes (/api/building, /api/nearby, /api/geocode, and the address check in /api/agent): per IP per minute. */
export async function limitFree(ip: string, kv: KV = store): Promise<LimitResult> {
  const k = `rl:free:${ip}`;
  const m = await kv.incr(k, MINUTE);
  if (m.value > limits().freePerMinute) {
    await kv.decr(k);
    return tooMany(m.expiresAt);
  }
  return { ok: true };
}

export function tooManyResponse(r: Extract<LimitResult, { ok: false }>) {
  return Response.json({ error: r.message }, { status: 429, headers: { "Retry-After": String(r.retryAfterSec) } });
}

// --- Global daily caps (New York calendar day) ---

function nyDayKey(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now); // YYYY-MM-DD
}

/** Count one run against a daily cap; false once the cap for today (New York date) is used up. */
async function takeDaily(name: "web" | "pack", cap: number, kv: KV): Promise<boolean> {
  const k = `cap:${name}:${nyDayKey()}`;
  const r = await kv.incr(k, 26 * HOUR);
  if (r.value <= cap) return true;
  await kv.decr(k);
  return false;
}

/** A run that will actually call Tavily. */
export const takeWebRun = (kv: KV = store) => takeDaily("web", limits().webRunCap, kv);
/** A run that will call Claude. */
export const takePackRun = (kv: KV = store) => takeDaily("pack", limits().packRunCap, kv);
