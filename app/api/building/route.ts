import { getBuilding } from "@/lib/data";
import { BOROUGHS } from "@/lib/data/socrata";
import { clientIp, limitFree, tooManyResponse } from "@/lib/server/limits";
import type { Geo } from "@/lib/types";

// GET /api/building?bbl=<10 digits>  -> BuildingRecord
// By tax lot only: no address, label or coordinates in the URL (request logs) and none in the server log.
export async function GET(request: Request) {
  const rl = await limitFree(clientIp(request));
  if (!rl.ok) return tooManyResponse(rl);
  const sp = new URL(request.url).searchParams;
  const bbl = sp.get("bbl")?.trim();
  if (!bbl || !/^\d{10}$/.test(bbl)) return Response.json({ error: "pass bbl=<10 digits>" }, { status: 400 });
  if ([...sp.keys()].some((k) => k !== "bbl")) return Response.json({ error: "pass bbl=<10 digits> only" }, { status: 400 });
  const geo: Geo = { label: `BBL ${bbl}`, lat: 0, lng: 0, bbl, borough: BOROUGHS[bbl[0]] ?? "" };
  try {
    return Response.json(await getBuilding(geo));
  } catch (e) {
    // Details stay in the server log; callers get a short plain message.
    console.error("[building route]", (e as Error).message);
    return Response.json({ error: "City records are unavailable right now. Try again in a minute." }, { status: 503 });
  }
}
