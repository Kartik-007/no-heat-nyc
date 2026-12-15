import { connection } from "next/server";
import { citywideResponse } from "@/lib/server/citywide-cache";
import { clientIp, limitFree, tooManyResponse } from "@/lib/server/limits";
import { memoryStore } from "@/lib/server/store";

// GET /api/citywide -> { points: [lng, lat][], count, windowDays, asOf, stale?, dataUpdatedAt? }
// The citywide map dots (last 7 days of 311 heat complaints), refreshed from NYC Open Data at most every
// CITYWIDE_CACHE_MIN minutes (default 360); see lib/server/citywide-cache.ts for the fallbacks. Free: no paid calls.
export async function GET(request: Request) {
  await connection(); // per request, never prerendered at build time
  // Counted in this instance's memory only, never in Redis: the answer comes from memory and is cacheable, and this is
  // the one request every page load makes, so a shared counter would be the largest store cost for no protection.
  const rl = await limitFree(clientIp(request), memoryStore);
  if (!rl.ok) return tooManyResponse(rl);
  return citywideResponse();
}
