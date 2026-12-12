import type { BuildingRecord, Complaint, Geo, Owner, PortfolioBuilding, ReportRow } from "../types";
import { freezeScore } from "../freeze-score";
import { datasetUrl, makeBbl, q, soql, socrataDate, splitBbl } from "./socrata";

type HpdComplaint = {
  complaint_id: string;
  problem_id: string;
  received_date: string;
  building_id?: string;
  house_number?: string;
  street_name?: string;
  borough?: string;
  apartment?: string;
  major_category?: string;
  problem_code?: string;
  complaint_status?: string;
  latitude?: string;
  longitude?: string;
};
type Violation = { violationid: string; buildingid?: string; class?: string; novdescription?: string; inspectiondate?: string; novissueddate?: string; currentstatus?: string };
type Litigation = { litigationid: string; buildingid?: string; casetype?: string; caseopendate?: string; casestatus?: string; respondent?: string };
type Registration = { registrationid: string; buildingid?: string; boroid: string; block: string; lot: string; housenumber?: string; streetname?: string; lastregistrationdate?: string };
type Contact = { registrationid: string; type: string; corporationname?: string; firstname?: string; lastname?: string; title?: string; businesshousenumber?: string; businessstreetname?: string; businessapartment?: string; businesscity?: string; businessstate?: string; businesszip?: string };

const DAY = 86400_000;

// Heat season containing date d starts Oct 1 of (month>=10 ? year : year-1).
function seasonStartYear(d: Date) {
  return d.getUTCMonth() >= 9 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
}
function inHeatSeason(d: Date) {
  const m = d.getUTCMonth();
  return m >= 9 || m <= 4;
}

function titleCase(s: string) {
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

export async function buildBuildingRecord(geo: Geo): Promise<BuildingRecord> {
  const bbl = geo.bbl;
  const { boro, block, lot } = splitBbl(bbl);
  const now = new Date();
  const curSeason = seasonStartYear(now);
  const fiveYearsAgo = socrataDate(new Date(Date.UTC(curSeason - 5, 9, 1)));

  const [hpdRows, violations, litigations, registrations] = await Promise.all([
    soql<HpdComplaint>("ygpa-z7cr", {
      $select: "complaint_id,problem_id,received_date,building_id,house_number,street_name,borough,apartment,major_category,problem_code,complaint_status,latitude,longitude",
      $where: `bbl=${q(bbl)} AND major_category='HEAT/HOT WATER' AND received_date > '${fiveYearsAgo}'`,
      $order: "received_date DESC",
      $limit: 10000,
    }, 10000),
    soql<Violation>("wvxf-dwi5", {
      $select: "violationid,buildingid,class,novdescription,inspectiondate,novissueddate,currentstatus",
      $where: `boroid=${q(boro)} AND block=${q(block)} AND lot=${q(lot)} AND violationstatus='Open' AND (upper(novdescription) like '%HEAT%' OR upper(novdescription) like '%HOT WATER%')`,
      $order: "novissueddate DESC",
      $limit: 1000,
    }),
    soql<Litigation>("59kj-x8nc", {
      $where: `bbl=${q(bbl)}`,
      $order: "caseopendate DESC",
      $limit: 200,
    }),
    soql<Registration>("tesw-yqqr", {
      $where: `boroid=${q(boro)} AND block=${q(block)} AND lot=${q(lot)}`,
      $order: "lastregistrationdate DESC",
      $limit: 5,
    }),
  ]);

  // Dedupe HPD problems into complaints (one complaint has many problem rows).
  const byComplaint = new Map<string, HpdComplaint>();
  for (const r of hpdRows) if (!byComplaint.has(r.complaint_id)) byComplaint.set(r.complaint_id, r);
  const complaints = [...byComplaint.values()];

  const t30 = now.getTime() - 30 * DAY;
  const seasonStart = Date.UTC(curSeason, 9, 1);
  const heatComplaints30d = complaints.filter((c) => new Date(c.received_date + "Z").getTime() > t30).length;
  const heatComplaintsSeason = complaints.filter((c) => new Date(c.received_date + "Z").getTime() >= seasonStart).length;
  const priorSeasons = new Set<number>();
  for (const c of complaints) {
    const d = new Date(c.received_date + "Z");
    if (!inHeatSeason(d)) continue;
    const s = seasonStartYear(d);
    if (s < curSeason && s >= curSeason - 5) priorSeasons.add(s);
  }
  const repeatSeasons = priorSeasons.size;
  const openHeatViolations = violations.length;
  const classC = violations.filter((v) => v.class === "C").length;
  const heatLit = litigations.filter((l) => /heat/i.test(l.casetype ?? "")).length;
  const openLit = litigations.filter((l) => l.casestatus && l.casestatus !== "CLOSED").length;

  const fs = freezeScore({ heatComplaints30d, heatComplaintsSeason, openHeatViolations, repeatSeasons, litigations: litigations.length });

  const buildingId = registrations[0]?.buildingid ?? hpdRows[0]?.building_id ?? violations[0]?.buildingid ?? litigations[0]?.buildingid;
  const hpdUrl = buildingId ? `https://hpdonline.nyc.gov/hpdonline/building/${buildingId}` : undefined;
  const ds = (id: string, where: string) => `https://data.cityofnewyork.us/resource/${id}.json?$where=${encodeURIComponent(where)}`;

  // Owner from registration contacts.
  const regId = registrations[0]?.registrationid;
  const contacts = regId ? await soql<Contact>("feu5-w2e2", { registrationid: regId, $limit: 50 }) : [];
  const corp = contacts.find((c) => c.type === "CorporateOwner" && c.corporationname);
  const indiv = contacts.find((c) => c.type === "IndividualOwner");
  const officer = contacts.find((c) => c.type === "HeadOfficer");
  const agent = contacts.find((c) => c.type === "Agent");
  const ownerContact = corp ?? indiv ?? officer;
  let owner: Owner | undefined;
  if (ownerContact) {
    const name = ownerContact.corporationname ?? `${ownerContact.firstname ?? ""} ${ownerContact.lastname ?? ""}`.trim();
    const addr = [
      [ownerContact.businesshousenumber, ownerContact.businessstreetname].filter(Boolean).join(" "),
      ownerContact.businessapartment,
      ownerContact.businesscity,
      [ownerContact.businessstate, ownerContact.businesszip].filter(Boolean).join(" "),
    ].filter(Boolean).join(", ");
    owner = {
      name,
      businessAddress: addr || undefined,
      registrationId: regId,
      url: hpdUrl ?? ds("feu5-w2e2", `registrationid='${regId}'`),
      headOfficer: officer ? titleCase(`${officer.firstname ?? ""} ${officer.lastname ?? ""}`.trim()) : undefined,
      agent: agent ? titleCase([agent.firstname, agent.lastname].filter(Boolean).join(" ") || agent.corporationname || "") : undefined,
    };
  }

  // Portfolio: other buildings registered to the same corporate owner name.
  let portfolio: PortfolioBuilding[] | undefined;
  if (corp?.corporationname) portfolio = await getPortfolio(corp.corporationname, bbl);

  const recentComplaints: Complaint[] = complaints.slice(0, 20).map((c) => ({
    id: `HPD-${c.complaint_id}`,
    source: "HPD",
    date: c.received_date,
    lat: Number(c.latitude) || geo.lat,
    lng: Number(c.longitude) || geo.lng,
    bbl,
    address: [c.house_number, c.street_name, c.apartment ? `Apt ${c.apartment}` : ""].filter(Boolean).join(" "),
    status: c.complaint_status,
  }));

  const rows: ReportRow[] = [];
  const cityRow = (id: string, label: string, value: string, sourceName: string, url: string, detail?: string, date?: string): ReportRow => ({
    id, kind: "city", label, value, sourceName, url, detail, date, lane: "dossier",
  });
  const hpdComplaintsUrl = hpdUrl ?? ds("ygpa-z7cr", `bbl='${bbl}' AND major_category='HEAT/HOT WATER'`);
  rows.push(cityRow("heat-30d", "Heat complaints, last 30 days", String(heatComplaints30d), "HPD Complaints", hpdComplaintsUrl,
    "Distinct HPD heat/hot water complaints filed for this building", complaints[0]?.received_date));
  rows.push(cityRow("heat-season", `Heat complaints since Oct 1, ${curSeason}`, String(heatComplaintsSeason), "HPD Complaints", hpdComplaintsUrl));
  rows.push(cityRow("repeat-seasons", "Prior winters with heat complaints (last 5)", `${repeatSeasons} of 5`, "HPD Complaints",
    ds("ygpa-z7cr", `bbl='${bbl}' AND major_category='HEAT/HOT WATER'`)));
  rows.push(cityRow("open-heat-violations", "Open heat / hot water violations", String(openHeatViolations), "HPD Violations",
    hpdUrl ?? ds("wvxf-dwi5", `boroid='${boro}' AND block='${block}' AND lot='${lot}' AND violationstatus='Open'`),
    classC ? `${classC} class C (immediately hazardous)` : undefined, violations[0]?.novissueddate));
  rows.push(cityRow("litigations", "HPD housing court cases", String(litigations.length), "HPD Litigations",
    ds("59kj-x8nc", `bbl='${bbl}'`),
    [heatLit ? `${heatLit} heat/hot water cases` : "", openLit ? `${openLit} open/pending` : ""].filter(Boolean).join(", ") || undefined,
    litigations[0]?.caseopendate));
  if (owner) {
    rows.push(cityRow("owner", "Registered owner", owner.name, "HPD Registration Contacts",
      ds("feu5-w2e2", `registrationid='${regId}'`),
      [owner.headOfficer ? `Head officer: ${owner.headOfficer}` : "", owner.businessAddress ?? ""].filter(Boolean).join(" · ") || undefined,
      registrations[0]?.lastregistrationdate));
  }
  if (portfolio && portfolio.length) {
    rows.push(cityRow("portfolio", "Other buildings, same owner name", String(portfolio.length), "HPD Registrations",
      ds("feu5-w2e2", `corporationname=${q(corp!.corporationname!)}`),
      `${portfolio.reduce((s, p) => s + p.heatComplaints30d, 0)} heat complaints in 30 days across them`));
  }
  rows.push(cityRow("freeze-score", "Freeze Score", `${fs.score}/100`, "No Heat NYC (computed from HPD data)", hpdUrl ?? datasetUrl("ygpa-z7cr"),
    "Weighted from 30-day and season complaints, open heat violations, repeat winters, court cases"));

  return {
    geo,
    heatComplaints30d,
    heatComplaintsSeason,
    openHeatViolations,
    litigations: litigations.length,
    repeatSeasons,
    freezeScore: fs.score,
    freezeInputs: fs.inputs,
    owner,
    portfolio,
    recentComplaints,
    rows,
    hpdBuildingId: buildingId,
    hpdUrl,
  };
}

async function getPortfolio(corporationName: string, excludeBbl: string): Promise<PortfolioBuilding[]> {
  const contacts = await soql<Contact>("feu5-w2e2", {
    $select: "registrationid",
    $where: `corporationname=${q(corporationName)} AND type='CorporateOwner'`,
    $limit: 100,
  });
  const regIds = [...new Set(contacts.map((c) => c.registrationid))].slice(0, 60);
  if (!regIds.length) return [];
  const regs = await soql<Registration>("tesw-yqqr", {
    $where: `registrationid in (${regIds.map(q).join(",")})`,
    $limit: 100,
  });
  const bldgs = new Map<string, PortfolioBuilding>();
  for (const r of regs) {
    const b = makeBbl(r.boroid, r.block, r.lot);
    if (b === excludeBbl || bldgs.has(b)) continue;
    bldgs.set(b, { bbl: b, address: titleCase(`${r.housenumber ?? ""} ${r.streetname ?? ""}`.trim()), heatComplaints30d: 0 });
  }
  const list = [...bldgs.values()].slice(0, 15);
  if (!list.length) return [];
  const since = socrataDate(new Date(Date.now() - 30 * DAY));
  const counts = await soql<{ bbl: string; n: string; lat: string; lng: string }>("ygpa-z7cr", {
    $select: "bbl,count(distinct complaint_id) as n,max(latitude) as lat,max(longitude) as lng",
    $where: `bbl in (${list.map((p) => q(p.bbl)).join(",")}) AND major_category='HEAT/HOT WATER' AND received_date > '${since}'`,
    $group: "bbl",
    $limit: 100,
  });
  for (const c of counts) {
    const p = bldgs.get(c.bbl);
    if (!p) continue;
    p.heatComplaints30d = Number(c.n) || 0;
    if (Number(c.lat)) { p.lat = Number(c.lat); p.lng = Number(c.lng); }
  }
  return list.sort((a, b) => b.heatComplaints30d - a.heatComplaints30d);
}
