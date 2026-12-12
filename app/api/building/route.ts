import { geocode, getBuilding } from "@/lib/data";
import { BOROUGHS } from "@/lib/data/socrata";
import type { Geo } from "@/lib/types";

// GET /api/building?q=<address>  or  /api/building?bbl=&lat=&lng=[&label=]  -> BuildingRecord
export async function GET(request: Request) {
  const sp = new URL(request.url).searchParams;
  try {
    let geo: Geo;
    const q = sp.get("q")?.trim();
    const bbl = sp.get("bbl")?.trim();
    if (q) {
      geo = await geocode(q);
    } else if (bbl && /^\d{10}$/.test(bbl)) {
      geo = {
        label: sp.get("label") ?? `BBL ${bbl}`,
        lat: Number(sp.get("lat")) || 0,
        lng: Number(sp.get("lng")) || 0,
        bbl,
        borough: BOROUGHS[bbl[0]] ?? "",
      };
    } else {
      return Response.json({ error: "pass q=<address> or bbl=<10 digits>&lat=&lng=" }, { status: 400 });
    }
    if (!geo.bbl) return Response.json({ error: "address has no BBL" }, { status: 404 });
    return Response.json(await getBuilding(geo));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
