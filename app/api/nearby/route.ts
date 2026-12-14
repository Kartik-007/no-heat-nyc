import { getNearbyComplaints } from "@/lib/data";
import { clientIp, limitFree, tooManyResponse } from "@/lib/server/limits";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// POST /api/nearby {lat, lng, days?: 7, radius?: 1500} -> { complaints: Complaint[] }  (days <= 30, radius <= 3000 m)
// The building's coordinates go in the body, not the URL, so they stay out of request logs.
export async function POST(request: Request) {
  const rl = await limitFree(clientIp(request));
  if (!rl.ok) return tooManyResponse(rl);
  const raw = await request.text().catch(() => "");
  if (raw.length > 1024) return Response.json({ error: "Request too large." }, { status: 413 });
  let body: { lat?: unknown; lng?: unknown; days?: unknown; radius?: unknown };
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    return Response.json({ error: "Send JSON." }, { status: 400 });
  }
  const lat = typeof body.lat === "number" ? body.lat : NaN;
  const lng = typeof body.lng === "number" ? body.lng : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return Response.json({ error: "missing lat/lng" }, { status: 400 });
  }
  const days = clamp(Number(body.days ?? 7) || 7, 1, 30);
  const radius = clamp(Number(body.radius ?? 1500) || 1500, 50, 3000);
  try {
    return Response.json({ complaints: await getNearbyComplaints(lat, lng, days, radius) });
  } catch (e) {
    console.error("[nearby route] failed:", (e as { dataset?: string }).dataset ?? (e as Error).name); // no coordinates
    return Response.json({ error: "Nearby complaints are unavailable right now." }, { status: 503 });
  }
}

export function GET() {
  return Response.json({ error: "Use POST with a JSON body." }, { status: 405 });
}
