// Writes public/data/citywide.json = last 7 days of 311 heat/hot water complaints citywide as [[lng,lat], ...]
// and public/data/citywide-meta.json = { asOf, windowDays, since, count, mapped } for the landing counter.
// The app loads fresh dots from GET /api/citywide (same query, lib/data/citywide.ts); these files are its fallback.
import { writeFileSync, mkdirSync } from "node:fs";
import { CITYWIDE_SOURCE, fetchCitywide } from "../lib/data/citywide";

async function main() {
  const c = await fetchCitywide(60000);
  mkdirSync("public/data", { recursive: true });
  writeFileSync("public/data/citywide.json", JSON.stringify(c.points));
  writeFileSync(
    "public/data/citywide-meta.json",
    JSON.stringify({ asOf: c.asOf, windowDays: c.windowDays, since: c.since, count: c.count, mapped: c.points.length, source: CITYWIDE_SOURCE }, null, 1),
  );
  console.log(`wrote ${c.points.length} points, ${c.count} complaints since ${c.since} (NY time)`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
