// Citywide map dots: the last 7 days of 311 heat/hot water complaints citywide, as [lng, lat] rounded to 5 decimals.
// Used by GET /api/citywide (cached on the server) and by scripts/data-citywide.ts (writes the committed fallback
// files public/data/citywide.json and citywide-meta.json). Free NYC Open Data only.
import { soqlStrict } from "./socrata";

export const CITYWIDE_WINDOW_DAYS = 7;
export const CITYWIDE_SOURCE = "NYC 311 Service Requests (erm2-nwe9), complaint type HEAT/HOT WATER";

export type Citywide = {
  points: [number, number][];
  count: number; // complaints in the window (including ones without coordinates)
  windowDays: number;
  since: string; // window start, New York floating time
  asOf: string; // when this was fetched (ISO)
};

// 311 created_date is a floating New York local timestamp, so the window is computed in New York time.
export function nyFloating(d: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

/**
 * Query NYC Open Data for the citywide dots. Throws (SocrataError) if the city doesn't answer in time.
 * `timeoutMs` bounds each attempt (one retry); `deadline` (epoch ms), if given, bounds both attempts together.
 */
export async function fetchCitywide(timeoutMs = 60000, deadline?: number, now = new Date()): Promise<Citywide> {
  const since = nyFloating(new Date(now.getTime() - CITYWIDE_WINDOW_DAYS * 86400_000));
  const where = `upper(complaint_type)='HEAT/HOT WATER' AND created_date > '${since}'`;
  const [countRows, rows] = await Promise.all([
    soqlStrict<{ n: string }>("erm2-nwe9", { $select: "count(*) as n", $where: where }, timeoutMs, deadline),
    soqlStrict<{ latitude?: string; longitude?: string }>("erm2-nwe9", {
      $select: "latitude,longitude",
      $where: `${where} AND latitude IS NOT NULL`,
      $order: "created_date DESC",
      $limit: 50000,
    }, timeoutMs, deadline),
  ]);
  const points = rows
    .map((r) => [Number(Number(r.longitude).toFixed(5)), Number(Number(r.latitude).toFixed(5))] as [number, number])
    .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat) && lat !== 0);
  const count = Number(countRows[0]?.n) || points.length;
  return { points, count, windowDays: CITYWIDE_WINDOW_DAYS, since, asOf: now.toISOString() };
}
