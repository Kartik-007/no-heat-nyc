import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { clientIp, limitFree, tooManyResponse } from "@/lib/server/limits";
import { todayCounts } from "@/lib/server/providers";
import { readUsage } from "@/lib/server/usage";

// GET /api/stats?days=30  (Authorization: Bearer <STATS_TOKEN>)
//   -> { days: [{ day, search, "search.<borough>", run, "pack.copy", providers, limits, outcomes, friction }], totals, today }
// Private usage counts for the site's owner. 404 unless STATS_TOKEN is set (16+ characters); 401 without the right
// token. Counts only: no addresses, tax lots or visitor data exist to return. Each day row and `totals` have the same
// grouped shape (lib/server/usage.ts UsageCounts). `today` is /api/health's short-lived provider counts.
const MIN_TOKEN = 16;
const sha = (s: string) => createHash("sha256").update(s).digest();

function authorized(request: Request, token: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  // Hashing both sides gives equal-length buffers, so the comparison takes the same time whatever was sent.
  return timingSafeEqual(sha(m?.[1]?.trim() ?? ""), sha(token)) && !!m;
}

export async function GET(request: Request) {
  await connection();
  const headers = { "Cache-Control": "no-store" };
  const token = process.env.STATS_TOKEN?.trim() ?? "";
  if (token.length < MIN_TOKEN) return new Response("Not found", { status: 404, headers });
  const rl = await limitFree(clientIp(request));
  if (!rl.ok) return tooManyResponse(rl);
  if (!authorized(request, token)) return Response.json({ error: "unauthorized" }, { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } });
  const raw = Number(new URL(request.url).searchParams.get("days") ?? 30);
  const days = Number.isFinite(raw) ? Math.min(400, Math.max(1, Math.floor(raw))) : 30;
  try {
    const [usage, today] = await Promise.all([readUsage(days), todayCounts().catch(() => null)]);
    return Response.json({ ...usage, today }, { headers });
  } catch {
    return Response.json({ error: "The store is unavailable right now." }, { status: 503, headers });
  }
}
