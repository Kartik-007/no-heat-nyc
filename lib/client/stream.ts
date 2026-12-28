import type { AgentEvent, AgentRequest, Complaint } from "@/lib/types";

export type Recorded = { t: number; event: AgentEvent }[];

export class HttpError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
    this.name = "HttpError";
  }
}

/** POST /api/agent and parse the SSE stream. Resolves when the stream ends. */
export async function runAgent(
  req: AgentRequest,
  onEvent: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/agent", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok || !res.body) {
    // The server sends a short plain message for 4xx/5xx (validation, address not found, rate limit).
    const j = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new HttpError(res.status, j?.error ?? "Something went wrong on our side. Please try again in a minute.", j);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let sawAny = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const data = chunk
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      try {
        const ev = JSON.parse(data) as AgentEvent;
        sawAny = true;
        onEvent(ev);
      } catch {
        /* ignore malformed */
      }
    }
  }
  if (!sawAny) throw new Error("empty stream");
}

/**
 * When a recorded run started (ms since epoch), from the first event that carries a real timestamp (web rows carry
 * `foundAt`), minus that event's offset in the recording.
 */
export function recordingStart(events: Recorded): number | undefined {
  for (const { t, event } of events) {
    const at =
      event.type === "rows" ? event.rows.find((r) => r.foundAt)?.foundAt
      : event.type === "lane" ? event.foundAt
      : undefined;
    const ms = at ? Date.parse(at) : NaN;
    if (Number.isFinite(ms)) return ms - t;
  }
  return undefined;
}

/**
 * Replay a recorded run with its timing (t = ms since start). Times stay the recorded ones: web rows keep their
 * real found dates, and lanes that finished during the recording get the moment they finished then.
 */
export function replay(
  events: Recorded,
  onEvent: (e: AgentEvent) => void,
  speed = 1,
): () => void {
  const start = recordingStart(events);
  const timers = events.map(({ t, event }) => {
    const e: AgentEvent =
      event.type === "lane" && event.status === "done" && !event.foundAt && start != null
        ? { ...event, foundAt: new Date(start + t).toISOString() }
        : event;
    return setTimeout(() => onEvent(e), Math.max(0, t / speed));
  });
  return () => timers.forEach(clearTimeout);
}

/** POST the typed address to /api/geocode (in the body, so it isn't in request URLs or logs). */
export async function geocodeAddress(address: string): Promise<{ ok: true; match: import("@/lib/data/geomatch").GeoMatch } | { ok: false; error: string; badAddress: boolean }> {
  try {
    const r = await fetch("/api/geocode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address }) });
    const j = await r.json().catch(() => null);
    if (r.ok && j) return { ok: true, match: j };
    // 400: the address itself was refused (too short or too long). Anything else is not the address's fault.
    return { ok: false, error: j?.error ?? "The city's address lookup didn't respond. Try again in a minute.", badAddress: r.status === 400 };
  } catch {
    return { ok: false, error: "We couldn't reach the server. Check your connection and try again.", badAddress: false };
  }
}

export async function loadJSON<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

/** Nearby heat complaints for the map. Coordinates go in a POST body, not the URL. null if they couldn't be loaded. */
export async function postNearby(lat: number, lng: number, days = 7): Promise<Complaint[] | null> {
  try {
    const r = await fetch("/api/nearby", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lat, lng, days }) });
    if (!r.ok) return null;
    const j = (await r.json()) as { complaints?: Complaint[] };
    return Array.isArray(j.complaints) ? j.complaints : null;
  } catch {
    return null;
  }
}
