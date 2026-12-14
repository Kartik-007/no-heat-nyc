// Data layer interface. Implemented by the data builder (lib/data/*). Signatures are a contract: keep them.
import type { BuildingRecord, Complaint, Geo, Weather, WarmPlace } from "../types";
import { BOROUGHS, datasetUrl, soql, soqlStrict } from "./socrata";
import { buildBuildingRecord } from "./building";
import { classify, hyphenVariant, mergeVariant, type GeoFeature, type GeoMatch, type ParsedText } from "./geomatch";
import { nyFloatingAgo } from "./time";
import { dropInAddress } from "../address";

const UA = { "User-Agent": "no-heat-nyc-hackathon" };

export async function geocode(address: string): Promise<Geo> {
  const url = `https://geosearch.planninglabs.nyc/v2/search?text=${encodeURIComponent(address)}&size=1`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: UA, cache: "no-store" });
  if (!res.ok) throw new Error(`geocode: GeoSearch ${res.status}`);
  const j = await res.json();
  const f = j?.features?.[0];
  if (!f) throw new Error("geocode: no NYC match"); // the typed address is never logged
  const p = f.properties ?? {};
  const pad = p.addendum?.pad ?? {};
  const [lng, lat] = f.geometry.coordinates as [number, number];
  const bbl: string = pad.bbl ?? "";
  return {
    label: p.label ?? address,
    lat,
    lng,
    bbl,
    bin: pad.bin,
    borough: p.borough ?? BOROUGHS[bbl.slice(0, 1)] ?? "",
  };
}

async function geoSearch(address: string): Promise<GeoMatch> {
  const url = `https://geosearch.planninglabs.nyc/v2/search?text=${encodeURIComponent(address)}&size=5`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: UA, cache: "no-store" });
  if (!res.ok) throw new Error(`geocode: GeoSearch ${res.status}`);
  const j = await res.json();
  const parsed: ParsedText | undefined = j?.geocoding?.query?.parsed_text;
  return classify(address, parsed, (j?.features ?? []) as GeoFeature[]);
}

/**
 * Up to 3 candidates (one per tax lot) for what the person typed, and whether the top one is an exact match
 * (see geomatch.ts). "37 06 82 St" is also tried as "37-06 82 St"; then the person picks.
 */
export async function geocodeMatch(address: string): Promise<GeoMatch> {
  const alt = hyphenVariant(address);
  if (!alt) return geoSearch(address);
  const [main, variant] = await Promise.all([geoSearch(address), geoSearch(alt).catch(() => null)]);
  if (main.exact && !variant?.candidates.length) return main;
  return variant ? mergeVariant(main, variant) : main;
}

type Row311 = {
  unique_key: string;
  created_date: string;
  latitude?: string;
  longitude?: string;
  bbl?: string;
  incident_address?: string;
  status?: string;
};

export function map311(r: Row311): Complaint | null {
  const lat = Number(r.latitude);
  const lng = Number(r.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0) return null;
  return {
    id: `311-${r.unique_key}`,
    source: "311",
    date: r.created_date,
    lat,
    lng,
    bbl: r.bbl,
    address: r.incident_address,
    status: r.status,
  };
}

// Recent heat complaints (311 + HPD) near a point, for the map dots.
// 311 only (HPD complaints mostly originate from 311, so merging would double count).
export async function getNearbyComplaints(lat: number, lng: number, days = 7, radiusM = 1500): Promise<Complaint[]> {
  const since = nyFloatingAgo(days * 86400_000); // created_date is New York local time
  // Strict: a failed query throws instead of returning no complaints, so the map can say it couldn't load them
  // rather than show zero.
  const rows = await soqlStrict<Row311>("erm2-nwe9", {
    $select: "unique_key,created_date,latitude,longitude,bbl,incident_address,status",
    $where: `upper(complaint_type)='HEAT/HOT WATER' AND created_date > '${since}' AND within_circle(location, ${lat}, ${lng}, ${Math.round(radiusM)})`,
    $order: "created_date DESC",
    $limit: 2000,
  }, 10000);
  return rows.map(map311).filter((c): c is Complaint => c !== null);
}

// Full city-data record for one building, incl. owner, freeze score and report rows.
export async function getBuilding(geo: Geo): Promise<BuildingRecord> {
  return buildBuildingRecord(geo);
}

export async function getWeather(lat: number, lng: number): Promise<Weather> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m&temperature_unit=fahrenheit&timezone=America/New_York`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), cache: "no-store" });
  if (!res.ok) throw new Error(`getWeather: Open-Meteo ${res.status}`);
  const j = await res.json();
  const t = j?.current?.temperature_2m;
  if (typeof t !== "number") throw new Error("getWeather: no temperature in response");
  // Open-Meteo returns local time without offset (America/New_York); keep as given plus tz hint.
  return { outdoorF: t, observedAt: j.current.time, source: "Open-Meteo" };
}

function haversineM(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371000;
  const toR = (d: number) => (d * Math.PI) / 180;
  const dLat = toR(bLat - aLat);
  const dLng = toR(bLng - aLng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toR(aLat)) * Math.cos(toR(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}


type DropIn = { center_name: string; borough?: string; address?: string; comments?: string; postcode?: string; latitude?: string; longitude?: string };

// Nearest drop-in / warming places from the city dataset (Tavily crawl adds to this in the agent).
export async function getWarmPlaces(lat: number, lng: number, limit = 3): Promise<WarmPlace[]> {
  const rows = await soql<DropIn>("bmxf-3rd4", { $limit: 500 });
  return rows
    .map((r) => ({ r, la: Number(r.latitude), ln: Number(r.longitude) }))
    .filter((x) => Number.isFinite(x.la) && Number.isFinite(x.ln) && x.la !== 0)
    .map((x) => ({ ...x, d: haversineM(lat, lng, x.la, x.ln) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map(({ r, la, ln, d }) => ({
      name: r.center_name,
      address: dropInAddress(r),
      lat: la,
      lng: ln,
      hours: r.comments,
      url: datasetUrl("bmxf-3rd4"),
      source: "dataset" as const,
      distanceM: Math.round(d),
    }));
}
