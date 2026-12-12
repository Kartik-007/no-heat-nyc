import type { AgentEvent, AgentRequest } from "@/lib/types";

export type Recorded = { t: number; event: AgentEvent }[];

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
  if (!res.ok || !res.body) throw new Error(`agent ${res.status}`);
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

/** Replay a recorded run with its timing (t = ms since start). */
export function replay(
  events: Recorded,
  onEvent: (e: AgentEvent) => void,
  speed = 1,
): () => void {
  const timers = events.map(({ t, event }) =>
    setTimeout(() => onEvent(event), Math.max(0, t / speed)),
  );
  return () => timers.forEach(clearTimeout);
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
