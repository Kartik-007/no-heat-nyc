// Owner identity, following the Tavily Entity skill: fill only fields a fetched page states, leave the rest empty.
// The UI only shows web-found people whose names match an owner/officer contact on the HPD registration.
import Anthropic from "@anthropic-ai/sdk";
import type { Owner, OwnerProfile } from "../types";
import { ownerOfficerPeople, ownerOrgs, sameName } from "../names";
import { looksLikeOrg } from "./name-guard";
import type { EntityResult } from "../tavily/lanes";
import { registrationPeople } from "../client/owner";

export async function resolveOwner(
  owner: Owner,
  address: string,
  lane: EntityResult,
): Promise<OwnerProfile> {
  const client = new Anthropic();
  const model = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";
  const prompt = `Resolve the owner of ${address} into one verified record.
Registered owner (NYC HPD registration): ${JSON.stringify({ name: owner.name, headOfficer: owner.headOfficer, businessAddress: owner.businessAddress })}
Pages found and read by Tavily (the ONLY allowed sources):
${JSON.stringify(lane.docs).slice(0, 16000)}

Rules (Tavily Entity skill):
- Fill a field only from a page above that states it. Every person and company needs the URL of that page as source. Unknown stays empty. Never mix in a different company with a similar name.
- people: ONLY owners, members, principals and officers of the owner entity (max 5). Never list managing agents, management-company employees, site managers, superintendents or other building staff, even if a page names them.
- relatedCompanies: other companies the pages explicitly tie to the same owners or officers (max 5).
- summary: leave empty.
Reply with ONLY a JSON object: {"legalName":string,"people":[{"name","role","source"}],"relatedCompanies":[{"name","source"}],"summary":"","sources":[url]}`;
  const res = await client.messages.create({ model, max_tokens: 6000, messages: [{ role: "user", content: prompt }] });
  const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("no owner record");
  const p = JSON.parse(m[0]) as OwnerProfile;
  // Keep only items whose source URL Tavily actually returned.
  const known = new Set(lane.docs.map((d) => d.url));
  // People are kept only if they are owner/officer contacts on the HPD registration (same first and last name),
  // so the payload and the cache never carry anyone else's name.
  const allowed = ownerOfficerPeople(owner);
  // The role shown is the one on the HPD registration, never the model's wording.
  const reg = registrationPeople(owner);
  p.people = (p.people ?? [])
    .filter((x) => known.has(x.source) && allowed.some((a) => sameName(a, x.name)))
    .map((x) => ({ ...x, role: reg.find((r) => sameName(r.name, x.name))?.role ?? "Owner/officer on the HPD registration" }));
  // A "company" must contain an organisation word, and with organisation, street, common company and owner words removed
  // must hold no honorific and no first-and-last name that isn't a registered contact (see looksLikeOrg).
  const orgs = ownerOrgs(owner);
  p.relatedCompanies = (p.relatedCompanies ?? []).filter((x) => known.has(x.source) && looksLikeOrg(x.name ?? "", allowed, orgs));
  p.sources = (p.sources ?? []).filter((u) => known.has(u));
  p.legalName = p.legalName || owner.name;
  // "confirmed" is not decided by the model; the UI compares names against the HPD registration instead.
  p.confirmed = false;
  delete p.matchedOn;
  p.summary = undefined;
  return p;
}
