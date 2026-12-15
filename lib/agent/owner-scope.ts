// Web rows when the run has no owner on record (the city's registration lookup failed or found none). Owner-level
// claims ("the owner has 40 court cases", a third-party owner profile) can't be checked against anyone then, so only
// rows tied to this building's address are shown. Applied where rows are made (lib/agent/claude.ts) and again where
// they are shown (lib/agent/run.ts), so rows saved by a run that had an owner are not shown to one that has none.
import type { BuildingRecord, ReportRow } from "../types";
import type { LaneResult } from "../tavily/lanes";
import { normUrl, safeDecode } from "../url";

type RowLike = Pick<ReportRow, "label" | "value" | "url"> & { detail?: string; quote?: string; sourceName?: string; lane?: string };

const DIRS: Record<string, "e" | "w" | "n" | "s"> = { east: "e", e: "e", west: "w", w: "w", north: "n", n: "n", south: "s", s: "s" };
// Street types, each spelling mapped to one name, so "St" and "Street" agree and "Ave" and "Street" don't. Row, Plaza and
// the like are here so "Park Row" is not read as Park Avenue.
const TYPES: Record<string, string> = {
  st: "street", street: "street", ave: "avenue", av: "avenue", avenue: "avenue", rd: "road", road: "road", pl: "place", place: "place",
  blvd: "boulevard", boulevard: "boulevard", dr: "drive", drive: "drive", ct: "court", court: "court", ln: "lane", lane: "lane",
  ter: "terrace", terrace: "terrace", pkwy: "parkway", parkway: "parkway", concourse: "concourse", row: "row", plaza: "plaza",
  sq: "square", square: "square", way: "way", loop: "loop", walk: "walk", slip: "slip", circle: "circle", oval: "oval",
  expy: "expressway", expressway: "expressway", hwy: "highway", highway: "highway", tpke: "turnpike", turnpike: "turnpike",
};
const typeOf = (w: string | undefined) => TYPES[(w ?? "").toLowerCase().replace(/\.$/, "")];
const TYPE_WORDS = Object.keys(TYPES).join("|");
// Name words written two ways ("Ft." and "Fort"), stored in their long form.
const LONG: Record<string, string> = { st: "saint", ft: "fort", mt: "mount", dr: "doctor", jr: "junior" };
const ORDINALS = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth"];
// Capitalised words that may follow a street name without being part of another street's name.
const AFTER_OK = new Set(["bronx", "brooklyn", "manhattan", "queens", "staten", "new", "ny", "nyc", "apt", "apartment", "unit", "suite", "fl", "floor", "bldg", "building", "between", "near", "at", "and", "in", "on", "the", "is", "was", "has", "had", "tenants", "residents"]);

export type AddressKey = {
  house: string;
  street: string; // the first street-name word (kept for older callers)
  words?: string[]; // all street-name words in order ("fort", "washington")
  dir?: "e" | "w" | "n" | "s";
  type?: string;
  typeFirst?: boolean;
};

/**
 * The building's house number, street-name words, direction and street type, from the geocoder label ("616 WEST 184
 * STREET, New York, NY" gives 616, ["184"], west, street; "700 FORT WASHINGTON AVENUE" gives ["fort", "washington"]).
 * An ordinal is dropped from a numbered street ("145th" is "145"). "AVENUE A" has its type first.
 */
export function addressKey(label: string | undefined): AddressKey | undefined {
  const first = (label ?? "").split(",")[0].trim();
  const m = /^(\d+(?:-\d+)?[A-Z]?)\s+(.+)$/i.exec(first);
  if (!m) return undefined;
  let all = m[2].split(/\s+/).map((w) => w.replace(/\.$/, ""));
  // A direction word only when a street name follows ("SOUTH STREET" is a street called South).
  const dir = all.slice(1).some((w) => !typeOf(w)) ? DIRS[all[0].toLowerCase()] : undefined;
  if (dir) all = all.slice(1);
  const typeFirst = all.length > 1 && !!typeOf(all[0]) && !typeOf(all[1]) && !typeOf(all[all.length - 1]);
  const type = typeFirst ? typeOf(all[0]) : all.length > 1 ? typeOf(all[all.length - 1]) : undefined;
  const nameWords = typeFirst ? all.slice(1) : type ? all.slice(0, -1) : all;
  const words = nameWords.map((w) => { const l = w.toLowerCase().replace(/^(\d+)(?:st|nd|rd|th)$/, "$1"); return LONG[l] ?? l; }).filter(Boolean);
  if (!words.length) return undefined;
  return { house: m[1].toLowerCase(), street: words[0], words, ...(dir ? { dir } : {}), ...(type ? { type } : {}), ...(typeFirst ? { typeFirst } : {}) };
}

/** One street-name word as a pattern that accepts its usual spellings ("184" or "184th", "Ft." or "Fort", "S" or "South"). */
function wordRe(w: string): string {
  if (/^\d+$/.test(w)) return `(?:${w}(?:st|nd|rd|th)?${ORDINALS[+w] ? `|${ORDINALS[+w]}` : ""})`;
  const short = Object.keys(LONG).find((k) => LONG[k] === w);
  if (short) return `(?:${short}\\.?|${w})`;
  if (DIRS[w] && w.length > 1) return `(?:${w[0]}\\.?|${w})`;
  return w.replace(/[^a-z0-9]/g, ".");
}

/**
 * True when the text names this building: its house number, then only a direction (or the type, for "Avenue A"
 * streets), then all of its street-name words in order. A leading "Dr" and a trailing "Jr" may be left out. After the
 * name, a street type must agree with the building's ("3rd Ave" is not 3 Street; "Bay Ridge Ave" is not Bay Ridge
 * Parkway), and a further capitalised name word means another street ("Park Row", "Ocean View Ave", "Central Park
 * South"). A direction in the text must agree with the building's. When unsure, it does not match: a wrong drop only
 * hides a finding, a wrong match would show another building's.
 */
export function mentionsAddress(text: string, key: AddressKey): boolean {
  const orig = text.replace(/[‐-―]/g, "-");
  const t = orig.toLowerCase();
  if (t.length !== orig.length) return false; // a case change that shifts positions: can't read capitals safely
  const h = key.house.replace(/[-]/g, "[- ]?");
  const sep = "[\\s,-]{1,3}";
  const ws = key.words ?? [key.street];
  // A leading "Dr" and a trailing "Jr" are optional in the text; every other word is required, in order.
  const lead = ws.length > 1 && ws[0] === "doctor" ? `(?:${wordRe(ws[0])}${sep})?` : "";
  const tailOpt = ws.length > 1 && ws[ws.length - 1] === "junior";
  const core = ws.slice(lead ? 1 : 0, tailOpt ? -1 : undefined).map(wordRe).join(sep);
  const name = `${lead}${core}${tailOpt ? `(?:${sep}${wordRe("junior")})?` : ""}`;
  const dirRe = `(?:(east|west|north|south|[ewns])\\.?${sep})?`;
  const pre = key.typeFirst ? `(?:${TYPE_WORDS})\\.?${sep}` : "";
  const re = new RegExp(`(?<![\\d-])${h}(?![\\d])${sep}${dirRe}${pre}${name}(?![a-z0-9])(?:([\\s,]{1,3})([a-z]+)\\b(?:([\\s,]{1,3})([a-z]+)\\b)?)?`, "gi");
  for (const m of t.matchAll(re)) {
    const d = m[1] ? DIRS[m[1]] : undefined;
    // A direction in the text must be the building's; one the building doesn't have is another street ("40 West
    // Broadway" is not 40 Broadway).
    if (d && d !== key.dir) continue;
    if (!key.typeFirst && !afterOk(m, orig, key)) continue;
    return true;
  }
  return false;
}

/**
 * The words right after the matched street name. A comma (or nothing) ends the address. A street type must be the
 * building's (none when the building has none: "40 Broadway Terrace"); a direction after the name or its type is
 * another street ("100 Park Avenue South", "20 Sutton Place South"); a capitalised name word is another street too,
 * unless it is a borough, city or apartment word.
 */
function afterOk(m: RegExpMatchArray, orig: string, key: AddressKey): boolean {
  const [sep1, w1, sep2, w2] = [m[2], m[3], m[4], m[5]];
  if (!w1 || sep1.includes(",")) return true;
  const isDir = (w: string) => !!DIRS[w];
  const ty = typeOf(w1);
  if (ty) {
    if (ty !== key.type) return false;
    if (!w2 || sep2!.includes(",")) return true;
    return !isDir(w2) && !typeOf(w2);
  }
  if (isDir(w1)) return false;
  const at = m.index! + m[0].length - (w2 ? sep2!.length + w2.length : 0) - w1.length;
  const capital = /^\p{Lu}/u.test(orig.slice(at, at + 1));
  return !(capital && !AFTER_OK.has(w1)); // another street's name word
}

/** The cited page's text from the lane material (search and extract pages; the research lane has none per page). */
function pageText(url: string, lanes: LaneResult[]): string {
  const n = normUrl(url);
  for (const l of lanes) {
    if (l.lane === "dossier") continue;
    const d = l.docs.find((x) => normUrl(x.url) === n);
    if (d) return `${d.title ?? ""}\n${d.text ?? ""}`;
  }
  return "";
}

/**
 * The rows that may be shown for this building. With an owner on record, all of them. Without one, only rows tied to
 * the building's address (in the row, its link, or the page it cites) and drop-in center rows.
 */
export function ownerScopeFilter<R extends RowLike>(rows: R[], building: Pick<BuildingRecord, "owner" | "geo"> | undefined, lanes: LaneResult[] = []): R[] {
  if (!building || building.owner?.name) return rows;
  const key = addressKey(building.geo?.label);
  return rows.filter((r) => {
    if (r.lane === "warm") return true;
    if (!key) return false;
    const own = [r.label, r.value, r.detail, r.quote, r.sourceName, safeDecode(r.url ?? "").replace(/[-_/+]/g, " ")].filter(Boolean).join("\n");
    return mentionsAddress(own, key) || mentionsAddress(pageText(r.url, lanes), key);
  });
}
