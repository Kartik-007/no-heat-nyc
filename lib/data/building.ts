import type { BuildingRecord, Complaint, Geo, Owner, PortfolioBuilding, ReportRow } from "../types";
import { freezeScore } from "../freeze-score";
import { complaintSource } from "../complaint-source";
import { complaintDetail, leadCount, portfolioDetail } from "../complaint-count";
import { datasetUrl, makeBbl, q, soqlStrict, splitBbl } from "./socrata";
import { floatingYM, nyMidnightDaysAgo, nySeasonStartYear } from "./time";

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
  problem_duplicate_flag?: string;
  latitude?: string;
  longitude?: string;
};
type Violation = { violationid: string; buildingid?: string; class?: string; ordernumber?: string; novdescription?: string; inspectiondate?: string; novissueddate?: string; currentstatus?: string };
type Litigation = { litigationid: string; buildingid?: string; casetype?: string; caseopendate?: string; casestatus?: string; respondent?: string };
type Registration = { registrationid: string; buildingid?: string; boroid: string; block: string; lot: string; housenumber?: string; streetname?: string; lastregistrationdate?: string; registrationenddate?: string };
type Contact = { registrationid: string; type: string; corporationname?: string; firstname?: string; middleinitial?: string; lastname?: string; title?: string; businesshousenumber?: string; businessstreetname?: string; businessapartment?: string; businesscity?: string; businessstate?: string; businesszip?: string };
type HpdBuilding = { buildingid?: string; managementprogram?: string; legalclassa?: string };

// Time budget for the whole record. The agent's outer timeout (lib/agent/run.ts) is a few seconds longer, so a slow
// dataset turns into its own "Unavailable" row instead of the whole report card disappearing.
export const BUILDING_BUDGET_MS = 17000;
const ATTEMPT_MS = 6000; // per attempt for the five main queries (two attempts max, bounded by the budget)

// Order-number sets and the "other heating violation" rule live in building-constants.ts (shared with the About sheet).
export { HEAT_ORDERS, HOT_WATER_ORDERS, isOtherHeatingViolation } from "./building-constants";
import { HEAT_ORDERS, HOT_WATER_ORDERS, isOtherHeatingViolation } from "./building-constants";

// Apartment values HPD uses for complaints about the whole building.
const BUILDING_WIDE = /^(BLDG|BLD|BUILD|BUILDI|BUILDIN|BUILDING|ENTIRE|PUBLIC)/i;

// Heat season of a floating New York timestamp: Oct 1 - May 31; the season starting Oct 1 of year Y is "season Y".
function seasonOf(ts: string): number | null {
  const { y, m } = floatingYM(ts);
  if (m >= 10) return y;
  if (m <= 5) return y - 1;
  return null;
}

function titleCase(s: string) {
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function fmtDay(iso?: string) {
  const t = iso ? Date.parse(iso.length === 23 || iso.length === 19 ? iso + "Z" : iso) : NaN;
  return Number.isNaN(t) ? iso ?? "" : new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

type Settled<T> = { ok: true; rows: T[] } | { ok: false; rows: T[] };
const settle = <T,>(p: Promise<T[]>): Promise<Settled<T>> => p.then((rows) => ({ ok: true as const, rows }), () => ({ ok: false as const, rows: [] as T[] }));

const UNAVAILABLE = "Unavailable";
const UNAVAILABLE_DETAIL = "The city's data service didn't respond. Try again in a minute.";

function complaintStats(list: HpdComplaint[][]) {
  // list = problem rows grouped by complaint
  const total = list.length;
  const nonDup = list.filter((rows) => rows.some((r) => (r.problem_duplicate_flag ?? "").toUpperCase() === "N")).length;
  const apts = new Set<string>();
  let buildingWide = false;
  for (const rows of list) {
    const a = (rows[0].apartment ?? "").trim().toUpperCase();
    if (!a) continue;
    if (BUILDING_WIDE.test(a)) buildingWide = true;
    else apts.add(a);
  }
  return { total, nonDup, apartments: apts.size, buildingWide };
}

export function complaintRowDetail(st: { total: number; nonDup: number; apartments: number; buildingWide: boolean }) {
  return complaintDetail(st.total, st.nonDup, complaintSource(st.apartments, st.buildingWide));
}

export async function buildBuildingRecord(geo: Geo): Promise<BuildingRecord> {
  const bbl = geo.bbl;
  const { boro, block, lot } = splitBbl(bbl);
  const now = new Date();
  const deadline = Date.now() + BUILDING_BUDGET_MS;
  const curSeason = nySeasonStartYear(now);
  const fiveYearsAgo = `${curSeason - 5}-10-01T00:00:00`;
  // "Last 30 days" = since midnight New York time 30 days ago (stable through the day, DST-safe).
  const since30 = nyMidnightDaysAgo(30, now);
  const seasonStart = `${curSeason}-10-01T00:00:00`;

  const [cq, vq, lq, rq, bq] = await Promise.all([
    settle(soqlStrict<HpdComplaint>("ygpa-z7cr", {
      $select: "complaint_id,problem_id,received_date,building_id,house_number,street_name,borough,apartment,major_category,problem_code,complaint_status,problem_duplicate_flag,latitude,longitude",
      $where: `bbl=${q(bbl)} AND major_category='HEAT/HOT WATER' AND received_date > '${fiveYearsAgo}'`,
      $order: "received_date DESC",
      $limit: 20000,
    }, ATTEMPT_MS, deadline)),
    settle(soqlStrict<Violation>("wvxf-dwi5", {
      $select: "violationid,buildingid,class,ordernumber,novdescription,inspectiondate,novissueddate,currentstatus",
      $where: `boroid=${q(boro)} AND block=${q(block)} AND lot=${q(lot)} AND violationstatus='Open' AND (ordernumber in (${[...HEAT_ORDERS, ...HOT_WATER_ORDERS].map(q).join(",")}) OR ${["27-2029", "27-2030", "27-2031", "27-2032", "27-2033"].map((x) => `novdescription like '%${x}%'`).join(" OR ")} OR (novdescription like '%27-2024%' AND upper(novdescription) like '%HOT WATER%'))`,
      $order: "novissueddate DESC",
      $limit: 5000,
    }, ATTEMPT_MS, deadline)),
    settle(soqlStrict<Litigation>("59kj-x8nc", {
      $where: `bbl=${q(bbl)}`,
      $order: "caseopendate DESC",
      $limit: 200,
    }, ATTEMPT_MS, deadline)),
    settle(soqlStrict<Registration>("tesw-yqqr", {
      $where: `boroid=${q(boro)} AND block=${q(block)} AND lot=${q(lot)}`,
      $order: "lastregistrationdate DESC",
      $limit: 5,
    }, ATTEMPT_MS, deadline)),
    settle(soqlStrict<HpdBuilding>("kj4p-ruqc", {
      $select: "buildingid,managementprogram,legalclassa",
      $where: `boroid=${q(boro)} AND block=${q(block)} AND lot=${q(lot)}`,
      $limit: 200,
    }, ATTEMPT_MS, deadline)),
  ]);
  const hpdRows = cq.rows, violations = vq.rows, litigations = lq.rows, registrations = rq.rows;
  const unavailable: NonNullable<BuildingRecord["unavailable"]> = [];
  if (!cq.ok) unavailable.push("complaints");
  if (!vq.ok) unavailable.push("violations");
  if (!lq.ok) unavailable.push("litigations");
  if (!bq.ok) unavailable.push("buildings");

  // NYCHA flag and apartment count for the lot.
  const nycha = bq.rows.some((b) => (b.managementprogram ?? "").toUpperCase() === "NYCHA") || undefined;
  const unitsSum = bq.rows.reduce((a, b) => a + (Number(b.legalclassa) || 0), 0);
  const units = unitsSum > 0 ? unitsSum : undefined;

  // Group HPD problem rows into complaints (one complaint has many problem rows).
  const byComplaint = new Map<string, HpdComplaint[]>();
  for (const r of hpdRows) {
    const g = byComplaint.get(r.complaint_id);
    if (g) g.push(r);
    else byComplaint.set(r.complaint_id, [r]);
  }
  const grouped = [...byComplaint.values()];
  const complaints = grouped.map((g) => g[0]);

  // received_date is floating New York time; compare as strings against floating New York boundaries.
  const st30 = complaintStats(grouped.filter((g) => g[0].received_date >= since30));
  const stSeason = complaintStats(grouped.filter((g) => g[0].received_date >= seasonStart));
  const heatComplaints30d = st30.total;
  const heatComplaintsSeason = stSeason.total;
  const priorSeasons = new Set<number>();
  for (const c of complaints) {
    const s = seasonOf(c.received_date);
    if (s != null && s < curSeason && s >= curSeason - 5) priorSeasons.add(s);
  }
  const repeatSeasons = priorSeasons.size;

  const heatOnly = violations.filter((v) => HEAT_ORDERS.includes(v.ordernumber ?? ""));
  const hotWater = violations.filter((v) => HOT_WATER_ORDERS.includes(v.ordernumber ?? ""));
  const strict = [...heatOnly, ...hotWater];
  const otherHeating = violations.filter(isOtherHeatingViolation).length;
  const openHeatViolations = strict.length;
  const classC = strict.filter((v) => v.class === "C").length;
  const heatLit = litigations.filter((l) => /heat/i.test(l.casetype ?? "")).length;
  const openLit = litigations.filter((l) => l.casestatus && l.casestatus !== "CLOSED").length;

  // Complaint inputs use the non-duplicate counts.
  const fs = freezeScore({ heatComplaints30d: st30.nonDup, heatComplaintsSeason: stSeason.nonDup, openHeatViolations, repeatSeasons, litigations: litigations.length });
  // No number unless every scored input and the NYCHA check came back: a missing section is not zero.
  const scoreShown = !nycha && cq.ok && vq.ok && lq.ok && bq.ok;

  const buildingId = registrations[0]?.buildingid ?? hpdRows[0]?.building_id ?? violations[0]?.buildingid ?? litigations[0]?.buildingid ?? bq.rows[0]?.buildingid;
  const hpdUrl = buildingId ? `https://hpdonline.nyc.gov/hpdonline/building/${buildingId}` : undefined;
  const ds = (id: string, where: string) => `https://data.cityofnewyork.us/resource/${id}.json?$where=${encodeURIComponent(where)}`;

  // Owner from registration contacts (self-reported to HPD by the owner).
  const reg = registrations[0];
  const regId = reg?.registrationid;
  let contactsOk = rq.ok;
  let contacts: Contact[] = [];
  if (regId) {
    const cr = await settle(soqlStrict<Contact>("feu5-w2e2", { registrationid: regId, $limit: 50 }, ATTEMPT_MS, deadline));
    contactsOk = contactsOk && cr.ok;
    contacts = cr.rows;
  }
  if (!contactsOk) unavailable.push("registration");
  const personName = (c: Contact) => titleCase([c.firstname, c.middleinitial, c.lastname].filter(Boolean).join(" "));
  const corp = contacts.find((c) => c.type === "CorporateOwner" && c.corporationname);
  const indiv = contacts.find((c) => c.type === "IndividualOwner");
  const officer = contacts.find((c) => c.type === "HeadOfficer");
  const agent = contacts.find((c) => c.type === "Agent");
  const ownerContact = corp ?? indiv ?? officer;
  const registrationUrl = regId ? ds("feu5-w2e2", `registrationid='${regId}'`) : undefined;
  let owner: Owner | undefined;
  if (ownerContact) {
    const name = ownerContact.corporationname ?? personName(ownerContact);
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
      url: hpdUrl ?? registrationUrl,
      headOfficer: officer ? personName(officer) : undefined,
      agent: agent ? titleCase([agent.firstname, agent.lastname].filter(Boolean).join(" ") || agent.corporationname || "") : undefined,
      contacts: contacts
        .map((c) => ({ type: c.type, name: c.corporationname && !c.firstname ? c.corporationname : personName(c) || c.corporationname || "", title: c.title ? titleCase(c.title) : undefined }))
        .filter((c) => c.name),
      registrationEndDate: reg?.registrationenddate,
      registrationUrl,
    };
  }

  // Portfolio: other buildings registered to the same corporate owner name.
  let portfolio: PortfolioBuilding[] | undefined;
  let portfolioCapped = false;
  let portfolioUnavailable = false;
  if (corp?.corporationname) {
    try {
      const pf = await getPortfolio(corp.corporationname, bbl, since30, deadline);
      portfolio = pf.list;
      portfolioCapped = pf.capped;
    } catch {
      portfolioUnavailable = true;
    }
  }
  const lotNote = bq.rows.length > 1 ? `across all ${bq.rows.length} buildings on this tax lot` : "";

  // Not used by the app, and HPD complaint records carry apartment numbers: never sent or recorded.
  const recentComplaints: Complaint[] = [];

  const rows: ReportRow[] = [];
  const cityRow = (id: string, label: string, value: string, sourceName: string, url: string, detail?: string, date?: string): ReportRow => ({
    id, kind: "city", label, value, sourceName, url, detail, date, lane: "dossier",
  });
  const hpdComplaintsUrl = hpdUrl ?? ds("ygpa-z7cr", `bbl='${bbl}' AND major_category='HEAT/HOT WATER'`);
  const withLot = (...parts: (string | undefined)[]) => [...parts, lotNote].filter(Boolean).join(" · ") || undefined;
  if (cq.ok) {
    rows.push(cityRow("heat-30d", "Heat / hot water complaints to HPD, last 30 days", String(leadCount(heatComplaints30d, st30.nonDup)), "HPD Complaints", hpdComplaintsUrl,
      withLot(heatComplaints30d ? complaintRowDetail(st30) : undefined), complaints[0]?.received_date));
    rows.push(cityRow("heat-season", `Heat / hot water complaints to HPD since Oct 1, ${curSeason}`, String(leadCount(heatComplaintsSeason, stSeason.nonDup)), "HPD Complaints", hpdComplaintsUrl,
      withLot(heatComplaintsSeason ? complaintRowDetail(stSeason) : undefined)));
    rows.push(cityRow("repeat-seasons", "Prior winters with heat / hot water complaints (last 5)", `${repeatSeasons} of 5`, "HPD Complaints",
      ds("ygpa-z7cr", `bbl='${bbl}' AND major_category='HEAT/HOT WATER'`)));
  } else {
    rows.push(cityRow("heat-30d", "Heat / hot water complaints to HPD, last 30 days", UNAVAILABLE, "HPD Complaints", hpdComplaintsUrl, UNAVAILABLE_DETAIL));
    rows.push(cityRow("heat-season", `Heat / hot water complaints to HPD since Oct 1, ${curSeason}`, UNAVAILABLE, "HPD Complaints", hpdComplaintsUrl, UNAVAILABLE_DETAIL));
    rows.push(cityRow("repeat-seasons", "Prior winters with heat / hot water complaints (last 5)", UNAVAILABLE, "HPD Complaints",
      ds("ygpa-z7cr", `bbl='${bbl}' AND major_category='HEAT/HOT WATER'`), UNAVAILABLE_DETAIL));
  }
  const violationsUrl = hpdUrl ?? ds("wvxf-dwi5", `boroid='${boro}' AND block='${block}' AND lot='${lot}' AND violationstatus='Open'`);
  if (vq.ok) {
    const split = openHeatViolations
      ? `${heatOnly.length} heat (§27-2028, 2029, 2032) · ${hotWater.length} hot water (§27-2031)${classC ? ` · ${classC} class C (immediately hazardous)` : ""}`
      : "";
    const other = otherHeating ? `plus ${otherHeating} other heating / hot water system violation${otherHeating === 1 ? "" : "s"} (boiler access, notices, heat sensors, fixtures)` : "";
    rows.push(cityRow("open-heat-violations", "Open heat / hot water violations", String(openHeatViolations), "HPD Violations", violationsUrl,
      withLot(split, other), strict[0]?.novissueddate));
  } else {
    rows.push(cityRow("open-heat-violations", "Open heat / hot water violations", UNAVAILABLE, "HPD Violations", violationsUrl, UNAVAILABLE_DETAIL));
  }
  if (lq.ok) {
    rows.push(cityRow("litigations", "HPD housing court cases", String(litigations.length), "HPD Litigations",
      ds("59kj-x8nc", `bbl='${bbl}'`),
      [heatLit ? `${heatLit} heat/hot water case${heatLit === 1 ? "" : "s"}` : "", openLit ? `${openLit} open/pending` : ""].filter(Boolean).join(", ") || undefined,
      litigations[0]?.caseopendate));
  } else {
    rows.push(cityRow("litigations", "HPD housing court cases", UNAVAILABLE, "HPD Litigations", ds("59kj-x8nc", `bbl='${bbl}'`), UNAVAILABLE_DETAIL));
  }
  if (owner) {
    const end = reg?.registrationenddate;
    const expired = end && Date.parse(end + (end.endsWith("Z") ? "" : "Z")) < now.getTime() ? `Registration expired ${fmtDay(end)}` : "";
    rows.push(cityRow("owner", "Owner on HPD registration", owner.name, "HPD Registration Contacts", registrationUrl!,
      [owner.headOfficer ? `Head officer: ${owner.headOfficer}` : "", expired, "Self-reported to HPD by the owner."].filter(Boolean).join(" · "),
      reg?.lastregistrationdate));
  } else if (!contactsOk) {
    rows.push(cityRow("owner", "Owner on HPD registration", UNAVAILABLE, "HPD Registration Contacts", registrationUrl ?? datasetUrl("tesw-yqqr"), UNAVAILABLE_DETAIL));
  } else if (!bq.ok) {
    rows.push(cityRow("owner", "Owner on HPD registration", "Couldn't confirm", "HPD Registrations",
      ds("tesw-yqqr", `boroid='${boro}' AND block='${block}' AND lot='${lot}'`),
      "No HPD owner registration came back for this tax lot, but the city's buildings data didn't load, so we couldn't check whether this is NYCHA public housing (which doesn't register) or whether a registration is required."));
  } else {
    rows.push(cityRow("owner", "Owner on HPD registration", "None found", "HPD Registrations",
      ds("tesw-yqqr", `boroid='${boro}' AND block='${block}' AND lot='${lot}'`),
      nycha
        ? "NYCHA public housing is owned by the New York City Housing Authority, which does not file HPD owner registrations."
        : "HPD has no owner registration on file for this tax lot. Owners must register buildings with 3 or more apartments, and smaller homes where the owner doesn't live, every year."));
  }
  const portfolioUrl = corp?.corporationname ? ds("feu5-w2e2", `corporationname=${q(corp.corporationname)}`) : "";
  if (portfolioUnavailable) {
    rows.push(cityRow("portfolio", "Other buildings, same owner name", UNAVAILABLE, "HPD Registrations", portfolioUrl, UNAVAILABLE_DETAIL));
  } else if (portfolio && portfolio.length) {
    rows.push(cityRow("portfolio", "Other buildings, same owner name", portfolioCapped ? `at least ${portfolio.length}` : String(portfolio.length), "HPD Registrations",
      portfolioUrl,
      portfolioDetail(portfolio, !!portfolioCapped)));
  }
  if (scoreShown) {
    rows.push(cityRow("freeze-score", "Freeze Score", `${fs.score}/100`, "No Heat NYC (computed from HPD data)", hpdUrl ?? datasetUrl("ygpa-z7cr"),
      "Computed by No Heat NYC from the city records above; complaint inputs use the non-duplicate counts. Not an official city rating."));
  } else {
    rows.push(cityRow("freeze-score", "Freeze Score", "Not scored", "No Heat NYC", hpdUrl ?? datasetUrl("ygpa-z7cr"),
      nycha ? "NYCHA heat complaints are not in HPD data, so a score would look falsely low."
        : !bq.ok ? "We couldn't check whether this is NYCHA public housing, so no score is shown."
        : "Some city data didn't load, so no score is shown."));
  }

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
    heatComplaints30dNonDup: cq.ok ? st30.nonDup : undefined,
    heatComplaintsSeasonNonDup: cq.ok ? stSeason.nonDup : undefined,
    complaintApartments30d: cq.ok ? st30.apartments : undefined,
    complaintBuildingWide30d: cq.ok ? st30.buildingWide : undefined,
    complaintApartmentsSeason: cq.ok ? stSeason.apartments : undefined,
    complaintBuildingWideSeason: cq.ok ? stSeason.buildingWide : undefined,
    openHeatOnlyViolations: vq.ok ? heatOnly.length : undefined,
    openHotWaterViolations: vq.ok ? hotWater.length : undefined,
    openHeatViolationsClassC: vq.ok ? classC : undefined,
    otherHeatingViolations: vq.ok ? otherHeating : undefined,
    nycha,
    units,
    lotBuildings: bq.rows.length || undefined,
    unavailable: unavailable.length ? unavailable : undefined,
    portfolioCapped: portfolioCapped || undefined,
    portfolioUnavailable: portfolioUnavailable || undefined,
    registrationNone: !owner && contactsOk && bq.ok ? true : undefined,
  };
}

// Other buildings whose HPD registration names the same corporate owner. Throws if any lookup fails, so the row can
// say "Unavailable" instead of showing a silently short list. capped = a limit was hit, so the count is "at least".
const PORTFOLIO_MAX = 15;
async function getPortfolio(corporationName: string, excludeBbl: string, since30: string, deadline: number): Promise<{ list: PortfolioBuilding[]; capped: boolean }> {
  const attempt = 4000;
  const contacts = await soqlStrict<Contact>("feu5-w2e2", {
    $select: "registrationid",
    $where: `corporationname=${q(corporationName)} AND type='CorporateOwner'`,
    $limit: 100,
  }, attempt, deadline);
  const allIds = [...new Set(contacts.map((c) => c.registrationid))];
  const regIds = allIds.slice(0, 60);
  let capped = contacts.length >= 100 || allIds.length > regIds.length;
  if (!regIds.length) return { list: [], capped };
  const regs = await soqlStrict<Registration>("tesw-yqqr", {
    $where: `registrationid in (${regIds.map(q).join(",")})`,
    $limit: 100,
  }, attempt, deadline);
  if (regs.length >= 100) capped = true;
  const bldgs = new Map<string, PortfolioBuilding>();
  for (const r of regs) {
    const b = makeBbl(r.boroid, r.block, r.lot);
    if (b === excludeBbl || bldgs.has(b)) continue;
    bldgs.set(b, { bbl: b, address: titleCase(`${r.housenumber ?? ""} ${r.streetname ?? ""}`.trim()), heatComplaints30d: 0 });
  }
  if (bldgs.size > PORTFOLIO_MAX) capped = true;
  const list = [...bldgs.values()].slice(0, PORTFOLIO_MAX);
  if (!list.length) return { list: [], capped };
  for (const p of list) p.heatComplaints30dNonDup = 0; // no row in the answer: no complaints
  const counts = await soqlStrict<{ bbl: string; n: string; nd?: string; lat: string; lng: string }>("ygpa-z7cr", {
    // nd: complaints with at least one problem row HPD did not flag as a duplicate (the rule complaintStats uses).
    $select: "bbl,count(distinct complaint_id) as n,count(distinct case(upper(problem_duplicate_flag)='N', complaint_id)) as nd,max(latitude) as lat,max(longitude) as lng",
    $where: `bbl in (${list.map((p) => q(p.bbl)).join(",")}) AND major_category='HEAT/HOT WATER' AND received_date >= '${since30}'`,
    $group: "bbl",
    $limit: 100,
  }, attempt, deadline);
  for (const c of counts) {
    const p = bldgs.get(c.bbl);
    if (!p) continue;
    p.heatComplaints30d = Number(c.n) || 0;
    const nd = Number(c.nd);
    p.heatComplaints30dNonDup = Number.isFinite(nd) && c.nd != null ? nd : undefined;
    if (Number(c.lat)) { p.lat = Number(c.lat); p.lng = Number(c.lng); }
  }
  const lead = (p: PortfolioBuilding) => p.heatComplaints30dNonDup ?? p.heatComplaints30d;
  return { list: list.sort((a, b) => lead(b) - lead(a) || b.heatComplaints30d - a.heatComplaints30d), capped };
}
