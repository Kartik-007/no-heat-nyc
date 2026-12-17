// Pause switch (circuit breaker) and daily usage counters for the two paid providers, Tavily (web research) and
// Anthropic (Claude). Backed by lib/server/store.ts, like the rate limits and daily caps.
//
// - A call that the provider refuses for billing, credits, quota or a bad key pauses that provider for
//   BREAKER_LONG_PAUSE_MIN minutes (default 45). A plain rate-limit burst (429) pauses it for BREAKER_SHORT_PAUSE_MIN
//   minutes (default 2), and so do BREAKER_FAILS_IN_ROW (default 5) one-off failures in a row (timeouts, 5xx, network).
// - While web research is paused no Tavily call is made. While the AI is paused no Claude call is made, and no Tavily
//   call either for buildings without saved research (raw web results can't be shown unchecked). See lib/agent/run.ts.
// - Counters are per New York day and hold counts only: no addresses, names, keys or response bodies.
import { repairKv, store, type KV } from "./store";
import { StoreUnavailableError } from "./redis-store";
import { limits, nyDayKey } from "./limits";
import { ERROR_LABELS, KNOWN_STATUS } from "./provider-labels";
import type { UsageEvent, UsageSink } from "./usage";

export type Provider = "tavily" | "claude";
/** billing / auth / quota: the provider is refusing us (long pause). rate: a burst limit (short pause).
 * transient: timeout, 5xx, overloaded, network (counted toward the in-a-row rule). other: anything else (our side). */
export type FailureClass = "billing" | "auth" | "quota" | "rate" | "transient" | "other";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Thrown instead of calling a provider while it is paused. Nothing was sent and nothing was billed. */
export class ProviderPausedError extends Error {
  constructor(public provider: Provider) {
    super(`${provider} paused`);
    this.name = "ProviderPausedError";
  }
}

type ErrLike = { name?: unknown; message?: unknown; status?: unknown; type?: unknown; body?: unknown; error?: unknown };

function statusOf(e: ErrLike): number | undefined {
  return typeof e.status === "number" && e.status > 0 ? e.status : undefined;
}

// The provider's own error text (status line and short message only; never logged or stored).
function textOf(e: ErrLike): string {
  const parts: string[] = [];
  if (typeof e.message === "string") parts.push(e.message);
  if (typeof e.type === "string") parts.push(e.type);
  const inner = (e.error as { error?: { message?: unknown; type?: unknown } } | undefined)?.error;
  if (inner && typeof inner.message === "string") parts.push(inner.message);
  if (inner && typeof inner.type === "string") parts.push(inner.type);
  return parts.join(" ").slice(0, 2000);
}

// Anthropic's own refusal for an empty credit balance or a reached spend limit (a 400 invalid_request_error), matched
// at the start of the API's error message only. Words like "billing" or "quota" elsewhere in a 400 (an echoed address,
// a schema path) are an ordinary bad request of ours and never pause anything.
const ANTHROPIC_SPEND_400 = /^\s*(?:your credit balance is too low\b|you have reached your specified\b[^.]*\busage limits?\b|you will regain access on\b|this request would exceed your (?:\w+(?:'s)? )?(?:spend|usage) limit\b|your (?:\w+ )?(?:workspace|organization) has reached its (?:spend|usage) limit\b)/i;

// A 429 that is about money (credits or spend), not request rate. "plan limit of 50 requests per minute" or a
// per-minute "quota" stays a rate limit.
const CREDIT_429 = /\bcredit balance\b|\bout of credits?\b|\bpurchase credits\b|\bspend(?:ing)? limit\b|\busage limits? (?:has been |have been )?reached\b|\breached your (?:specified )?(?:\w+ )?(?:api )?usage limits?\b|\b(?:monthly|plan)(?:'s)? credits?(?: quota)? (?:is |are |has been |have been )?(?:exhausted|used up)\b|\bcredit quota (?:is |has been )?(?:exhausted|used up)\b|\b(?:exceeded|reached|used up) (?:your |the )?(?:monthly |plan(?:'s)? )?credits?(?: quota| limit)?\b/i;

// Tavily's billing wording (its 432 / 433 texts), for an error event inside a research stream, which has no status.
const TAVILY_LIMIT = /\bexceeds your plan(?:'s)? (?:set )?usage limit\b|\bpay-as-you-go limit\b|\bout of credits?\b|\bcredit balance\b/i;

/** The error came from the Anthropic API itself (its JSON error body: {type:"error", error:{type, message}}). */
function isAnthropicBody(e: ErrLike): boolean {
  const b = e.error as { type?: unknown; error?: { type?: unknown } } | undefined;
  return !!b && b.type === "error" && typeof b.error?.type === "string";
}

/** Anthropic's own error message (the body's error.message), without the SDK's "400 {...}" prefix. */
function anthropicMessage(e: ErrLike): string {
  const m = (e.error as { error?: { message?: unknown } } | undefined)?.error?.message;
  return typeof m === "string" ? m : "";
}

const TIMEOUT_RE = /timed out|timeout|ETIMEDOUT/i;
const NETWORK_RE = /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|network|fetch failed|unexpected error occurred while making the request|Connection error/i;

/**
 * What kind of failure this is, and a short label for the counters (the HTTP status, or timeout / network / other).
 * Works from the error's fields, not its class, so it also covers stubs and a second copy of an SDK.
 * Tavily (@tavily/core TavilyRequestError: .status, .body): 401 bad key, 403 forbidden, 432 plan limit,
 * 433 pay-as-you-go limit, 429 rate limit; TavilyKeylessLimitError when no key is set.
 * Anthropic (@anthropic-ai/sdk APIError: .status, .type, .error.error.message): 400 "credit balance is too low" or a
 * workspace spend limit ("reached your specified API usage limits ... regain access on ..."; wording matched loosely),
 * 401 bad key, 402 payment required, 403 permission, 429 rate limit, 5xx and 529 overloaded; APIConnectionError and
 * APIConnectionTimeoutError have no status.
 */
export function classifyProviderError(provider: Provider, err: unknown): { cls: FailureClass; label: string } {
  const e = (err && typeof err === "object" ? err : { message: String(err) }) as ErrLike;
  const status = statusOf(e);
  const text = textOf(e);
  const name = typeof e.name === "string" ? e.name : "";
  if (err instanceof ProviderPausedError) return { cls: "other", label: "paused" };
  if (status === undefined) {
    if (name === "TavilyKeylessLimitError") return { cls: "quota", label: "keyless" };
    // An error event inside a Tavily research stream: a limit if it says so, else a one-off failure.
    if (name === "TavilyStreamError") return TAVILY_LIMIT.test(text) ? { cls: "quota", label: "stream" } : { cls: "transient", label: "stream" };
    if (name === "CredentialsError" || /api key|apiKey|authentication method|x-api-key/i.test(text)) return { cls: "auth", label: "nokey" };
    if (name === "APIConnectionTimeoutError" || TIMEOUT_RE.test(text)) return { cls: "transient", label: "timeout" };
    if (name === "APIConnectionError" || NETWORK_RE.test(text)) return { cls: "transient", label: "network" };
    return { cls: "other", label: "other" };
  }
  const label = (KNOWN_STATUS as readonly string[]).includes(String(status)) ? String(status) : status >= 500 ? "5xx" : status >= 400 ? "4xx" : "other";
  if (name === "TavilyKeylessLimitError") return { cls: "quota", label };
  if (status === 401 || status === 403) return { cls: "auth", label };
  if (status === 402) return { cls: "billing", label };
  if (provider === "tavily" && (status === 432 || status === 433)) return { cls: "quota", label };
  if (status === 429) return CREDIT_429.test(text) ? { cls: "quota", label } : { cls: "rate", label };
  // Anthropic answers an empty credit balance or a reached spend limit with a 400 invalid_request_error. Only the API's
  // own error body counts (not a Tavily 400), and only its refusal sentences at the start of the message.
  if (provider === "claude" && status === 400 && isAnthropicBody(e) && ANTHROPIC_SPEND_400.test(anthropicMessage(e))) return { cls: "billing", label };
  if (status >= 500 || status === 408) return { cls: "transient", label };
  return { cls: "other", label };
}

/** True for a failure that means "this provider is refusing us" (or is paused), so the run should not retry it. */
export function isRefusal(provider: Provider, err: unknown): boolean {
  if (err instanceof ProviderPausedError) return true;
  const c = classifyProviderError(provider, err).cls;
  return c === "billing" || c === "auth" || c === "quota" || c === "rate";
}


// ---------- Pause flags ----------

type Pause = { until: number; cls: FailureClass };
const pauseKey = (p: Provider) => `pause:${p}`;
const failsKey = (p: Provider) => `fails:${p}`;

export function breakerLimits() {
  const l = limits();
  return { shortMs: l.breakerShortMin * MINUTE, longMs: l.breakerLongMin * MINUTE, failsInRow: l.breakerFailsInRow };
}

export async function pausedUntil(p: Provider, kv: KV = store, now = Date.now()): Promise<number | undefined> {
  const v = await kv.get<Pause>(pauseKey(p));
  return v && v.until > now ? v.until : undefined;
}

/** Both pause flags and some other keys in one read (one MGET on Redis). Throws if the store fails. */
export async function pausesWith<T>(kv: KV, keys: string[], now = Date.now()): Promise<{ flags: { web?: number; ai?: number }; extra: (T | undefined)[] }> {
  const [w, a, ...rest] = await kv.mget<unknown>([pauseKey("tavily"), pauseKey("claude"), ...keys]);
  const live = (v: unknown) => { const p = v as Pause | undefined; return p && p.until > now ? p.until : undefined; };
  return { flags: { web: live(w), ai: live(a) }, extra: rest as (T | undefined)[] };
}

/** Both pause flags in one read (one command on Redis). Throws if the store fails: callers decide what that means. */
export async function pauses(kv: KV = store, now = Date.now()): Promise<{ web?: number; ai?: number }> {
  const [w, a] = await kv.mget<Pause>([pauseKey("tavily"), pauseKey("claude")]);
  const live = (v?: Pause) => (v && v.until > now ? v.until : undefined);
  return { web: live(w), ai: live(a) };
}

/** Pause a provider for `ms`, keeping a longer pause that is already set. True if a new pause started (none was on). */
async function setPause(p: Provider, ms: number, cls: FailureClass, kv: KV): Promise<boolean> {
  if (ms <= 0) return false;
  const now = Date.now();
  const until = now + ms;
  const cur = await kv.get<Pause>(pauseKey(p));
  const active = cur && cur.until > now ? cur : undefined;
  if (active && active.until >= until) return false;
  await kv.set<Pause>(pauseKey(p), { until, cls }, ms);
  // Logged when a pause starts, or when it gets meaningfully longer (a refusal during a rate-limit pause), not on
  // every failure that extends it by seconds.
  if (!active || until - active.until >= Math.max(MINUTE, ms / 4)) console.warn(`[breaker] ${p} paused for ${Math.round(ms / MINUTE)} min (${cls})`);
  return !active;
}

// ---------- Daily counters (New York day) ----------

const statKey = (name: string, day = nyDayKey()) => `stat:${day}:${name}`;
const bump = (name: string, kv: KV) => kv.incr(statKey(name), 26 * HOUR).then(() => undefined, () => undefined);

/** One provider call is about to be made. */
export function countCall(p: Provider, kv: KV = store) {
  return bump(p === "tavily" ? "tavily.lane" : "claude.call", kv);
}

/** One run's share of the in-a-row rule: a run counts at most one transient failure per provider. `usage`: where the
 * run's durable counts go (calls, errors, pauses started; lib/server/usage.ts), written once at the end of the run. */
export type RunTally = { transient: Set<Provider>; usage?: UsageSink };
export const newRunTally = (usage?: UsageSink): RunTally => ({ transient: new Set(), usage });

/** Record a provider failure: count it, and set the pause flag if it calls for one. Never throws.
 * With `tally`, a run whose calls all fail the same way (five searches hitting one outage) counts once toward
 * BREAKER_FAILS_IN_ROW, so one run can't pause a provider by itself. */
export async function recordFailure(p: Provider, err: unknown, kv: KV = store, tally?: RunTally): Promise<FailureClass> {
  const { cls, label } = classifyProviderError(p, err);
  if (label === "paused") return cls;
  tally?.usage?.add(`err.${p}.${label}` as UsageEvent); // durable twin of the counter below (counts only)
  try {
    await bump(`err.${p}.${label}`, kv);
    console.warn(`[provider] ${p} failed: ${label} (${cls})`); // status class only: no message, body or address
    const b = breakerLimits();
    let started = false;
    if (cls === "billing" || cls === "auth" || cls === "quota") started = await setPause(p, b.longMs, cls, kv);
    else if (cls === "rate") started = await setPause(p, b.shortMs, cls, kv);
    else if (cls === "transient" && b.failsInRow > 0 && !tally?.transient.has(p)) {
      tally?.transient.add(p);
      const n = await kv.incr(failsKey(p), 10 * MINUTE);
      if (n.value >= b.failsInRow) {
        await kv.set(failsKey(p), 0, MINUTE);
        started = await setPause(p, b.shortMs, cls, kv);
      }
    }
    if (started) tally?.usage?.add(p === "tavily" ? "pause.tavily" : "pause.claude");
  } catch {
    // counting must never break a run
  }
  return cls;
}

/** A call succeeded: the in-a-row count starts over. */
export async function recordSuccess(p: Provider, kv: KV = store) {
  try {
    if (await kv.get<number>(failsKey(p))) await kv.set(failsKey(p), 0, MINUTE);
  } catch {
    // ignore
  }
}

/**
 * Wrap a provider call: refuse it while paused (no call made), count it, and record its outcome.
 * `blockedBy`: the pause flags that stop this call (Claude: its own). An empty list means the caller checked the flags
 * itself just before (the Tavily lanes, lib/agent/run.ts), so they are not read twice.
 * The flags, the in-a-row failure count and the call counter are read and counted in one round trip (mgetBump).
 * If the store can't be reached the call is treated as paused: paid work never runs without its counters.
 */
export function guard<A extends unknown[], R>(p: Provider, fn: (...a: A) => Promise<R>, kv: KV, blockedBy: Provider[] = [p], tally?: RunTally): (...a: A) => Promise<R> {
  const counter = () => statKey(p === "tavily" ? "tavily.lane" : "claude.call");
  return async (...a: A) => {
    const keys = [...blockedBy.map(pauseKey), failsKey(p)];
    const ck = counter();
    let vals: unknown[];
    try {
      vals = await kv.mgetBump<unknown>(keys, ck, 26 * HOUR);
    } catch (e) {
      // One retry after a short wait, only when the request certainly never reached Redis (a refused connection):
      // a blip of the store doesn't turn a paid step into the built-in fallback. An answer from the server (even an
      // error status) or a timeout is not retried, since the counter may already have been raised.
      const label = e instanceof StoreUnavailableError ? e.label : "";
      if (label !== "refused") throw new ProviderPausedError(blockedBy[0] ?? p);
      await new Promise((r) => setTimeout(r, 250));
      try {
        vals = await kv.mgetBump<unknown>(keys, ck, 26 * HOUR);
      } catch {
        throw new ProviderPausedError(blockedBy[0] ?? p);
      }
    }
    const now = Date.now();
    const hit = blockedBy.find((_, i) => { const v = vals[i] as Pause | undefined; return !!v && v.until > now; });
    if (hit) {
      repairKv(kv).decr(ck).catch(() => undefined); // not called after all: uncount it
      throw new ProviderPausedError(hit);
    }
    // The call is made: its durable count, the twin of the day counter raised above (counts only).
    tally?.usage?.add(p === "tavily" ? "tavily.lane" : "claude.call");
    const failsBefore = Number(vals[blockedBy.length] ?? 0) || 0;
    try {
      const r = await fn(...a);
      // A call succeeded: the in-a-row count starts over.
      if (failsBefore) await kv.set(failsKey(p), 0, MINUTE).catch(() => undefined);
      return r;
    } catch (e) {
      await recordFailure(p, e, kv, tally);
      throw e;
    }
  };
}

/** Today's counts (New York day): provider calls, runs counted against the daily caps, and provider errors. */
export async function todayCounts(kv: KV = store) {
  const day = nyDayKey();
  // Every counter in one read (one MGET command on Redis).
  const errKeys = (["tavily", "claude"] as Provider[]).flatMap((p) => ERROR_LABELS.map((l) => `${p}.${l}`));
  const keys = [statKey("tavily.lane", day), statKey("claude.call", day), `cap:web:${day}`, `cap:pack:${day}`, ...errKeys.map((e) => statKey(`err.${e}`, day))];
  const vals = (await kv.mget<number>(keys)).map((v) => Number(v ?? 0) || 0);
  const errors: Record<string, number> = {};
  errKeys.forEach((e, i) => { if (vals[4 + i]) errors[e] = vals[4 + i]; });
  return {
    day,
    tavilyLaneCalls: vals[0],
    claudeCalls: vals[1],
    webRuns: vals[2],
    packRuns: vals[3],
    providerErrors: errors,
  };
}

/** One counts-only log line (no addresses, names or bodies). */
export async function logUsage(kv: KV = store) {
  try {
    const t = await todayCounts(kv);
    const errs = Object.entries(t.providerErrors).map(([k, v]) => `${k}=${v}`).join(" ") || "none";
    const p = await pauses(kv);
    const paused = [p.web ? "web" : "", p.ai ? "ai" : ""].filter(Boolean).join(",") || "none";
    console.info(`[usage] ${t.day} tavilyLaneCalls=${t.tavilyLaneCalls} claudeCalls=${t.claudeCalls} webRuns=${t.webRuns} packRuns=${t.packRuns} errors: ${errs} paused: ${paused}`);
  } catch {
    // ignore
  }
}
