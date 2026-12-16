import { clientIp, limitFree, tooManyResponse } from "@/lib/server/limits";
import { memoryStore } from "@/lib/server/store";
import { CLIENT_EVENTS, trackUsage } from "@/lib/server/usage";

// POST /api/track  { "event": "pack.copy" }  -> 204
// A browser reports a click on the action pack (counts only: the body holds the event name and nothing else is read or
// kept). Unknown events are ignored, also with 204, so a page never sees an error from counting.
// Rate-limited per instance in memory, never in Redis (like /api/citywide): a shared limit would cost 3 store commands
// per click to protect a count that costs 3. A request that gets through costs one pipeline request (3 commands).
export async function POST(request: Request) {
  const rl = await limitFree(clientIp(request), memoryStore);
  if (!rl.ok) return tooManyResponse(rl);
  const text = await request.text().catch(() => "");
  if (text.length <= 200) {
    let ev: unknown;
    try {
      ev = (JSON.parse(text) as { event?: unknown } | null)?.event;
    } catch {
      ev = undefined;
    }
    if (typeof ev === "string" && (CLIENT_EVENTS as readonly string[]).includes(ev)) trackUsage([ev]);
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
