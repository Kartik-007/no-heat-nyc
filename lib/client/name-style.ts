// How names and labels are styled on screen. Registration names come in capitals ("ACME HOLDINGS LLC"); web finding
// labels come from Claude in all capitals or Title Case. Display only: the pack and what is sent to Claude are unchanged.
// Rule of thumb: when a word can't be recognised, it is left as it is (capitals stay capitals).

/** Abbreviations kept in capitals: agencies, legal suffixes, places, roman numerals. */
const ACRONYMS = new Set([
  "HPD", "NYC", "NY", "NYS", "NYCHA", "DOB", "DOF", "DHCR", "HCR", "HRA", "DHS", "DSS", "DEP", "FDNY", "NYPD", "OATH", "ECB", "ACRIS",
  "AG", "DA", "HUD", "US", "USA", "LLC", "LP", "LLP", "PLLC", "PC", "HDFC", "REIT", "JV", "NA", "MGMT", "CEO", "CFO", "COO",
  "BBL", "BIN", "AMI", "SRO", "TIL", "AEP", "II", "III", "IV", "VI", "VII", "VIII", "IX", "XI", "XII", "311", "NYU", "CUNY", "PO",
]);
/** Short words written in Title Case, not capitals (suffixes and street or name abbreviations). */
const TITLE_SUFFIX: Record<string, string> = {
  INC: "Inc", CORP: "Corp", CO: "Co", LTD: "Ltd", ASSOC: "Assoc", ST: "St", MT: "Mt", FT: "Ft",
};
/** Small words lowered inside a name ("BY THE BAY" -> "By the Bay"). Not "A", which may be an initial. */
const NAME_SMALL = new Set(["THE", "OF", "AND", "AT", "BY", "IN", "ON", "FOR", "TO", "AN"]);

// Two- and three-consonant starts that English words have. A short token that starts with any other run of consonants
// is read as an abbreviation and kept in capitals ("WFHA", "BX").
const ONSETS = new Set("CZ LL RH TS BL BR CH CL CR DR DW FL FR GL GN GR KN KL KR PH PL PR PS SC SH SK SL SM SN SP SQ ST SW TH TR TW WH WR".split(" "));
const ONSETS3 = new Set("SCH SCR SHR SPL SPR SQU STR THR CHR PHR".split(" "));
const isCons = (c: string) => /[A-Z]/.test(c) && !/[AEIOUY]/.test(c);
// Words whose only vowel is Y ("SKY", "GYM", "PSYCH"): a usual start before the Y and a short usual ending after it.
// "XYZ" is not one of them.
const Y_ONSET1 = new Set("B C D F G H J K L M N P R S T V W".split(" "));
const Y_CODA = new Set(["", "M", "N", "P", "T", "S", "L", "D", "CH", "TH", "NX", "ST", "MPH", "PT", "RD", "PH", "THM"]);
function yWord(t: string): boolean {
  const i = t.indexOf("Y");
  if (i < 1 || t.indexOf("Y", i + 1) >= 0) return false;
  const on = t.slice(0, i);
  const okOnset = on.length === 1 ? Y_ONSET1.has(on) : on.length === 2 ? ONSETS.has(on) : ONSETS3.has(on);
  return okOnset && Y_CODA.has(t.slice(i + 1));
}

/** True for an all-capitals token that looks like an abbreviation rather than a word ("WFHA", "MJB", "XYZ"). */
function looksAbbrev(t: string): boolean {
  if (ACRONYMS.has(t)) return true;
  if (!/^[A-Z]+$/.test(t)) return false;
  if (t.length === 1) return true; // an initial
  if (!/[AEIOU]/.test(t)) return !yWord(t); // Y is not a vowel here, except in words like "SKY"
  if (t.length <= 5 && isCons(t[0]) && isCons(t[1])) {
    if (isCons(t[2] ?? "")) return !ONSETS3.has(t.slice(0, 3));
    return !ONSETS.has(t.slice(0, 2));
  }
  return false;
}

/** Title case for one recognised word: O'BRIEN -> O'Brien, MCKINLEY -> McKinley. "MAC" words are left plain (Mack, Macy). */
function titleWord(core: string): string {
  // First letter up; after an apostrophe only in O'Brien-style names (one letter before it), never in OWNER'S.
  const w = core.toLowerCase().replace(/^([a-z])(['’][a-z])?/, (_m, a: string, b?: string) => a.toUpperCase() + (b ? b.charAt(0) + b.charAt(1).toUpperCase() : ""));
  return /^Mc[a-z]{2,}/.test(w) ? "Mc" + w.charAt(2).toUpperCase() + w.slice(3) : w;
}

type Mode = "title" | "lower" | "auto";
/** One all-capitals word part in readable form, or as it is when it can't be recognised. */
function styleCapsPart(p: string, mode: Mode): string {
  if (!/[A-Z]/.test(p)) return p; // numbers, "&"
  if (/^\W*(?:[A-Z]\.){1,4}[A-Z]?\W*$/.test(p)) return p; // dotted initials: "L.L.C.", "J.P."
  const core = p.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, "");
  if (!core) return p;
  if (/^\d+(ST|ND|RD|TH)$/.test(core)) return p.replace(core, core.toLowerCase()); // 2ND -> 2nd
  if (/\d/.test(core)) return p; // "1A", "B2"
  if (TITLE_SUFFIX[core]) return p.replace(core, TITLE_SUFFIX[core]);
  if (looksAbbrev(core)) return p;
  const lower = mode === "lower" || (mode === "auto" && COMMON.has(core.toLowerCase()));
  return p.replace(core, lower ? core.toLowerCase() : titleWord(core));
}

function styleCaps(text: string, mode: (index: number, core: string) => Mode): string {
  let i = 0;
  return text
    .split(/(\s+)/)
    .map((tok) => {
      if (/^\s+$/.test(tok) || !tok) return tok;
      const idx = i++;
      // parts joined by - or / are styled one by one ("SMITH-JONES", "HPD/DOB")
      return tok
        .split(/([-/])/)
        .map((part) => (part === "-" || part === "/" ? part : styleCapsPart(part, mode(idx, part.replace(/[^A-Z]/g, "")))))
        .join("");
    })
    .join("");
}

/**
 * Registration names shown in a readable form: "ACME HOLDINGS LLC" -> "Acme Holdings LLC", keeping abbreviations,
 * legal suffixes and initials in capitals ("WFHA REALTY" -> "WFHA Realty"). Names already in mixed case are unchanged.
 */
export function displayName(name: string): string {
  if (!name || name !== name.toUpperCase() || !/[A-Z]/.test(name)) return name;
  return styleCaps(name, (i, core) => (i > 0 && NAME_SMALL.has(core) ? "lower" : "title"))
    // JR and SR are Jr and Sr only at the end of a name or right before a company suffix ("SMITH JR LLC"); elsewhere
    // they may be initials ("JR REALTY LLC", "JR & SR LLC") and stay in capitals.
    .replace(/(?<=[A-Za-z0-9.]\s+)(?<!(?:&|\b[Aa][Nn][Dd])\s+)(JR|SR)(\.?)(?=,?\s*(?:LLC|LP|LLP|Inc|Corp|Co|Ltd)\b\.?|,?\s*$)/g, (_m, w: string, dot: string) => w.charAt(0) + w.charAt(1).toLowerCase() + dot);
}

// Everyday words. In a label only these are lowered; any other word (a name, a publication, a place) keeps a capital.
const COMMON = new Set(
  ("a an and the of on in at to for by from with about over under against after before into as or vs " +
    "lawsuit lawsuits suit suits sue sues sued suing motion motions case cases court courts record records report reports history " +
    "complaint complaints violation violations repair repairs fine fines order orders judgment judgments settlement settlements " +
    "hearing hearings eviction evictions inspection inspections inspector building buildings owner owners owner's " +
    "landlord landlords landlord's tenant tenants tenant's voice voices news story stories article articles post posts " +
    "heat hot water no lack outage outages boiler boilers rent rents stabilized vacate emergency public housing " +
    "management manager company companies property properties portfolio filed filing filings issued open closed " +
    "pending class immediately hazardous contempt list lists listed record's other related linked officer officers " +
    "head member principal agent registration registered business address addresses review reviews rating ratings " +
    "says said reports reported alleged alleges claims claim city state federal attorney general lawyers lawyer " +
    "listing listings profile page data on-site site sites unit units apartment apartments month months year years " +
    "winter winters season seasons lien liens program programs high low stop work permit permits fee fees debt debts " +
    "tax taxes arrears payment payments penalty penalties warrant warrants judge ruling rulings appeal appeals " +
    "ownership deed deeds sale sold mortgage loan loans foreclosure bankruptcy dispute disputes " +
    "problem problems issue issues condition conditions mold leak leaks pest pests rats mice elevator gas outage " +
    "backlog backlogs delay delays shortage petition petitions protest protests rally group groups association associations union unions letter letters").split(/\s+/),
);

/**
 * Web finding labels in sentence case. All capitals: everyday words are lowered, abbreviations stay, other words get
 * a capital ("HPD SUES ACME REALTY" -> "HPD sues Acme Realty"). Title Case: everyday words after the first are lowered,
 * names are kept ("Tenant On Hell Gate" -> "Tenant on Hell Gate"). Anything else is returned as it is.
 */
// Multi-word names of programmes, courts, lists and publications, kept capitalised in labels.
const PROPER_NAMES = [
  "Emergency Repair Program", "Alternative Enforcement Program", "Rent Guidelines Board", "Right to Counsel", "Supreme Court",
  "Housing Court", "Civil Court", "Court of Appeals", "Appellate Division", "Worst Landlords Watchlist", "Worst Landlord Watchlist",
  "Worst Landlord List", "Daily News", "New York Times", "New York Post", "City Limits", "Hell Gate", "Gotham Gazette",
  "Bronx Times", "Attorney General", "Public Advocate", "City Council", "Department of Buildings", "Housing Preservation and Development",
  "Tenant Protection Unit", "Who Owns What", "Housing Justice for All", "Legal Aid Society", "Met Council on Housing",
];
const PROPER_RE = new RegExp(`\\b(?:${PROPER_NAMES.map((n) => n.replace(/ /g, "\\s+")).join("|")})\\b`, "gi");
const PROPER_BY_KEY = new Map(PROPER_NAMES.map((n) => [n.toLowerCase(), n]));
const keepProper = (out: string, label: string) =>
  [...label.matchAll(PROPER_RE)].reduce((acc, m) => acc.slice(0, m.index) + (PROPER_BY_KEY.get(m[0].toLowerCase().replace(/\s+/g, " ")) ?? m[0]) + acc.slice(m.index! + m[0].length), out);

export function sentenceCase(label: string): string {
  const out = sentenceCaseWords(label);
  // Same length in and out (only letter case changes), so the positions found in the label hold in the output.
  return out.length === label.length ? keepProper(out, label) : out;
}

function sentenceCaseWords(label: string): string {
  if (!label || !/[A-Za-z]/.test(label)) return label;
  if (label === label.toUpperCase()) return styleCaps(label, (i) => (i === 0 ? "title" : "auto"));
  const words = label.split(/(\s+)/);
  const real = words.filter((w) => /[A-Za-z]/.test(w));
  const capped = real.filter((w) => /^[^A-Za-z]*[A-Z]/.test(w));
  if (real.length < 2 || capped.length < Math.ceil(real.length * 0.6)) return label; // not Title Case
  let seen = 0;
  return words
    .map((w) => {
      if (!/[A-Za-z]/.test(w)) return w;
      if (seen++ === 0) return w;
      const core = w.replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, "");
      // Only a capitalised everyday word is lowered ("Lawsuit"); "HPD", "McDonald" and unknown words stay.
      if (/^[A-Z][a-z']*$/.test(core) && COMMON.has(core.toLowerCase())) return w.replace(core, core.toLowerCase());
      return w;
    })
    .join("");
}
