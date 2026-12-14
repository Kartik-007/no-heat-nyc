// Writes public/data/citywide.json = last 7 days of 311 heat/hot water complaints citywide as [[lng,lat], ...]
// and public/data/citywide-meta.json = { asOf, windowDays, since, count, mapped } for the landing counter.
import { writeFileSync, mkdirSync } from "node:fs";
import { soqlStrict } from "../lib/data/socrata";

const WINDOW_DAYS = 7;

// 311 created_date is a floating New York local timestamp, so the window is computed in New York time.
function nyFloating(d: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

async function main() {
  const now = new Date();
  const since = nyFloating(new Date(now.getTime() - WINDOW_DAYS * 86400_000));
  const where = `upper(complaint_type)='HEAT/HOT WATER' AND created_date > '${since}'`;
  const [countRows, rows] = await Promise.all([
    soqlStrict<{ n: string }>("erm2-nwe9", { $select: "count(*) as n", $where: where }, 60000),
    soqlStrict<{ latitude?: string; longitude?: string }>("erm2-nwe9", {
      $select: "latitude,longitude",
      $where: `${where} AND latitude IS NOT NULL`,
      $order: "created_date DESC",
      $limit: 50000,
    }, 60000),
  ]);
  const pts = rows
    .map((r) => [Number(Number(r.longitude).toFixed(5)), Number(Number(r.latitude).toFixed(5))])
    .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat) && lat !== 0);
  const count = Number(countRows[0]?.n) || pts.length;
  mkdirSync("public/data", { recursive: true });
  writeFileSync("public/data/citywide.json", JSON.stringify(pts));
  writeFileSync(
    "public/data/citywide-meta.json",
    JSON.stringify({ asOf: now.toISOString(), windowDays: WINDOW_DAYS, since, count, mapped: pts.length, source: "NYC 311 Service Requests (erm2-nwe9), complaint type HEAT/HOT WATER" }, null, 1),
  );
  console.log(`wrote ${pts.length} points, ${count} complaints since ${since} (NY time)`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
