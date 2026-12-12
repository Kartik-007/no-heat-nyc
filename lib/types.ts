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
};

export type PortfolioBuilding = {
  bbl: string;
  address: string;
  lat?: number;
  lng?: number;
  heatComplaints30d: number;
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
  language: string;
  text311: string;
  demandLetter: string;
  escalation: { step: string; who: string; how: string; url?: string }[];
  warmPlace?: WarmPlace;
};

// POST /api/agent streams these as SSE: `data: <json>\n\n`
export type AgentEvent =
  | { type: "step"; label: string; tool?: string }
  | { type: "geo"; geo: Geo }
  | { type: "weather"; weather: Weather }
  | { type: "verdict"; verdict: HeatVerdict; explanation?: string }
  | { type: "building"; building: BuildingRecord }
  | { type: "lane"; lane: LaneId; status: "start" | "progress" | "done" | "error"; message?: string; sources?: number }
  | { type: "rows"; rows: ReportRow[] } // fact-checked web rows
  | { type: "image"; url: string; sourceUrl?: string }
  | { type: "warm_place"; place: WarmPlace }
  | { type: "owner_profile"; profile: OwnerProfile }
  | { type: "action_pack"; pack: ActionPack }
  | { type: "done"; ms: number }
  | { type: "error"; message: string };

export type AgentRequest = {
  address: string;
  unit?: string;
  language?: string; // default "English"
  indoorF?: number;
};
