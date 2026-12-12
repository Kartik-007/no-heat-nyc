import { geocode, getBuilding } from "../lib/data";
const addrs = process.argv.slice(2);
(async () => {
  for (const a of addrs) {
    const g = await geocode(a);
    const b = await getBuilding(g);
    console.log(JSON.stringify({ a, bbl: g.bbl, label: g.label, c30: b.heatComplaints30d, season: b.heatComplaintsSeason, viol: b.openHeatViolations, lit: b.litigations, rep: b.repeatSeasons, score: b.freezeScore, owner: b.owner?.name, officer: b.owner?.headOfficer, portfolio: b.portfolio?.length, pHeat: b.portfolio?.reduce((s, p) => s + p.heatComplaints30d, 0) }));
  }
})();
