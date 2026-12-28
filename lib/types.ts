// Shared contracts. Owned by the lead. Builders may ADD optional fields only; never rename or remove.

export type Geo = {
  label: string; // normalized address, e.g. "1520 GRAND CONCOURSE, Bronx, NY"
  lat: number;
  lng: number;
  bbl: string; // 10-digit borough-block-lot
  bin?: string;
  borough: string;
};

export type Complaint = {
  id: string;
  source: "311" | "HPD";
  date: string; // ISO
  lat: number;
  lng: number;
  bbl?: string;
  address?: string;
  status?: string;
};

export type Weather = { outdoorF: number; observedAt: string; source: string };

export type HeatVerdict = {
  inSeason: boolean; // Oct 1 - May 31
  period: "day" | "night"; // day = 6am-10pm NYC time
  required: boolean; // is heat legally required right now
  minIndoorF: number | null; // required indoor minimum, null if not required
  outdoorF: number;
  nowNYC: string; // e.g. "Sat 1:42 PM"
  reason: string; // one plain sentence
  indoorF?: number;
  violation?: boolean; // only when indoorF given
};

export type LaneId = "dossier" | "news" | "tenants" | "warm" | "entity";

export type ReportRow = {
  id: string;
  kind: "city" | "web"; // city = NYC open data, web = Tavily
  label: string; // e.g. "Open heat violations"
  value: string; // e.g. "14"
  detail?: string;
  date?: string;
  sourceName: string; // e.g. "HPD Violations" or "THE CITY"
  url: string; // every row must have a source link
  foundAt?: string; // ISO, for web rows ("found 2 min ago")
  lane?: LaneId;
  quote?: string; // verbatim text from the source (tenant voices)
};

export type Owner = {
  name: string;
  businessAddress?: string;
  registrationId?: string;
  url?: string;
  headOfficer?: string; // added by data builder
  agent?: string; // added by data builder
  // HPD registration contacts as filed by the owner (self-reported). type = HPD contact type, e.g. "CorporateOwner", "HeadOfficer".
  contacts?: { type: string; name: string; title?: string }[];
  registrationEndDate?: string; // ISO; registration lapses after this date
  registrationUrl?: string; // NYC Open Data link to the registration contacts
};

export type PortfolioBuilding = {
  bbl: string;
  address: string;
  lat?: number;
  lng?: number;
  heatComplaints30d: number; // distinct heat / hot water complaints in 30 days, including ones HPD flagged as duplicates
  heatComplaints30dNonDup?: number; // of those, not flagged as duplicates (any problem row flagged "N"); missing in older records
};

export type BuildingRecord = {
  geo: Geo;
  heatComplaints30d: number;
  heatComplaintsSeason: number; // since Oct 1
  openHeatViolations: number;
  litigations: number;
  repeatSeasons: number; // prior heat seasons with complaints
  freezeScore: number; // 0-100
  freezeInputs: Record<string, number>;
  owner?: Owner;
  portfolio?: PortfolioBuilding[];
  recentComplaints: Complaint[];
  rows: ReportRow[]; // city-data rows for the report card
  hpdBuildingId?: string; // added by data builder
  hpdUrl?: string; // HPD Online building page
  // Complaint detail (HPD heat/hot water complaints). A complaint is "not a duplicate" if any of its problem rows has HPD's duplicate flag 'N'.
  heatComplaints30dNonDup?: number;
  heatComplaintsSeasonNonDup?: number;
  complaintApartments30d?: number; // distinct apartments in the 30-day complaints (building-wide entries excluded)
  complaintBuildingWide30d?: boolean; // some 30-day complaints were filed for the whole building ("BLDG")
  complaintApartmentsSeason?: number;
  complaintBuildingWideSeason?: boolean;
  // Open violation split. openHeatViolations = heat (§27-2029 "provide adequate heat") + hot water (§27-2031 "provide hot water").
  openHeatOnlyViolations?: number;
  openHotWaterViolations?: number;
  openHeatViolationsClassC?: number; // class C among openHeatViolations
  otherHeatingViolations?: number; // other open heating/hot water code violations (boiler access, notices, heat sensors, fixture hot water)
  nycha?: boolean; // a building on this lot is NYCHA public housing (HPD Buildings dataset)
  units?: number; // legal class A apartments on the lot (HPD Buildings dataset)
  lotBuildings?: number; // number of HPD buildings on the lot
  // City data sections that could not be fetched. Unavailable is not zero.
  unavailable?: ("complaints" | "violations" | "litigations" | "registration" | "buildings")[];
  portfolioCapped?: boolean; // the same-owner lookup stopped at its limit, so portfolio is "at least" this many
  portfolioUnavailable?: boolean; // the same-owner lookup failed (not zero)
  registrationNone?: boolean; // the registration lookup worked and found no HPD registration for this lot
  dataUpdatedAt?: Record<string, string>; // NYC Open Data dataset id -> when that dataset was last updated (ISO); absent ids couldn't be read
};

// Owner identity resolved with the Tavily Entity skill recipe (two identifiers must agree).
export type OwnerProfile = {
  legalName: string;
  confirmed: boolean; // true only when two identifiers agree (LLC name + officer or address)
  matchedOn?: string; // which identifiers agreed
  people: { name: string; role: string; source: string }[];
  relatedCompanies: { name: string; source: string }[];
  summary?: string;
  sources: string[];
};

export type WarmPlace = {
  name: string;
  address: string;
  lat?: number;
  lng?: number;
  hours?: string;
  url: string;
  source: "dataset" | "tavily";
  distanceM?: number; // added by data builder
};

export type ActionPack = {
  language: string; // of text311 and demandLetter (always "English" now)
  guideLanguage?: string; // of the escalation steps, when not the same as `language`
  text311: string;
  demandLetter: string;
  escalation: { step: string; who: string; how: string; url?: string }[];
  warmPlace?: WarmPlace;
  template?: boolean; // built-in template pack (no AI), used when the AI is capped or fails
  notice?: string; // short notice shown above the pack, e.g. "Showing the standard action pack."
};

// POST /api/agent streams these as SSE: `data: <json>\n\n`
export type AgentEvent =
  | { type: "step"; label: string; tool?: string }
  | { type: "geo"; geo: Geo }
  | { type: "weather"; weather: Weather }
  | { type: "verdict"; verdict: HeatVerdict; explanation?: string; language?: string } // language: of the explanation, default "English"
  | { type: "building"; building: BuildingRecord }
  | { type: "lane"; lane: LaneId; status: "start" | "progress" | "done" | "error"; message?: string; sources?: number; foundAt?: string } // foundAt: when cached results were found
  | { type: "rows"; rows: ReportRow[]; notice?: string } // fact-checked web rows; notice e.g. when live web research is paused
  | { type: "image"; url: string; sourceUrl?: string }
  | { type: "warm_place"; place: WarmPlace }
  | { type: "owner_profile"; profile: OwnerProfile }
  | { type: "action_pack"; pack: ActionPack }
  | { type: "done"; ms: number }
  | { type: "error"; message: string; scope?: "web" }; // scope "web": a web fact-check failed; shown in the web section

export type AgentRequest = {
  address: string;
  unit?: string;
  language?: string; // the site language, for the explanation and the next steps; default "English"
  indoorF?: number;
  bbl?: string; // the tax lot of the chooser candidate the person picked (must be among the server's candidates)
};
