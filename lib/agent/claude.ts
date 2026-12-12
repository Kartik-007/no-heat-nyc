// One Claude call: fact-check lane output into web rows, explain the verdict, write the action pack.
import Anthropic from "@anthropic-ai/sdk";
import type { ActionPack, BuildingRecord, HeatVerdict, LaneId, ReportRow, WarmPlace } from "../types";
import type { LaneResult } from "../tavily/lanes";

const TOOL = {
  name: "submit_report",
  description: "Submit the fact-checked tenant report.",
  input_schema: {
    type: "object" as const,
    properties: {
      rows: {
        type: "array",
        description: "Fact-checked web findings. Only claims directly supported by the provided source text. Max 10.",
        items: {
          type: "object",
          properties: {
            lane: { type: "string", enum: ["dossier", "news", "tenants", "warm"] },
            label: { type: "string", description: "Short label, e.g. 'AG lawsuit', 'Tenant on Reddit', 'News'" },
            value: { type: "string", description: "The finding in under 15 words" },
            detail: { type: "string" },
            date: { type: "string", description: "Source date if known" },
            sourceName: { type: "string", description: "Publication or site name, e.g. THE CITY, Reddit" },
            url: { type: "string", description: "Exact source URL from the provided material" },
            quote: { type: "string", description: "Verbatim text copied from the source supporting the claim" },
          },
          required: ["lane", "label", "value", "sourceName", "url"],
        },
      },
      explanation: { type: "string", description: "One plain-language paragraph (<=90 words) explaining what heat the tenant is owed right now and what the building record shows." },
      text311: { type: "string", description: "Ready-to-paste 311 heat complaint text, first person, <=80 words." },
      demandLetter: { type: "string", description: "Short demand letter to the landlord citing NYC Admin Code §27-2029 (68°F day when below 55°F outside, 62°F at night) and the building's record. Use [Your name] and [Apt] placeholders." },
      escalation: {
        type: "array",
        items: {
          type: "object",
          properties: { step: { type: "string" }, who: { type: "string" }, how: { type: "string" }, url: { type: "string" } },
          required: ["step", "who", "how"],
        },
      },
    },
    required: ["rows", "explanation", "text311", "demandLetter", "escalation"],
  },
};

function compactLanes(lanes: LaneResult[]) {
  return lanes.map((l) => {
    if (l.lane === "dossier") return { lane: l.lane, data: l.data ?? l.raw, sources: l.sources.slice(0, 12) };
    if (l.lane === "news") return { lane: l.lane, answer: l.answer, docs: l.docs };
    return { lane: l.lane, docs: l.docs };
  });
}

function compactBuilding(b?: BuildingRecord) {
  if (!b) return null;
  return {
    address: b.geo.label,
    owner: b.owner?.name,
    heatComplaints30d: b.heatComplaints30d,
    heatComplaintsSeason: b.heatComplaintsSeason,
    openHeatViolations: b.openHeatViolations,
    litigations: b.litigations,
    repeatSeasons: b.repeatSeasons,
    freezeScore: b.freezeScore,
    portfolioSize: b.portfolio?.length,
  };
}

export type ClaudeOut = { rows: ReportRow[]; explanation: string; pack: ActionPack };

export async function synthesize(args: {
  address: string;
  language: string;
  verdict?: HeatVerdict;
  building?: BuildingRecord;
  lanes: LaneResult[];
  warmPlace?: WarmPlace;
  mode?: "all" | "pack" | "rows";
}): Promise<ClaudeOut> {
  const mode = args.mode ?? "all";
  const keys = mode === "rows" ? ["rows"] : mode === "pack" ? ["explanation", "text311", "demandLetter", "escalation"] : TOOL.input_schema.required;
  const tool = {
    ...TOOL,
    input_schema: {
      type: "object" as const,
      properties: Object.fromEntries(Object.entries(TOOL.input_schema.properties).filter(([k]) => keys.includes(k))),
      required: keys,
    },
  };
  const task = mode === "rows" ? "Only produce rows." : mode === "pack" ? "Do not produce rows; write the explanation and action pack using the city record and any web findings." : "";
  const client = new Anthropic();
  const model = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";
  const prompt = `You help a NYC tenant with no heat. Address: ${args.address}.
Heat verdict (deterministic, trust it): ${JSON.stringify(args.verdict ?? null)}
City record: ${JSON.stringify(compactBuilding(args.building))}
Web research from Tavily (the ONLY allowed source for web rows):
${JSON.stringify(compactLanes(args.lanes)).slice(0, 24000)}

Rules:
- rows: fact-check every web claim against the provided text. Drop anything not supported, anything about a different building/owner, and anything whose URL is not in the material. Prefer verbatim quotes. Tenant quotes must be copied exactly. Max 8 rows, most damning first. Keep each field short (quote <= 40 words).
- Write explanation, text311, demandLetter and escalation in ${args.language}. Keep §27-2029 and numbers as is.
- escalation: 311 (https://portal.311.nyc.gov) → HPD (https://www.nyc.gov/site/hpd) → HP Action in Housing Court (https://www.nycourts.gov/courts/nyc/housing/hpactions.shtml) → tenant union / Met Council on Housing (https://www.metcouncilonhousing.org) → your City Council member (https://council.nyc.gov/districts/).
${task}
You MUST call the submit_report tool exactly once; do not answer in text.`;

  const res = await client.messages.create({
    model,
    max_tokens: 12000,
    tools: [tool],
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: prompt }],
  });
  const block = res.content.find((c) => c.type === "tool_use");
  let out: any;
  if (block && block.type === "tool_use") out = block.input;
  else {
    const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Claude returned no report");
    out = JSON.parse(m[0]);
  }

  if (process.env.AGENT_DEBUG) console.error("CLAUDE RAW", mode, res.stop_reason, JSON.stringify(res.usage), JSON.stringify(out).slice(0, 3000));
  // Keep only rows whose URL actually appears in the lane material.
  const known = new Set<string>();
  for (const l of args.lanes) {
    if (l.lane === "dossier") { l.sources.forEach((s) => known.add(s.url)); JSON.stringify(l.data ?? "").match(/https?:\/\/[^"\s,\]]+/g)?.forEach((u) => known.add(u)); }
    else l.docs.forEach((d) => known.add(d.url));
  }
  const now = new Date().toISOString();
  const rows: ReportRow[] = (out.rows ?? [])
    .filter((r: any) => r?.url && (known.has(r.url) || [...known].some((k) => k.startsWith(r.url) || r.url.startsWith(k))))
    .map((r: any, i: number) => ({
      id: `web-${i}`,
      kind: "web" as const,
      label: r.label,
      value: r.value,
      detail: r.detail,
      date: r.date,
      sourceName: r.sourceName,
      url: r.url,
      foundAt: now,
      lane: r.lane as LaneId,
      quote: r.quote,
    }));

  return {
    rows,
    explanation: out.explanation ?? "",
    pack: {
      language: args.language,
      text311: out.text311 ?? "",
      demandLetter: out.demandLetter ?? "",
      escalation: out.escalation ?? [],
      warmPlace: args.warmPlace,
    },
  };
}
