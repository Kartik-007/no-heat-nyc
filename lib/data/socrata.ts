// Socrata (NYC Open Data) helper: 8s timeout, never throws (returns [] on failure).
const BASE = "https://data.cityofnewyork.us/resource";

export async function soql<T = Record<string, string>>(dataset: string, params: Record<string, string | number>, timeoutMs = 8000): Promise<T[]> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const url = `${BASE}/${dataset}.json?${qs}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    if (!res.ok) {
      console.warn(`[socrata] ${dataset} ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return [];
    }
    return (await res.json()) as T[];
  } catch (e) {
    console.warn(`[socrata] ${dataset} failed: ${(e as Error).message}`);
    return [];
  }
}

export function datasetUrl(id: string) {
  return `https://data.cityofnewyork.us/d/${id}`;
}

// Socrata floating timestamp (no Z), e.g. 2026-12-05T00:00:00
export function socrataDate(d: Date) {
  return d.toISOString().slice(0, 19);
}

export function q(s: string) {
  return `'${s.replace(/'/g, "''")}'`;
}

export function splitBbl(bbl: string) {
  return { boro: bbl.slice(0, 1), block: String(Number(bbl.slice(1, 6))), lot: String(Number(bbl.slice(6, 10))) };
}

export function makeBbl(boro: string | number, block: string | number, lot: string | number) {
  return `${boro}${String(block).padStart(5, "0")}${String(lot).padStart(4, "0")}`;
}

export const BOROUGHS: Record<string, string> = { "1": "Manhattan", "2": "Bronx", "3": "Brooklyn", "4": "Queens", "5": "Staten Island" };
