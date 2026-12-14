import { runAgent } from "@/lib/agent/run";
import { geocodeMatch } from "@/lib/data";
import { MSG_NONE, chooseBuilding, type GeoMatch } from "@/lib/data/geomatch";
import { clientIp, limitFree, limitRun, tooManyResponse } from "@/lib/server/limits";
import { MAX_BODY_BYTES, validateAgentBody } from "@/lib/server/validate";
import type { AgentEvent, Geo } from "@/lib/types";

// Covers the dossier lane (up to 110 s) plus its fact-check (up to 45 s) and the run before it.
export const maxDuration = 180;

const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(request: Request) {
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
  // 2. Address check (free, but it calls the city's geocoder): counted like the other free routes, before the call.
  const fl = await limitFree(ip);
  if (!fl.ok) return tooManyResponse(fl);
  let m: GeoMatch;
  try {
    m = await geocodeMatch(v.req.address);
  } catch (e) {
    console.error("[agent route] geocode:", (e as Error).message);
    return bad("The city's address lookup didn't respond. Try again in a minute.", 503);
  }
  if (!m.candidates.length) return bad(m.message ?? MSG_NONE, 422);
  // A run starts only on an exact match, or on the candidate the person picked (its BBL must be among the
  // candidates the server gets for this same address). Otherwise the client is asked to show the chooser.
  const c = chooseBuilding(m, v.req.bbl);
  if (!c) {
    return Response.json(
      { error: "Which building is yours? Pick one of these addresses.", status: m.status, candidates: m.candidates },
      { status: 409 },
    );
  }
  const geo: Geo = { label: c.geoLabel, lat: c.lat, lng: c.lng, bbl: c.bbl, bin: c.bin, borough: c.borough };

  // 3. Per-IP rate limit, counting only requests that got this far.
  const rl = await limitRun(ip);
  if (!rl.ok) return tooManyResponse(rl);

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const emit = (e: AgentEvent) => {
        if (closed || request.signal.aborted) return;
        try { controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch { closed = true; }
      };
      await runAgent(v.req, emit, { geo, signal: request.signal });
      closed = true;
      try { controller.close(); } catch {}
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
