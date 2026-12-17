import { after } from "next/server";
import { runAgent } from "@/lib/agent/run";
import { runStore } from "@/lib/server/store";
import { geocodeMatch } from "@/lib/data";
import { MSG_NONE, chooseBuilding, type GeoMatch } from "@/lib/data/geomatch";
import { clientIp, limitFree, limitRun, tooManyResponse } from "@/lib/server/limits";
import { MAX_BODY_BYTES, validateAgentBody } from "@/lib/server/validate";
import { UsageTally, boroughEvent, countLater, trackUsage } from "@/lib/server/usage";
import type { AgentEvent, Geo } from "@/lib/types";

// Covers the dossier lane (up to 110 s) plus its fact-check (up to 45 s) and the run before it.
export const maxDuration = 180;

const bad = (error: string, status = 400) => Response.json({ error }, { status });

// The drain below stops this long before maxDuration, counted from the request's arrival (maxDuration's own clock):
// 5 s as before, plus room for the closing usage write (one store request, at most STORE_TIMEOUT_MS = 2 s).
const DRAIN_MARGIN_S = 8;

export async function POST(request: Request) {
  const tArrived = Date.now();
  // 1. Validate (before any external call).
  const len = Number(request.headers.get("content-length") ?? 0);
  if (len > MAX_BODY_BYTES) return bad("Request too large.");
  let text: string;
  try {
    text = await request.text();
  } catch {
    return bad("Invalid request body.");
  }
  if (text.length > MAX_BODY_BYTES) return bad("Request too large.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return bad("Invalid JSON body.");
  }
  const v = validateAgentBody(body);
  if (!v.ok) return bad(v.error);

  const ip = clientIp(request);
  // One store-time budget for the whole request (rate-limit checks and the run): a Redis answering every call just
  // under its timeout stops being waited for after RUN_STORE_BUDGET_MS (lib/server/redis-store.ts).
  const kv = runStore();
  // 2. Address check (free, but it calls the city's geocoder): counted like the other free routes, before the call.
  const fl = await limitFree(ip, kv);
  if (!fl.ok) return tooManyResponse(fl);
  let m: GeoMatch;
  try {
    m = await geocodeMatch(v.req.address);
  } catch (e) {
    console.error("[agent route] geocode:", (e as Error).message);
    return bad("The city's address lookup didn't respond. Try again in a minute.", 503);
  }
  if (!m.candidates.length) {
    countLater(m.status === "outside" ? "lookup.outside_nyc" : "lookup.not_found"); // counts only, batched (usage.ts)
    return bad(m.message ?? MSG_NONE, 422);
  }
  // A run starts only on an exact match, or on the candidate the person picked (its BBL must be among the
  // candidates the server gets for this same address). Otherwise the client is asked to show the chooser.
  const c = chooseBuilding(m, v.req.bbl);
  if (!c) {
    countLater("lookup.chooser");
    return Response.json(
      { error: "Which building is yours? Pick one of these addresses.", status: m.status, candidates: m.candidates },
      { status: 409 },
    );
  }
  const geo: Geo = { label: c.geoLabel, lat: c.lat, lng: c.lng, bbl: c.bbl, bin: c.bin, borough: c.borough };

  // 3. Per-IP rate limit, counting only requests that got this far.
  const rl = await limitRun(ip, kv);
  if (!rl.ok) return tooManyResponse(rl);
  // Usage count: one building checked (a matched building whose run is starting). Counts only, written after the
  // response by after(); never awaited and never able to fail the request (lib/server/usage.ts).
  const be = boroughEvent(geo.borough);
  trackUsage(be ? ["search", be] : ["search"]);

  // Work that outlives the response: a lane that passed its time limit keeps running so its result can be cached.
  // A serverless host stops a function when its response ends unless the work is handed to `after()`, which waits
  // for it within maxDuration (next dev / next start simply keep running it). Registered here, in the request scope,
  // before the response is returned; the callback waits for the run to end, then for every task the run added.
  const tasks: Promise<unknown>[] = [];
  // This run's operational counts (provider calls and errors, caps, where the pack and web findings came from), kept in
  // memory and written in one round trip as soon as the run ends (before the drain below, so a long drain can't lose
  // them); anything a late lane adds is written when the drain is over. Counts only (lib/server/usage.ts).
  const usage = new UsageTally();
  let runEnded!: () => void;
  const ended = new Promise<void>((r) => (runEnded = r));
  after(async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((r) => (timer = setTimeout(r, Math.max(0, tArrived + (maxDuration - DRAIN_MARGIN_S) * 1000 - Date.now()))));
    await Promise.race([ended, cap]); // a run still going at the limit is not waited for
    await usage.flush(); // the run's counts, `run` included (never rejects)
    const drain = (async () => {
      for (let n = 0; n < tasks.length; ) {
        const batch = tasks.slice(n);
        n = tasks.length;
        await Promise.allSettled(batch);
      }
    })();
    await Promise.race([drain, cap]);
    clearTimeout(timer);
    await usage.close(); // what late lanes added meanwhile (no request if nothing); later adds are written on their own
  });

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      let packCounted = false;
      const emit = (e: AgentEvent) => {
        if (closed || request.signal.aborted) return;
        try { controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch { closed = true; return; }
        // Usage count: an action pack reached the person, and who wrote it (written with the run's other counts).
        if (e.type === "action_pack" && !packCounted) {
          packCounted = true;
          usage.add("run");
          usage.add(e.pack.template ? "pack.template" : "pack.claude");
        }
      };
      try {
        await runAgent(v.req, emit, { geo, signal: request.signal, background: (p) => tasks.push(p), kv, usage });
      } finally {
        runEnded();
      }
      closed = true;
      try { controller.close(); } catch {}
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
