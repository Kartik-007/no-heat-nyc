// Writes public/data/citywide.json = last 7 days of 311 heat complaints citywide as [[lng,lat], ...]
import { writeFileSync, mkdirSync } from "node:fs";
import { soql, socrataDate } from "../lib/data/socrata";

async function main() {
  const since = socrataDate(new Date(Date.now() - 7 * 86400_000));
  const rows = await soql<{ latitude?: string; longitude?: string }>("erm2-nwe9", {
    $select: "latitude,longitude",
    $where: `upper(complaint_type)='HEAT/HOT WATER' AND created_date > '${since}' AND latitude IS NOT NULL`,
    $order: "created_date DESC",
    $limit: 20000,
  }, 60000);
  const pts = rows
    .map((r) => [Number(Number(r.longitude).toFixed(5)), Number(Number(r.latitude).toFixed(5))])
    .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat) && lat !== 0);
  mkdirSync("public/data", { recursive: true });
  writeFileSync("public/data/citywide.json", JSON.stringify(pts));
  console.log(`wrote ${pts.length} points since ${since}`);
}
main();
