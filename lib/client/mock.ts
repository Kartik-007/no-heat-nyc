// Fallback recorded run used only when public/data/hero-events.json is missing.
import type { AgentEvent, Complaint } from "@/lib/types";
import type { Recorded } from "./stream";

const geo = {
  label: "1520 GRAND CONCOURSE, Bronx, NY 10457",
  lat: 40.84185,
  lng: -73.91165,
  bbl: "2028220001",
  borough: "Bronx",
};
const now = new Date().toISOString();
const ev = (t: number, event: AgentEvent) => ({ t, event });

export const MOCK_EVENTS: Recorded = [
  ev(0, { type: "step", label: "Finding your building", tool: "geosearch" }),
  ev(700, { type: "geo", geo }),
  ev(1100, { type: "step", label: "Checking live outdoor temperature", tool: "open-meteo" }),
  ev(1600, { type: "weather", weather: { outdoorF: 31, observedAt: now, source: "Open-Meteo" } }),
  ev(1900, {
    type: "verdict",
    verdict: {
      inSeason: true,
      period: "day",
      required: true,
      minIndoorF: 68,
      outdoorF: 31,
      nowNYC: "Sat 1:42 PM",
      reason: "It is heat season, daytime, and below 55°F outside, so indoor heat must be at least 68°F.",
    },
  }),
  ev(2300, { type: "step", label: "Pulling 311 + HPD records", tool: "nyc-open-data" }),
  ev(3200, {
    type: "building",
    building: {
      geo,
      heatComplaints30d: 47,
      heatComplaintsSeason: 112,
      openHeatViolations: 9,
      litigations: 2,
      repeatSeasons: 4,
      freezeScore: 86,
      freezeInputs: {},
      owner: { name: "GRAND CONCOURSE HOLDINGS LLC", businessAddress: "1 Example Plaza, Bronx NY", url: "https://hpdonline.nyc.gov/" },
      portfolio: [
        { bbl: "2028230010", address: "1600 Grand Concourse", lat: 40.8445, lng: -73.9105, heatComplaints30d: 22 },
        { bbl: "2028500020", address: "1880 Walton Ave", lat: 40.8502, lng: -73.9078, heatComplaints30d: 15 },
        { bbl: "2027900030", address: "1250 Sheridan Ave", lat: 40.8354, lng: -73.9150, heatComplaints30d: 9 },
      ],
      recentComplaints: [],
      rows: [
        { id: "c1", kind: "city", label: "Heat complaints, last 30 days", value: "47", sourceName: "NYC 311", url: "https://data.cityofnewyork.us/Social-Services/311-Service-Requests-from-2010-to-Present/erm2-nwe9" },
        { id: "c2", kind: "city", label: "Heat complaints this season", value: "112", sourceName: "NYC 311", url: "https://data.cityofnewyork.us/Social-Services/311-Service-Requests-from-2010-to-Present/erm2-nwe9" },
        { id: "c3", kind: "city", label: "Open heat violations", value: "9", sourceName: "HPD Violations", url: "https://data.cityofnewyork.us/Housing-Development/Housing-Maintenance-Code-Violations/wvxf-dwi5" },
        { id: "c4", kind: "city", label: "Housing court cases", value: "2", sourceName: "HPD Litigations", url: "https://data.cityofnewyork.us/Housing-Development/Housing-Litigations/59kj-x8nc" },
      ],
    },
  }),
  ev(3400, { type: "step", label: "Searching the live web (4 Tavily lanes)", tool: "tavily" }),
  ev(3500, { type: "lane", lane: "dossier", status: "start" }),
  ev(3550, { type: "lane", lane: "news", status: "start" }),
  ev(3600, { type: "lane", lane: "tenants", status: "start" }),
  ev(3650, { type: "lane", lane: "warm", status: "start" }),
  ev(5200, { type: "lane", lane: "news", status: "progress", message: "Reading 6 articles" }),
  ev(6400, { type: "lane", lane: "news", status: "done", sources: 6 }),
  ev(7400, { type: "lane", lane: "warm", status: "done", sources: 3 }),
  ev(7500, {
    type: "warm_place",
    place: { name: "Bronx Library Center", address: "310 E Kingsbridge Rd, Bronx", hours: "Open until 8 PM", url: "https://www.nyc.gov/site/em/ready/warming-centers.page", source: "tavily" },
  }),
  ev(8600, { type: "lane", lane: "tenants", status: "done", sources: 4 }),
  ev(9800, { type: "lane", lane: "dossier", status: "done", sources: 8 }),
  ev(10200, {
    type: "rows",
    rows: [
      { id: "w1", kind: "web", lane: "news", label: "Tenants sue over weeks without heat", value: "Nov 2026", sourceName: "THE CITY", url: "https://www.thecity.nyc/", foundAt: now },
      { id: "w2", kind: "web", lane: "dossier", label: "Owner on Public Advocate's Worst Landlords list", value: "2025", sourceName: "NYC Public Advocate", url: "https://landlordwatchlist.com/", foundAt: now },
      { id: "w3", kind: "web", lane: "tenants", label: "Tenant post", value: "Reddit", sourceName: "r/bronx", url: "https://www.reddit.com/r/bronx/", quote: "Boiler has been out since October, we're using the oven to stay warm.", foundAt: now },
    ],
  }),
  ev(10600, { type: "step", label: "Writing your action pack", tool: "claude" }),
  ev(11000, {
    type: "verdict",
    verdict: {
      inSeason: true, period: "day", required: true, minIndoorF: 68, outdoorF: 31, nowNYC: "Sat 1:42 PM",
      reason: "It is heat season, daytime, and below 55°F outside, so indoor heat must be at least 68°F.",
    },
    explanation:
      "NYC's heat law (Oct 1 to May 31) says that between 6 AM and 10 PM, when it's below 55°F outside, your apartment must be at least 68°F. It's 31°F right now, so your landlord must be providing heat.",
  }),
  ev(12500, {
    type: "action_pack",
    pack: {
      language: "English",
      text311:
        "No heat at 1520 Grand Concourse, Bronx, Apt 4B. Outdoor temp 31°F at 1:42 PM. Indoor temperature is below the legal 68°F minimum. Building has 47 heat complaints in the last 30 days.",
      demandLetter:
        "Dear Grand Concourse Holdings LLC,\n\nI am the tenant of Apt 4B at 1520 Grand Concourse. Under NYC Admin Code §27-2029 you must keep my apartment at least 68°F during the day when it is below 55°F outside. Today at 1:42 PM it was 31°F outside and my apartment had no heat.\n\nPlease restore heat within 24 hours. I have reported this to 311 and will pursue an HP Action in Housing Court if it is not fixed.\n\nSincerely,\nTenant, Apt 4B",
      escalation: [
        { step: "1", who: "311 / HPD", how: "File a heat complaint online or call 311", url: "https://portal.311.nyc.gov/" },
        { step: "2", who: "Housing Court", how: "Start an HP Action for repairs", url: "https://www.nycourts.gov/courts/nyc/housing/hpactions.shtml" },
        { step: "3", who: "Tenant union", how: "Contact Met Council on Housing", url: "https://www.metcouncilonhousing.org/" },
        { step: "4", who: "Council member", how: "Find yours and email their office", url: "https://council.nyc.gov/districts/" },
      ],
    },
  }),
  ev(12800, { type: "done", ms: 12800 }),
];

export function mockNearby(lat: number, lng: number): Complaint[] {
  let s = 11;
  const r = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  return Array.from({ length: 60 }, (_, i) => ({
    id: `m${i}`,
    source: "311" as const,
    date: now,
    lat: lat + (r() - 0.5) * 0.012,
    lng: lng + (r() - 0.5) * 0.014,
  }));
}

export function mockCitywide(): [number, number][] {
  let s = 7;
  const r = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  const hubs: [number, number, number][] = [
    [-73.91, 40.845, 0.03], [-73.89, 40.86, 0.03], [-73.94, 40.81, 0.02], [-73.95, 40.68, 0.03],
    [-73.92, 40.65, 0.03], [-73.86, 40.74, 0.03], [-73.99, 40.72, 0.015], [-73.88, 40.83, 0.03],
  ];
  return Array.from({ length: 2500 }, (_, i) => {
    const h = hubs[i % hubs.length];
    const a = r() * 6.283, d = r() ** 0.7 * h[2];
    return [h[0] + Math.cos(a) * d * 1.3, h[1] + Math.sin(a) * d] as [number, number];
  });
}
