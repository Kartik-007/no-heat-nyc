// Saves hero snapshots: npx tsx --env-file=.env scripts/data-hero.ts ["address"]
import { writeFileSync, mkdirSync } from "node:fs";
import { geocode, getBuilding, getNearbyComplaints } from "../lib/data";
(async () => {
  const addr = process.argv[2] ?? "2265 Olinville Avenue, Bronx";
  const geo = await geocode(addr);
  const [b, nearby] = await Promise.all([getBuilding(geo), getNearbyComplaints(geo.lat, geo.lng, 30)]);
  mkdirSync("public/data", { recursive: true });
  writeFileSync("public/data/hero-building.json", JSON.stringify(b, null, 1));
  writeFileSync("public/data/hero-nearby.json", JSON.stringify({ complaints: nearby }));
  console.log(geo.label, geo.bbl, { c30: b.heatComplaints30d, season: b.heatComplaintsSeason, viol: b.openHeatViolations, lit: b.litigations, rep: b.repeatSeasons, score: b.freezeScore, owner: b.owner, rows: b.rows.length, recent: b.recentComplaints.length, nearby30d: nearby.length });
})();
