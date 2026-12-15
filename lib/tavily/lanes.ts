// Four Tavily lanes (PRD §6). Each lane returns raw-ish results for Claude to fact-check.
import { tavily } from "@tavily/core";
import type { LaneId, WarmPlace } from "../types";
import { isRefusal } from "../server/providers";

let _client: ReturnType<typeof tavily> | null = null;
export function tvly() {
  if (!_client) _client = tavily({ apiKey: process.env.TAVILY_API_KEY, clientName: "no-heat-nyc" });
  return _client;
}

export type LaneProgress = (message: string, sources?: number) => void;

export type SourceDoc = { url: string; title?: string; date?: string; text: string; image?: string };

export type DossierResult = { lane: "dossier"; data: Record<string, unknown> | null; sources: { title: string; url: string; date?: string }[]; raw?: string };
export type NewsResult = { lane: "news"; answer?: string; docs: SourceDoc[]; image?: { url: string; sourceUrl?: string } };
export type TenantsResult = { lane: "tenants"; docs: SourceDoc[] };
export type WarmResult = { lane: "warm"; place?: WarmPlace; docs: SourceDoc[] };
export type EntityResult = { lane: "entity"; docs: SourceDoc[] };
export type LaneResult = DossierResult | NewsResult | TenantsResult | WarmResult | EntityResult;

export type LaneContext = { address: string; owner?: string; headOfficer?: string; borough?: string };

export class TimeoutError extends Error {}

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutError(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

const clip = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// ---------- Lane 1: dossier via /research (streamed, structured) ----------

/** An error event inside a research stream (no HTTP status: the response itself was 200). */
export class TavilyStreamError extends Error {
  constructor(detail: string) {
    super(`research stream error: ${detail.slice(0, 200)}`);
    this.name = "TavilyStreamError";
  }
}
const DOSSIER_SCHEMA = {
  properties: {
    owner: { type: "string", description: "Landlord / owner entity and principal names for the building" },
    on_worst_landlords_watchlist: { type: "boolean", description: "Whether the owner appears on the NYC Public Advocate Worst Landlords Watchlist" },
    lawsuits: {
      type: "array",
      description: "Lawsuits or court cases against the owner (HP actions, AG suits, tenant suits)",
      items: { type: "object", properties: { title: { type: "string", description: "What the case is" }, date: { type: "string", description: "Date or year" }, source: { type: "string", description: "Source URL" } }, required: ["title", "source"] },
    },
    enforcement: {
      type: "array",
      description: "Government enforcement: HPD violations, fines, AEP, AG settlements",
      items: { type: "object", properties: { what: { type: "string", description: "What happened" }, date: { type: "string", description: "Date or year" }, source: { type: "string", description: "Source URL" } }, required: ["what", "source"] },
    },
    news: {
      type: "array",
      description: "News coverage of the building or owner",
      items: { type: "object", properties: { headline: { type: "string", description: "Headline" }, date: { type: "string", description: "Date" }, source: { type: "string", description: "Source URL" } }, required: ["headline", "source"] },
    },
    tenant_reports: {
      type: "array",
      description: "Tenant reports about heat, hot water or conditions",
      items: { type: "object", properties: { quote: { type: "string", description: "Short verbatim quote" }, date: { type: "string", description: "Date" }, source: { type: "string", description: "Source URL" } }, required: ["quote", "source"] },
    },
  },
  required: ["owner", "on_worst_landlords_watchlist", "lawsuits", "enforcement", "news", "tenant_reports"],
};

export async function laneDossier(ctx: LaneContext, progress: LaneProgress): Promise<DossierResult> {
  const who = ctx.owner
    ? `the landlord ${ctx.owner}${ctx.headOfficer ? ` (head officer ${ctx.headOfficer})` : ""}, owner of ${ctx.address}`
    : `the landlord/owner of ${ctx.address}`;
  const input = `Research ${who} in New York City. Find lawsuits, government enforcement (HPD, NY Attorney General), news coverage, and tenant reports about heat or hot water problems, and whether the owner is on the NYC Public Advocate's Worst Landlords Watchlist. Keep it to verifiable facts with source URLs. Be concise.`;
  const stream = (await tvly().research(input, { model: "mini", stream: true, outputSchema: DOSSIER_SCHEMA, citationFormat: "numbered" })) as AsyncGenerator<Buffer>;
  let buf = "";
  let content = "";
  let contentObj: Record<string, unknown> | null = null;
  let sources: { title: string; url: string }[] = [];
  let srcCount = 0;
  // Tavily's stream can carry a standalone error event ({ object: "error", error: "..." }, per the research streaming
  // docs) after a 200 response. It ends the search as failed, so the pause switch sees it, instead of "succeeding"
  // with 0 sources.
  let streamError: string | undefined;
  // The error text, whether the event carries a string or an object ({ message }).
  const errText = (err: unknown): string => {
    const m = (err as { message?: unknown } | null)?.message;
    return typeof err === "string" ? err : typeof m === "string" ? m : "error event";
  };
  const handle = (json: any, event?: string) => {
    if (json?.object === "error" || event === "error") {
      streamError = errText(json?.error ?? json);
      return;
    }
    const delta = json?.choices?.[0]?.delta ?? json?.delta ?? json;
    const tc = delta?.tool_calls;
    if (tc) {
      const calls = tc.tool_call ?? tc.tool_calls ?? (Array.isArray(tc) ? tc : []);
      const resp = tc.tool_response ?? [];
      for (const c of [].concat(calls)) { const name = (c as any)?.name; if (name) progress(String(name)); }
      for (const r of [].concat(resp)) { const s = (r as any)?.sources; if (Array.isArray(s)) { srcCount += s.length; progress(`${(r as any)?.name ?? "WebSearch"} found ${s.length} sources`, srcCount); } }
    }
    if (delta?.content !== undefined) {
      if (typeof delta.content === "string") content += delta.content;
      else if (delta.content && typeof delta.content === "object") contentObj = { ...(contentObj ?? {}), ...delta.content };
    }
    // Each source's published date, when the research response gives one (field names vary by API version).
    if (Array.isArray(delta?.sources)) sources = delta.sources.map((s: any) => ({ title: s.title ?? s.url, url: s.url, date: s.published_date ?? s.publishedDate ?? s.date ?? undefined }));
  };
  // One SSE line. "event: error" marks the next data line (or the event itself, if it has none) as an error.
  let event: string | undefined;
  const line = (raw: string) => {
    const l = raw.trim();
    if (!l) {
      if (event === "error" && !streamError) streamError = "error event";
      event = undefined;
      return;
    }
    if (l.startsWith("event:")) { event = l.slice(6).trim(); return; }
    if (!l.startsWith("data:")) return;
    const payload = l.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    try {
      handle(JSON.parse(payload), event);
    } catch {
      if (event === "error") streamError = payload.slice(0, 200); // an error event whose data isn't JSON
    }
  };
  // One streaming decoder, so a character split across two chunks is joined, not garbled.
  const dec = new TextDecoder("utf-8");
  for await (const chunk of stream) {
    buf += typeof chunk === "string" ? chunk : dec.decode(chunk as Uint8Array, { stream: true });
    let i: number;
    while (!streamError && (i = buf.indexOf("\n")) >= 0) {
      line(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
    if (streamError) break;
  }
  // Whatever is left without a final newline (a last error event must not pass as a finished search).
  if (!streamError) buf += dec.decode(); // any bytes held back at the end
  if (!streamError && buf.trim()) { line(buf); line(""); }
  else if (!streamError && event === "error") line("");
  if (streamError) throw new TavilyStreamError(streamError);
  let data = contentObj;
  if (!data && content) { try { data = JSON.parse(content); } catch { data = null; } }
  return { lane: "dossier", data, sources, raw: data ? undefined : clip(content, 4000) };
}

// ---------- Lane 2: news via /search ----------
const SOCIAL = ["facebook.com", "instagram.com", "tiktok.com", "x.com", "twitter.com"];
const NEWS_DOMAINS = ["thecity.nyc", "citylimits.org", "gothamist.com", "ag.ny.gov", "nydailynews.com", "nypost.com"];

export async function laneNews(ctx: LaneContext, progress: LaneProgress): Promise<NewsResult> {
  const street = ctx.address.split(",")[0];
  const q = [ctx.headOfficer, ctx.owner, street, "landlord tenants heat"].filter(Boolean).join(" ");
  progress("Searching NYC news");
  const r = await tvly().search(q, {
    topic: "news",
    timeRange: "month",
    searchDepth: "advanced",
    includeAnswer: "advanced",
    includeDomains: NEWS_DOMAINS,
    includeDomainsMode: "prefer",
    includeImages: true,
    excludeDomains: SOCIAL,
    maxResults: 8,
  });
  let results = r.results;
  if (results.length < 2) {
    // month+news can be empty for a single building; widen to year, general topic.
    progress("Widening to the past year");
    const r2 = await tvly().search(q, { timeRange: "year", searchDepth: "advanced", includeDomains: NEWS_DOMAINS, includeDomainsMode: "prefer", includeImages: true, excludeDomains: SOCIAL, maxResults: 8 });
    results = [...results, ...r2.results];
    if (!r.answer && r2.answer) r.answer = r2.answer;
    if (!r.images?.length) r.images = r2.images;
  }
  const rank = (u: string) => (NEWS_DOMAINS.some((d) => u.includes(d)) ? 0 : 1);
  results.sort((a, b) => rank(a.url) - rank(b.url) || b.score - a.score);
  const docs: SourceDoc[] = results.slice(0, 6).map((x) => ({ url: x.url, title: x.title, date: x.publishedDate, text: clip(x.content, 1200) }));
  const imgs = (r.images ?? []).map((i: any) => (typeof i === "string" ? { url: i } : i)).filter((i: any) => i?.url && /^https?:/.test(i.url) && !/logo|icon|avatar|sprite/i.test(i.url));
  const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const pick = imgs.find((i: any) => docs.some((d) => host(i.url).includes(host(d.url).split(".")[0]))) ?? imgs[0];
  const match = pick ? docs.find((d) => host(pick.url).includes(host(d.url).split(".")[0])) : undefined;
  const image = pick ? { url: pick.url, sourceUrl: match?.url } : undefined;
  progress(`${docs.length} articles`, docs.length);
  return { lane: "news", answer: r.answer, docs, image };
}

// ---------- Lane 3: tenant voices via /search + /extract ----------
export async function laneTenants(ctx: LaneContext, progress: LaneProgress): Promise<TenantsResult> {
  const street = ctx.address.split(",")[0];
  const q = `${street} ${ctx.borough ?? ""} apartment heat no heat tenants reviews ${ctx.headOfficer ?? ctx.owner ?? ""}`.replace(/\s+/g, " ").trim();
  progress("Searching tenant forums");
  const r = await tvly().search(q, {
    searchDepth: "advanced",
    includeDomains: ["reddit.com", "openigloo.com", "landlordwatchlist.com"],
    chunksPerSource: 3,
    maxResults: 6,
  });
  const urls = r.results.slice(0, 3).map((x) => x.url);
  progress(`Reading ${urls.length} pages`, r.results.length);
  const docs: SourceDoc[] = r.results.map((x) => ({ url: x.url, title: x.title, date: x.publishedDate, text: clip(x.content, 1500) }));
  if (urls.length) {
    try {
      const ex = await tvly().extract(urls, { query: "heat, boiler, radiator, hot water", chunksPerSource: 3, extractDepth: "basic", format: "text", timeout: 15 });
      for (const e of ex.results) {
        const d = docs.find((x) => x.url === e.url);
        const text = clip(e.rawContent, 2500);
        if (d) d.text = text; else docs.push({ url: e.url, title: e.title ?? undefined, text });
      }
    } catch (e) {
      if (isRefusal("tavily", e)) throw e; // out of credits / bad key / rate limit: the lane fails and the pause switch sees it
      console.error("[lane] extract:", (e as Error).message);
      progress("Couldn't read the full pages; using search snippets");
    }
  }
  return { lane: "tenants", docs: docs.slice(0, 5) };
}

// ---------- Lane 4: warm place tonight via /crawl ----------
export async function laneWarm(ctx: LaneContext, progress: LaneProgress, fallback?: WarmPlace): Promise<WarmResult> {
  progress("Crawling nyc.gov DHS");
  let docs: SourceDoc[] = [];
  try {
    const r = await tvly().crawl("https://www.nyc.gov/site/dhs/index.page", {
      instructions: "pages listing warming centers or Code Blue locations open tonight",
      maxDepth: 2,
      maxBreadth: 15,
      limit: 6,
      selectPaths: ["/site/dhs/.*"],
      chunksPerSource: 3,
      extractDepth: "basic",
      format: "text",
      timeout: 20,
      maxAgeHours: 0,
    } as any);
    docs = r.results.map((x) => ({ url: x.url, text: clip(x.rawContent, 1800) }));
    progress(`${docs.length} pages`, docs.length);
  } catch (e) {
    if (isRefusal("tavily", e)) throw e;
    console.error("[lane] crawl:", (e as Error).message);
    progress("Couldn't read nyc.gov right now");
  }
  const codeBlue = docs.find((d) => /code blue|warming cent|drop-in/i.test(d.text));
  let place: WarmPlace | undefined = fallback;
  if (!place && codeBlue) {
    // No hours here: the crawl found a page about Code Blue / drop-in sites, not this site's hours.
    place = { name: "NYC DHS Code Blue / drop-in information", address: ctx.borough ? `${ctx.borough}, NY` : "New York, NY", url: codeBlue.url, source: "tavily" };
  }
  return { lane: "warm", place, docs: docs.slice(0, 4) };
}

// The dossier (Tavily /research) runs longest; its rows are a second phase, so it gets a longer limit.
export const LANE_TIMEOUT_MS: Record<LaneId, number> = { dossier: 110000, news: 25000, tenants: 25000, warm: 25000, entity: 30000 };

// ---------- Lane 5: owner identity (Tavily Entity skill recipe) ----------
// Search the LLC with a second identifier (head officer / business address), then extract the pages
// that own the facts. Claude only fills fields those pages state (lib/agent/entity.ts).
export async function laneEntity(ctx: LaneContext & { businessAddress?: string }, progress: LaneProgress): Promise<EntityResult> {
  if (!ctx.owner) throw new Error("no registered owner to resolve");
  const second = ctx.headOfficer ?? ctx.businessAddress ?? ctx.address.split(",")[0];
  progress(`Resolving "${ctx.owner}"`);
  const r = await tvly().search(`"${ctx.owner}" ${second} New York owner principal`, { searchDepth: "advanced", maxResults: 6, chunksPerSource: 3 });
  const docs: SourceDoc[] = r.results.map((x) => ({ url: x.url, title: x.title, date: x.publishedDate, text: clip(x.content, 1200) }));
  const urls = r.results.slice(0, 3).map((x) => x.url);
  progress(`Reading ${urls.length} pages`, r.results.length);
  if (urls.length) {
    try {
      const ex = await tvly().extract(urls, { query: `${ctx.owner} owner principal officer member managing agent`, chunksPerSource: 3, extractDepth: "basic", format: "text", timeout: 15 });
      for (const e of ex.results) {
        const d = docs.find((x) => x.url === e.url);
        if (d) d.text = clip(e.rawContent, 2500);
      }
    } catch (e) {
      if (isRefusal("tavily", e)) throw e; // out of credits / bad key / rate limit: the lane fails and the pause switch sees it
      console.error("[lane] extract:", (e as Error).message);
      progress("Couldn't read the full pages; using search snippets");
    }
  }
  return { lane: "entity", docs: docs.slice(0, 6) };
}
