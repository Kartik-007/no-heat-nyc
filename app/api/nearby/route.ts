import { getNearbyComplaints } from "@/lib/data";

// GET /api/nearby?lat=&lng=&days=7&radius=1500 -> { complaints: Complaint[] }
export async function GET(request: Request) {
  const sp = new URL(request.url).searchParams;
  const lat = Number(sp.get("lat"));
  const lng = Number(sp.get("lng"));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !sp.get("lat") || !sp.get("lng")) {
    return Response.json({ error: "missing lat/lng" }, { status: 400 });
  }
  const days = Number(sp.get("days") ?? 7) || 7;
  const radius = Number(sp.get("radius") ?? 1500) || 1500;
  const complaints = await getNearbyComplaints(lat, lng, days, radius);
  return Response.json({ complaints });
}
