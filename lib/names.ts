// Person-name matching shared by the server (row and owner-profile filters) and the client (owner card).
import type { Owner } from "./types";

// HPD registration contact types that make someone an owner or officer of the building's owner.
// Agents, site managers, lessees and co-op shareholders are deliberately excluded.
export const OWNER_OFFICER_ROLES: Record<string, string> = {
  CorporateOwner: "Corporate owner",
  IndividualOwner: "Individual owner",
  JointOwner: "Joint owner",
  HeadOfficer: "Head officer",
  Officer: "Officer",
};

const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v"]); // generational: must agree
const IGNORED_SUFFIXES = new Set(["esq", "phd", "md"]); // professional: dropped
const HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "mx", "dr", "prof", "rev", "hon", "sr", "sra", "srta"]);

function simplify(s: string): string {
  return s
    .replace(/\([^)]*\)/g, " ") // "Mary Smith (tenant)" -> "Mary Smith"
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`]/g, "") // O'Neill -> oneill
    .replace(/[^a-z0-9\s,-]/g, " ")
    .replace(/\s*-\s*/g, "-"); // "Smith - Jones" -> "smith-jones" (a hyphenated surname is one token)
}

/**
 * A personal name split into tokens in reading order, without honorifics and generational suffixes.
 * "Smith, Robert, Jr" -> { tokens: ["robert", "smith"], suffix: "jr" }. Initials stay as one-letter tokens.
 */
export function parseName(name: string): { tokens: string[]; suffix?: string } {
  let parts = simplify(name ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  let suffix: string | undefined;
  parts = parts.filter((p) => {
    if (IGNORED_SUFFIXES.has(p)) return false;
    if (SUFFIXES.has(p)) { suffix = p; return false; }
    return true;
  });
  const ordered = parts.length === 2 ? `${parts[1]} ${parts[0]}` : parts.join(" ");
  let tokens = ordered.split(/\s+/).map((t) => t.replace(/^-+|-+$/g, "")).filter(Boolean);
  while (tokens.length && HONORIFICS.has(tokens[0])) tokens = tokens.slice(1);
  while (tokens.length && (SUFFIXES.has(tokens[tokens.length - 1]) || IGNORED_SUFFIXES.has(tokens[tokens.length - 1]))) {
    const t = tokens.pop()!;
    if (SUFFIXES.has(t)) suffix = t;
  }
  return { tokens, suffix };
}

/** Name tokens (see parseName), for display keys and debugging. */
export function nameTokens(name: string): string[] {
  return parseName(name).tokens;
}

const isInitial = (t: string) => t.length === 1;

/**
 * Same person? Conservative: any doubt means no.
 * - Both names need a full first and a full last name (two or more letters); the first and last tokens must be
 *   identical ("Bob" is not "Robert"; "Smith-Jones" is not "Jones"; initials-only names never match).
 * - Honorifics are ignored. Generational suffixes must agree: Jr vs Sr, or a suffix on one side only, is no match.
 * - Middle names: if both have them they must agree pairwise (an initial agrees with a name starting with it);
 *   if only one has a middle part, it may only be a single initial ("Robert A. Smith" = "Robert Smith").
 */
// A parenthesis or trailing comma part naming a relation or a staff role makes it a different person:
// "Gjok Paloka (son)", "Gjok Paloka, Manager".
const RELATION_NOTE =
  /\b(son|daughter|wife|husband|spouse|partner|brother|sister|father|mother|parent|child|nephew|niece|cousin|uncle|aunt|grand\w*|in-law|relative|family|widow|widower|staff|employee|assistant|aide|clerk|secretary|intern|porter|handyman|janitor|doorman|super|superintendent|manager|agent|worker|tenant|resident)\b/i;
function relationNote(name: string): boolean {
  const notes = [...(name.match(/\(([^)]*)\)/g) ?? []), ...name.split(",").slice(1)].join(" ");
  return RELATION_NOTE.test(notes);
}

export function sameName(a: string, b: string): boolean {
  if (relationNote(a) || relationNote(b)) return false;
  const x = parseName(a);
  const y = parseName(b);
  // A suffix on one side only, or two different suffixes, is not a match ("Gjok Paloka" is not "Gjok Paloka Jr.").
  if ((x.suffix || y.suffix) && x.suffix !== y.suffix) return false;
  const [tx, ty] = [x.tokens, y.tokens];
  if (tx.length < 2 || ty.length < 2) return false;
  const [fx, lx, fy, ly] = [tx[0], tx[tx.length - 1], ty[0], ty[ty.length - 1]];
  if ([fx, lx, fy, ly].some(isInitial)) return false;
  if (fx !== fy || lx !== ly) return false;
  const mx = tx.slice(1, -1);
  const my = ty.slice(1, -1);
  if (!mx.length && !my.length) return true;
  if (!mx.length || !my.length) {
    const m = mx.length ? mx : my;
    return m.length === 1 && isInitial(m[0]);
  }
  if (mx.length !== my.length) return false;
  return mx.every((t, i) => {
    const u = my[i];
    if (t === u) return true;
    if (isInitial(t) && !isInitial(u)) return u.startsWith(t);
    if (isInitial(u) && !isInitial(t)) return t.startsWith(u);
    return false;
  });
}

/** Person names of owner/officer contacts on the HPD registration (corporations excluded). */
export function ownerOfficerPeople(owner?: Owner): string[] {
  if (!owner) return [];
  if (owner.contacts?.length) {
    return owner.contacts
      .filter((c) => OWNER_OFFICER_ROLES[c.type] && c.type !== "CorporateOwner")
      .map((c) => c.name)
      .filter(Boolean);
  }
  return owner.headOfficer ? [owner.headOfficer] : [];
}

/** Organisation names on the registration (corporate owner). */
export function ownerOrgs(owner?: Owner): string[] {
  if (!owner) return [];
  const orgs = (owner.contacts ?? []).filter((c) => c.type === "CorporateOwner").map((c) => c.name);
  return [...new Set([owner.name, ...orgs].filter(Boolean))];
}
