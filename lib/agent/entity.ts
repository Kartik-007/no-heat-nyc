// Owner identity, following the Tavily Entity skill: confirm the entity with two identifiers,
// fill only fields a fetched page states, leave the rest empty.
import Anthropic from "@anthropic-ai/sdk";
import type { OwnerProfile } from "../types";
import type { EntityResult } from "../tavily/lanes";

export async function resolveOwner(
  owner: { name: string; headOfficer?: string; businessAddress?: string },
  address: string,
  lane: EntityResult,
): Promise<OwnerProfile> {
  const client = new Anthropic();
  const model = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";
  const prompt = `Resolve the owner of ${address} into one verified record.
Registered owner (NYC HPD registration): ${JSON.stringify(owner)}
Pages found and read by Tavily (the ONLY allowed sources):
${JSON.stringify(lane.docs).slice(0, 16000)}

Rules (Tavily Entity skill):
- confirmed = true only if two identifiers agree on a page: the LLC name plus the head officer name, the business address, or this building address. Say which in matchedOn.
- Fill a field only from a page above that states it. Every person and company needs the URL of that page as source. Unknown stays empty. Never mix in a different company with a similar name.
- people: principals, officers, members, managing agents (max 5). relatedCompanies: other LLCs tied to the same people (max 5).
- summary: one plain sentence on who is behind the owner, or empty.
Reply with ONLY a JSON object: {"legalName":string,"confirmed":boolean,"matchedOn":string,"people":[{"name","role","source"}],"relatedCompanies":[{"name","source"}],"summary":string,"sources":[url]}`;
  const res = await client.messages.create({ model, max_tokens: 6000, messages: [{ role: "user", content: prompt }] });
  const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("no owner record");
  const p = JSON.parse(m[0]) as OwnerProfile;
  // Keep only items whose source URL Tavily actually returned.
  const known = new Set(lane.docs.map((d) => d.url));
  p.people = (p.people ?? []).filter((x) => known.has(x.source));
  p.relatedCompanies = (p.relatedCompanies ?? []).filter((x) => known.has(x.source));
  p.sources = (p.sources ?? []).filter((u) => known.has(u));
  p.legalName = p.legalName || owner.name;
  return p;
}
