// Socrata (NYC Open Data) helpers.
// - soqlStrict: retries once, then throws SocrataError, so callers can tell "the city didn't answer" from "no rows".
// - soql: never throws (returns [] on failure); only for non-critical callers (map dots, portfolio, warm places).
const BASE = "https://data.cityofnewyork.us/resource";

export class SocrataError extends Error {
  constructor(public dataset: string, message: string) {
    super(`[socrata] ${dataset}: ${message}`);
    this.name = "SocrataError";
  }
}

function headers(): Record<string, string> {
  const token = process.env.SOCRATA_APP_TOKEN;
  return token ? { "X-App-Token": token } : {};
}

async function fetchOnce<T>(dataset: string, url: string, timeoutMs: number): Promise<T[]> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store", headers: headers() });
  } catch (e) {
    throw new SocrataError(dataset, (e as Error).message);
  }
  if (!res.ok) throw new SocrataError(dataset, `HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const j = await res.json().catch(() => null);
  if (!Array.isArray(j)) throw new SocrataError(dataset, "unexpected response");
  return j as T[];
}

// Smallest attempt worth making; below this a retry is skipped and the call fails.
const MIN_ATTEMPT_MS = 1500;

/**
 * Strict query: one attempt, one retry, then SocrataError.
 * `deadline` (epoch ms) bounds both attempts together, so a caller with an overall budget gets a clean failure
 * ("Unavailable" row) before its own outer timeout fires.
 */
export async function soqlStrict<T = Record<string, string>>(dataset: string, params: Record<string, string | number>, timeoutMs = 8000, deadline?: number): Promise<T[]> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const url = `${BASE}/${dataset}.json?${qs}`;
  const budget = () => (deadline ? Math.min(timeoutMs, deadline - Date.now()) : timeoutMs);
  const first = budget();
  if (first < MIN_ATTEMPT_MS) throw new SocrataError(dataset, "no time left in budget");
  try {
    return await fetchOnce<T>(dataset, url, first);
  } catch (e) {
    const second = budget();
    if (second < MIN_ATTEMPT_MS) throw e;
    console.warn(`${(e as Error).message} (retrying once)`);
    return await fetchOnce<T>(dataset, url, second);
  }
}

export async function soql<T = Record<string, string>>(dataset: string, params: Record<string, string | number>, timeoutMs = 8000): Promise<T[]> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  try {
    return await fetchOnce<T>(dataset, `${BASE}/${dataset}.json?${qs}`, timeoutMs);
  } catch (e) {
    console.warn((e as Error).message);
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
