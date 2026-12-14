import type { Owner, OwnerProfile } from "@/lib/types";
import { OWNER_OFFICER_ROLES, nameTokens, sameName } from "@/lib/names";

export type RegistrationPerson = { name: string; role: string; title?: string };

/** Owner and officer contacts as stated on the HPD registration (falls back to name + head officer for older records). */
export function registrationPeople(owner: Owner): RegistrationPerson[] {
  const list: RegistrationPerson[] = [];
  const seen = new Set<string>();
  const add = (name: string, role: string, title?: string) => {
    const k = `${nameTokens(name).join(" ") || name}|${role}`;
    if (!name || seen.has(k)) return;
    seen.add(k);
    list.push({ name, role, title });
  };
  if (owner.contacts?.length) {
    for (const c of owner.contacts) if (OWNER_OFFICER_ROLES[c.type]) add(c.name, OWNER_OFFICER_ROLES[c.type], c.title);
  } else {
    add(owner.name, "Owner");
    if (owner.headOfficer) add(owner.headOfficer, "Head officer");
  }
  return list;
}

/**
 * Web-found people kept only when their name matches an owner/officer contact on the registration
 * (same first and last full token; see sameName).
 * Anyone whose only tie is being an agent, site manager or management-company employee is dropped.
 */
export function matchedWebPeople(owner: Owner, profile: OwnerProfile): { name: string; role: string; source: string }[] {
  const reg = registrationPeople(owner);
  const out: { name: string; role: string; source: string }[] = [];
  const seen = new Set<string>();
  for (const p of profile.people ?? []) {
    if (!p.source) continue;
    const r = reg.find((x) => sameName(x.name, p.name));
    if (!r) continue;
    const k = `${r.name}|${p.source}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ name: r.name, role: r.role, source: p.source });
  }
  return out;
}
