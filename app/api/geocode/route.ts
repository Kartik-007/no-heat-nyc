import { geocode } from "@/lib/data";

// GET /api/geocode?q=<address> -> Geo
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q")?.trim();
  if (!q) return Response.json({ error: "missing q" }, { status: 400 });
  try {
    return Response.json(await geocode(q));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 404 });
  }
}
