// When each NYC Open Data dataset was last updated (Socrata metadata `rowsUpdatedAt`), for the "City records last
// updated" line. Free. Cached per dataset for hours; a failure is cached briefly and simply leaves the date out.
import { failover, memoryStore, type KV } from "../server/store";

export const REPORT_DATASETS = ["ygpa-z7cr", "wvxf-dwi5", "59kj-x8nc", "tesw-yqqr", "feu5-w2e2", "kj4p-ruqc"] as const;
export const DATASET_311 = "erm2-nwe9";

const HOUR = 3600_000;
const OK_TTL = 3 * HOUR;
const FAIL_TTL = 10 * 60_000;

async function fetchOne(id: string, timeoutMs: number): Promise<string | null> {
  try {
    const r = await fetch(`https://data.cityofnewyork.us/api/views/${id}.json`, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { rowsUpdatedAt?: unknown };
    const s = typeof j.rowsUpdatedAt === "number" ? j.rowsUpdatedAt : NaN;
    return Number.isFinite(s) && s > 0 ? new Date(s * 1000).toISOString() : null;
  } catch {
    return null;
  }
}

// One fetch per dataset at a time in this process.
const g = globalThis as unknown as { __nhFresh?: Map<string, Promise<string | null>> };
const inflight: Map<string, Promise<string | null>> = g.__nhFresh ?? (g.__nhFresh = new Map());

/** Last-updated time (ISO) per dataset id; ids that couldn't be read are left out. Never throws. */
// Kept in this instance's memory by default (free public data; never written to Redis).
export async function datasetsUpdatedAt(ids: readonly string[], kvIn: KV = memoryStore, timeoutMs = 4000): Promise<Record<string, string>> {
  const kv = failover(kvIn); // a free cache: falls back to this process's memory if Redis fails
  const out: Record<string, string> = {};
  // Every saved date in one read (one MGET command on Redis); only the ones missing are fetched.
  const hits = await kv.mget<{ at: string | null }>(ids.map((id) => `fresh:${id}`)).catch(() => [] as ({ at: string | null } | undefined)[]);
  await Promise.all(
    ids.map(async (id, i) => {
      try {
        const key = `fresh:${id}`;
        const hit = hits[i];
        let at = hit?.at;
        if (!hit) {
          let p = inflight.get(id);
          if (!p) {
            p = fetchOne(id, timeoutMs).finally(() => inflight.delete(id));
            inflight.set(id, p);
          }
          at = await p;
          await kv.set(key, { at }, at ? OK_TTL : FAIL_TTL);
        }
        if (at) out[id] = at;
      } catch {
        // left out
      }
    }),
  );
  return out;
}
