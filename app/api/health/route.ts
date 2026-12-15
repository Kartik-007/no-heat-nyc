import { connection } from "next/server";
import { clientIp, limitFree, tooManyResponse } from "@/lib/server/limits";
import { pauses, todayCounts } from "@/lib/server/providers";
import { storeKind, storeWarnings } from "@/lib/server/store";

// GET /api/health -> { ok, store, warnings, webPausedUntil, aiPausedUntil, today: { counts } }
// ok is false while either pause flag is set (a provider refused us: credits, billing, key or rate limit), or while the
// store doesn't answer (store: "unavailable"; paid research is paused then and today is null), or while its settings
// are unusable (store: "misconfigured"). warnings name configuration problems by variable, never by value.
// Counts only, for today's New York date: no addresses, names, keys or provider messages.
export async function GET(request: Request) {
  await connection();
  const rl = await limitFree(clientIp(request));
  if (!rl.ok) return tooManyResponse(rl);
  const iso = (t?: number) => (t ? new Date(t).toISOString() : null);
  const headers = { "Cache-Control": "no-store" };
  try {
    const [p, today] = await Promise.all([pauses(), todayCounts()]);
    return Response.json({ ok: !p.web && !p.ai, store: storeKind, warnings: storeWarnings, webPausedUntil: iso(p.web), aiPausedUntil: iso(p.ai), today }, { headers });
  } catch {
    return Response.json(
      { ok: false, store: storeKind === "misconfigured" ? "misconfigured" : "unavailable", warnings: storeWarnings, webPausedUntil: null, aiPausedUntil: null, today: null },
      { headers },
    );
  }
}
