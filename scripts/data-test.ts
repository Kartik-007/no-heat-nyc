// npx tsx --env-file=.env scripts/data-test.ts ["address"]
import { geocode, getBuilding, getNearbyComplaints, getWarmPlaces, getWeather } from "../lib/data";

async function main() {
  const addr = process.argv[2] ?? "1520 Grand Concourse, Bronx";
  let t = Date.now();
  const geo = await geocode(addr);
  console.log("geo", geo, `${Date.now() - t}ms`);
  t = Date.now();
  const [b, nearby, weather, warm] = await Promise.all([
    getBuilding(geo),
    getNearbyComplaints(geo.lat, geo.lng, 7),
    getWeather(geo.lat, geo.lng),
    getWarmPlaces(geo.lat, geo.lng, 3),
  ]);
  console.log(`parallel fetch ${Date.now() - t}ms`);
  const { rows, recentComplaints, portfolio, ...rest } = b;
  console.log("building", JSON.stringify(rest, null, 1));
  console.table(rows.map((r) => ({ label: r.label, value: r.value, detail: r.detail?.slice(0, 50), url: r.url.slice(0, 70) })));
  console.log("recent", recentComplaints.slice(0, 3));
  console.log("portfolio", portfolio?.slice(0, 5), "count", portfolio?.length);
  console.log("nearby 7d", nearby.length, nearby[0]);
  console.log("weather", weather);
  console.log("warm", warm);
}
main().catch((e) => { console.error(e); process.exit(1); });
