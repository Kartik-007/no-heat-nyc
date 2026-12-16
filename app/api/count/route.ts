import { connection } from "next/server";
import { addressChecks } from "@/lib/server/usage";

// GET /api/count -> { addressChecks: number | null }
// The public number of address checks (lookups that matched a building and started a run; the same building checked
// twice counts twice). The CDN keeps the answer for 10 minutes (and may serve it up to an hour old while it
// refreshes), so the store is read about once per 10 minutes per CDN region, however many people load the page.
// No rate limit of its own (a limit would cost a store write per request, more than the one read it protects);
// instead each server instance reuses what it read for a minute, also a failure, so requests that miss the CDN (a
// made-up query string) or arrive during a store outage don't reach the store either.
// On a store failure: { addressChecks: null }, cached for one minute; the page then shows nothing.
const MEMO_MS = 60_000;
let memo: { n: number | null; at: number } | undefined;

export async function GET() {
  await connection(); // per request, never prerendered at build time
  if (!memo || Date.now() - memo.at > MEMO_MS) {
    let n: number | null;
    try {
      n = await addressChecks();
    } catch {
      n = null;
    }
    memo = { n, at: Date.now() };
  }
  const n = memo.n;
  const cache = n === null ? "public, max-age=60, s-maxage=60" : "public, max-age=60, s-maxage=600, stale-while-revalidate=3600";
  return Response.json({ addressChecks: n }, { headers: { "Cache-Control": cache } });
}
