import { geocodeMatch } from "@/lib/data";
import { clientIp, limitFree, tooManyResponse } from "@/lib/server/limits";

// POST /api/geocode  { "address": "..." }  -> { status: "exact" | "ambiguous" | "none" | "outside", exact, candidates[], message? }
// The address travels in the body, not the URL, so it doesn't end up in request logs. It is never logged here.
export async function POST(request: Request) {
  const rl = await limitFree(clientIp(request));
  if (!rl.ok) return tooManyResponse(rl);
  const text = await request.text().catch(() => "");
  if (text.length > 1024) return Response.json({ error: "Request too large." }, { status: 400 });
  let q: unknown;
  try {
    q = (JSON.parse(text) as { address?: unknown })?.address;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const a = typeof q === "string" ? q.trim() : "";
  if (a.length < 3 || a.length > 200) return Response.json({ error: "Enter an address of 3 to 200 characters." }, { status: 400 });
  try {
    return Response.json(await geocodeMatch(a));
  } catch (e) {
    console.error("[geocode route]", (e as Error).message);
    return Response.json({ error: "The city's address lookup didn't respond. Try again in a minute." }, { status: 503 });
  }
}
