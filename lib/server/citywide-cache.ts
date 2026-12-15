// Server cache for GET /api/citywide (the citywide map dots). Free NYC Open Data only, no paid calls.
// Fresh copy for CITYWIDE_CACHE_MIN minutes (default 360). If a refresh fails or times out: the last good copy, and if
// there is none, the committed files public/data/citywide*.json, both marked stale: true.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fetchCitywide } from "../data/citywide";
import { limits } from "./limits";
import { memoryStore, type KV } from "./store";
import { shared } from "./webcache";
import { DATASET_311, datasetsUpdatedAt } from "../data/freshness";

export type CitywideBody = { points: [number, number][]; count: number; windowDays: number; asOf: string; stale?: boolean; dataUpdatedAt?: string };
type Saved = CitywideBody & { savedAt: number };

const FRESH = "citywide:fresh"; // expires after CITYWIDE_CACHE_MIN
const LAST = "citywide:last"; // the last good copy, kept a week as a fallback
const FAILED = "citywide:failed"; // set for a few minutes after a failed refresh, so failures don't hit the city on every request
const WEEK = 7 * 86400_000;
const RETRY_AFTER_FAIL_MS = 5 * 60_000;

function respondRaw(b: CitywideBody, maxAgeSec: number) {
  const age = Math.max(60, Math.floor(maxAgeSec));
  return Response.json(b, {
    // Browsers reuse it for up to an hour, a CDN until the server's copy is due for a refresh.
    headers: { "Cache-Control": `public, max-age=${Math.min(3600, age)}, s-maxage=${age}, stale-while-revalidate=600` },
  });
}

/**
 * The committed fallback files: from this host's disk, else over HTTP from the configured site address
 * (NEXT_PUBLIC_SITE_URL, or the Vercel production domain; public/ may be CDN-only). Never from a URL built from the
 * request, so a caller's Host header can't choose where the server fetches. With neither: undefined (503).
 */
export async function readStaticCitywide(siteUrl: string | undefined = configuredSite()): Promise<CitywideBody | undefined> {
  const parse = (pts: unknown, meta: unknown): CitywideBody | undefined => {
    const m = meta as { count?: unknown; windowDays?: unknown; asOf?: unknown } | null;
    if (!Array.isArray(pts) || !m || typeof m.count !== "number" || typeof m.windowDays !== "number" || typeof m.asOf !== "string") return undefined;
    return { points: pts as [number, number][], count: m.count, windowDays: m.windowDays, asOf: m.asOf, stale: true };
  };
  try {
    const dir = path.join(process.cwd(), "public", "data");
    const [pts, meta] = await Promise.all([readFile(path.join(dir, "citywide.json"), "utf8"), readFile(path.join(dir, "citywide-meta.json"), "utf8")]);
    const b = parse(JSON.parse(pts), JSON.parse(meta));
    if (b) return b;
  } catch {
    // not on disk here: try the configured site
  }
  let base: URL;
  try {
    base = new URL(siteUrl ?? "");
    if (base.protocol !== "https:" && base.protocol !== "http:") return undefined;
  } catch {
    return undefined;
  }
  try {
    const get = (f: string) => fetch(new URL(`/data/${f}`, base), { signal: AbortSignal.timeout(5000), cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
    const [pts, meta] = await Promise.all([get("citywide.json"), get("citywide-meta.json")]);
    return parse(pts, meta);
  } catch {
    return undefined;
  }
}

/** The site's own address as configured (the same settings app/layout.tsx uses for share links), or undefined. */
function configuredSite(): string | undefined {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) return explicit;
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return vercel ? `https://${vercel.replace(/^https?:\/\//, "")}` : undefined;
}

type Deps = { kv: KV; fetch: typeof fetchCitywide; readStatic: typeof readStaticCitywide; updatedAt: (kv: KV) => Promise<string | undefined> };

// When NYC Open Data last updated the 311 dataset (cached for hours; left out if it doesn't answer quickly).
const updated311 = async (kv: KV) => {
  const m = await Promise.race([datasetsUpdatedAt([DATASET_311], kv, 3000), new Promise<Record<string, string>>((r) => setTimeout(() => r({}), 1500))]);
  return m[DATASET_311];
};

export async function citywideResponse(deps: Partial<Deps> = {}): Promise<Response> {
  // Free public data: kept in this instance's memory only, never in Redis (a 256 KB value per page load would use up
  // the store's bandwidth). Per-instance copies are fine; the Cache-Control headers let a CDN serve most requests.
  const kv = deps.kv ?? memoryStore;
  const updatedAt = deps.updatedAt ?? updated311;
  const respond = respondRaw;
  const fetchC = deps.fetch ?? fetchCitywide;
  const readStatic = deps.readStatic ?? readStaticCitywide;
  const ttlMs = Math.max(1, limits().citywideCacheMin) * 60_000;

  const fresh = await kv.get<Saved>(FRESH);
  // The dataset date is the one read when this copy was fetched, saved with it. A stale copy carries none.
  if (fresh) return respond({ points: fresh.points, count: fresh.count, windowDays: fresh.windowDays, asOf: fresh.asOf, ...(fresh.dataUpdatedAt ? { dataUpdatedAt: fresh.dataUpdatedAt } : {}) }, (fresh.savedAt + ttlMs - Date.now()) / 1000);
  if (!(await kv.get<boolean>(FAILED))) {
    try {
      const b = await shared("citywide", async () => {
        const atP = updatedAt(kv).catch(() => undefined); // alongside the dots
        const c = await fetchC(20000, Date.now() + 25000);
        const at = await atP;
        const body: CitywideBody = { points: c.points, count: c.count, windowDays: c.windowDays, asOf: c.asOf, ...(at ? { dataUpdatedAt: at } : {}) };
        if (!body.points.length) throw new Error("no points"); // an empty answer would blank the map: keep the last copy
        const saved: Saved = { ...body, savedAt: Date.now() };
        await kv.set(FRESH, saved, ttlMs);
        await kv.set(LAST, saved, WEEK);
        return body;
      });
      return respond(b, ttlMs / 1000);
    } catch (e) {
      console.error("[citywide] refresh failed:", (e as { dataset?: string }).dataset ?? (e as Error).name); // no details
      await kv.set(FAILED, true, RETRY_AFTER_FAIL_MS);
    }
  }
  const last = await kv.get<Saved>(LAST);
  if (last) return respond({ points: last.points, count: last.count, windowDays: last.windowDays, asOf: last.asOf, stale: true }, 300);
  const file = await readStatic();
  if (file) return respond(file, 300);
  return Response.json({ error: "The citywide map data is unavailable right now." }, { status: 503, headers: { "Cache-Control": "no-store" } });
}
