// Keeping private individuals' names out of what the app shows.
//
// 1. Declaration (main check). The Claude calls that write web rows and the action pack must also list every
//    individual person named or identifiable in what they wrote (`people`, with the role in which they appear).
//    Organisations, places, programmes and publications are not people. In code, a person is allowed only if they
//    are an owner/officer contact on the building's HPD registration (sameName in lib/names.ts, or exactly the name as
//    registered with an initial, "G Grossman", and then only if the declared role names no relative or staff member and
//    the name carries no honorific the registration doesn't) or a public official named in an official role (see
//    officialRole: the role begins with an office title; company, club and league roles are not official; President,
//    Commissioner, Judge and Speaker only in government forms; never for someone sharing a registered contact's
//    surname). Anyone else:
//    - in a web row: if the name appears only in the quote, the quote is dropped; otherwise the row is dropped;
//    - in the explanation, 311 text or letter: that text is replaced by the built-in template (lib/pack-template.ts).
// 2. Backstop (narrow, deterministic). Two patterns that are reliably personal, whatever the model declared:
//    a capitalised honorific followed by a name ("Ms. Brown", "Ms. J. Brown", "Ms. de la Cruz", "Sra. García"),
//    and a family or building-role word followed by a name ("his son, Tomas", "his son, T. Smith", "super Mike",
//    "Ask for Jose", "landlord Mike"). A name here is an optional capital initial, optional lower-case particles and a
//    capitalised word.
//    It never matches across a line break or sentence punctuation (a comma right after the role word is allowed).
//    The following word is NOT treated as a name when:
//    - it starts an owner/officer contact's full name ("Mr. Gjok Paloka"); a lone surname ("Mr. Paloka") is flagged,
//      because it can't say which family member is meant;
//    - it is part of an organisation: a word of the registered owner's name, or a capitalised run that contains an
//      organisation word ("manager Dardani Investment Group LLC");
//    - it is a place: the next few words include a street or institution word ("Dr. Martin Luther King Jr. Boulevard",
//      "Mother Gaston Blvd", "Mother Cabrini clinic");
//    - it is a heading or common word: a word from a fixed list of nouns and adjectives that follow role words in
//      labels and headings ("Tenant Reviews", "Resident Advisory Board", "Manager Response", "Ask for Emergency
//      Repairs"), a word of 7+ letters ending in -tion, -sion, -ness, -able or -ible ("Tenant Verification", "Manager
//      Unreachable"), or a day, month or other common word ("tenant Friday rally"). This is a list, not a plural-ending
//      rule, so a surname such as "Torres" or "Reyes" after a role word is still caught; a heading word that is not on
//      the list makes the row drop (the safe direction). The fact-check prompt asks for sentence-case labels
//      ("Tenant review"), which the backstop never reads as a name;
//    - it is on the NOT_A_NAME list ("Tenant Association", "Super Bowl", "Ask for Section 8").
//
// Limits: the declaration depends on the model listing every person; a name it misses is caught only if it follows
// an honorific or role word. Bare names ("Angela Brown, 67, said ...") rely on the declaration alone.
// Dropped names are never logged; callers log counts only.
import type { ReportRow } from "../types";
import { parseName, sameName } from "../names";
import { safeDecode } from "../url";

export type DeclaredPerson = { name?: string; role?: string };

// ---- Officials ----
// A public official may be named only when the declared role BEGINS with an office title (after optional qualifiers
// such as NYC, New York, State, U.S., former, then-, Housing Court) and contains no word for a relative, staff member,
// tenant, organizer, clerk, aide or spokesperson, and no company or club word. Titles that private bodies also use
// are narrowed: President / Vice President only in a government form ("U.S. President", "President of the United
// States", "Borough President"); Speaker only for a legislature; Commissioner and Judge only with a government body or
// court in the role, or as the bare title alone. Someone sharing a registered contact's surname never gets through
// this path (only by full-name match), since a relative of the owner can hold such a title only on paper.
const QUALIFIER =
  String.raw`(?:the|nyc|new york(?: city| state)?|ny|state|u\.?\s?s\.?|united states|federal|former|then-|then|acting|interim|outgoing|incoming|bronx|brooklyn|manhattan|queens|staten island|hpd|nypd|fdny|dob|dhs|nycha|city|county|housing court|civil court|supreme court|criminal court|family court|appellate|chief|deputy|district)`;
const TITLE =
  String.raw`(?:attorney general|public advocate|city council ?member|council ?member|council ?woman|council ?man|city council speaker|assembly speaker|speaker|mayor|deputy mayor|comptroller|governor|lieutenant governor|state senator|senator|assembly ?member|assembly ?woman|assembly ?man|commissioner|judge|justice of the [\p{L} ]*court|justice|borough president|vice president|president|congress ?member|congress(?:wo)?man|u\.?\s?s\.? representative|district attorney)`;
const OFFICIAL = new RegExp(String.raw`^((?:${QUALIFIER}[\s,]+)*)(${TITLE})\b(.*)$`, "iu");
const NOT_OFFICIAL =
  /\b(son|daughter|wife|husband|brother|sister|father|mother|nephew|niece|cousin|relative|family|staff|staffer|employee|assistant|aide|clerk|intern|spokes(?:person|man|woman)|press secretary|tenant|tenants|resident|organi[sz]er|super|superintendent|manager|agent|candidate|landlord|owner|building|association|contest|club|school)\b/iu;
// Company, club and league words: a role in a private body is not an official role ("President of Acme LLC").
const PRIVATE_BODY = /\b(llc|l\.l\.c|inc|corp|corporation|company|co\.|management|mgmt|group|realty|properties|holdings|partners|league|club|association|team|foundation|church|school|union)\b/iu;
const US = /\b(u\.?\s?s\.?|united states)\b/iu;
// Government bodies and courts that make "Commissioner" or "Judge" an official role.
const GOV_BODY =
  /\b(hpd|dob|nycha|dhs|nypd|fdny|doh|dohmh|dep|dot|hra|dcwp|dsny|doe|nyc|new york|state|federal|u\.?\s?s\.?|united states|city of|county|court|courts|department|dept|administration|agency|commission|board of elections|housing preservation|buildings|police|fire|health|sanitation|correction|homeless services|social services|environmental protection|transportation|consumer)\b/iu;
const GENERIC_ORG_TOKENS = new Set(["the", "and", "new", "york", "nyc", "of", "llc", "inc", "corp", "co", "group", "management", "realty", "properties", "company", "investment", "investments", "holdings", "associates", "partners", "bronx", "brooklyn", "manhattan", "queens", "housing", "development"]);

function officialRole(role: string, allowedOrgs: string[] = []): boolean {
  const r = role.trim().replace(/\s+/g, " ");
  const m = r.match(OFFICIAL);
  if (!m || NOT_OFFICIAL.test(r) || PRIVATE_BODY.test(r)) return false;
  // The registered owner organisation's own words ("President of Dardani ...").
  const low = r.toLowerCase();
  const orgTokens = allowedOrgs.flatMap((o) => o.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((t) => t.length > 2 && !GENERIC_ORG_TOKENS.has(t));
  if (orgTokens.some((t) => new RegExp(`(^|[^\\p{L}])${t}($|[^\\p{L}])`, "u").test(low))) return false;
  const qual = m[1].trim();
  const title = m[2].toLowerCase().replace(/\s+/g, " ");
  const rest = m[3].trim();
  // Events, shows and private competitions never make an office ("speaker at a hearing", "judge on a TV show").
  if (NOT_AN_OFFICE.test(r)) return false;
  if (title === "president" || title === "vice president") return US.test(qual) || /^,?\s*of the united states\b/i.test(rest);
  if (title === "commissioner") return GOV_BODY.test(`${qual} ${rest}`) || rest === "";
  // A judge of a named court: "Housing Court Judge", "Judge of/in/at the Bronx Civil Court", "U.S. District Judge".
  if (title === "judge") return rest === "" ? true : COURT_AFTER.test(rest) || (/court|federal|u\.?\s?s|district|appellate/i.test(qual) && !rest);
  // Bare "justice" only after a court qualifier ("Supreme Court Justice"), or as "Justice of the ... Court".
  if (title === "justice" && !/court/i.test(qual)) return false;
  // "Speaker" only as the office of a legislature: "Speaker of the City Council / Assembly / House / Senate"
  // ("City Council Speaker" and "Assembly Speaker" are separate titles).
  if (title === "speaker") return /^,?\s*of the (?:new york )?(?:city council|(?:state )?assembly|house(?: of representatives)?|(?:state )?senate)\b/i.test(rest);
  return true;
}
const NOT_AN_OFFICE =
  /\b(hearing|hearings|rally|meeting|event|show|tv|television|program|programme|pageant|contest|competition|panel|cook-?off|festival|fair|award|awards|game|tournament|conference|forum|debate|podcast|webinar|ceremony|gala)\b/iu;
const COURT_AFTER = /^,?\s*(?:of|in|at|on|for)\s+(?:the\s+)?(?:[\p{L}.\- ]+\s)?courts?\b/iu;

// Words in a declared role (or a parenthesis after the name) that make the person someone other than the registered
// contact, even with the same name.
const RELATIVE_OR_STAFF =
  /\b(son|daughter|wife|husband|spouse|partner|brother|sister|father|mother|parent|child|nephew|niece|cousin|uncle|aunt|grand\w*|in-law|relative|family|widow|widower|staff|staffer|employee|assistant|aide|clerk|secretary|intern|porter|handyman|janitor|doorman|super|superintendent|worker|spokes(?:person|man|woman))\b/iu;
const HONORIFIC_PREFIX = /^\s*(mr|mrs|ms|miss|mx|dr|prof|sr|sra|srta)\b\.?/iu;

/** True if this declared person may be named: an owner/officer contact, or a public official in that role. */
export function personAllowed(p: DeclaredPerson, allowedPeople: string[], allowedOrgs: string[] = []): boolean {
  const name = (p.name ?? "").trim();
  if (!name) return true;
  // A relative or staff word in the role, or in a parenthesis after the name, makes it someone else even when the name
  // equals a registered contact's ("Gjok Paloka (son)", role "son").
  const note = (name.match(/\(([^)]*)\)/g) ?? []).join(" ");
  if (RELATIVE_OR_STAFF.test(p.role ?? "") || RELATIVE_OR_STAFF.test(note)) return false;
  if (allowedPeople.some((a) => sameName(a, name))) return true;
  // Exactly as written on the registration (same tokens and suffix), even with an initial ("G Grossman"), but only
  // when the declared role names no relative or staff member and the declared name carries no honorific that the
  // registration does not ("Mrs. G. Grossman", "owner's wife" are someone else).
  const pn = parseName(name);
  const role = p.role ?? "";
  if (pn.tokens.length >= 2) {
    const exact = allowedPeople.find((a) => { const pa = parseName(a); return pa.suffix === pn.suffix && pa.tokens.join(" ") === pn.tokens.join(" "); });
    if (exact) {
      const h = name.match(HONORIFIC_PREFIX)?.[1]?.toLowerCase();
      const hReg = exact.match(HONORIFIC_PREFIX)?.[1]?.toLowerCase();
      return !h || h === hReg;
    }
  }
  // Same surname as a registered contact: only a full-name match counts (above), never an official-role claim.
  const last = pn.tokens[pn.tokens.length - 1];
  if (last && allowedPeople.some((a) => { const t = parseName(a).tokens; return t[t.length - 1] === last; })) return false;
  // A lone surname is never allowed for a private person: it can't say which family member is meant.
  return officialRole(role, allowedOrgs);
}

// ---- Backstop ----

// The name part: an optional initial ("J. Brown"), optional lower-case particles ("de la Cruz"), then a capitalised word.
const PARTICLES = String.raw`(?:(?:de|del|della|la|las|los|le|van|von|der|den|di|da|du|dos|das|el|al|bin|ben)[ \t]+)*`;
const NAME_PART = String.raw`((?:(\p{Lu})\.?[ \t]+)?${PARTICLES}(\p{Lu}[\p{L}'’\-]+))`;
const HONORIFIC = new RegExp(String.raw`(^|[^\p{L}])(Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Sr|Sra|Srta|MR|MRS|MS|DR)\.?[ \t]+${NAME_PART}`, "gu");
const ROLE = new RegExp(
  String.raw`\b(tenant association president|tenant (?:leader|organi[sz]er|activist)|association president|son|daughter|wife|husband|brother|sister|father|mother|nephew|niece|cousin|grandson|granddaughter|grandmother|grandfather|uncle|aunt|super|superintendent|manager|porter|handyman|janitor|doorman|tenant|resident|neighbou?r|landlady|landlord|ask for)\b,?[ \t]+(?:(?:named|called)[ \t]+)?${NAME_PART}`,
  "giu",
);
// Words that commonly follow a role word but are not names ("Tenant Association", "Super Bowl", "Ask for Section 8").
const NOT_A_NAME = new Set(
  `association associations union unions council coalition committee board organizing organizers organizer organization rights leader leaders
  protection act law laws program programme harassment assistance services service building buildings housing league alliance network
  group groups inc llc corp company co bowl storm blue code hpd nycha dob dhs nyc city state court office agency department
  advocates advocacy movement project fund center centre aid society legal section new yorker yorkers
  name names apt apartment apartments unit floor at in on of since from for and the this that i we my our here who
  monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december
  sincerely re attn dear regards thanks`
    .split(/\s+/)
    .filter(Boolean),
);
// Read ONLY for a link path, never for visible text: contractions and verbs that follow a role word in Title Case
// headline slugs ("Landlord_Wont_Fix_Boiler", "Landlord-Says-Heat-Is-Fixed"). In text they can be names ("super Will",
// "Ms. Still"), so the text guard keeps treating them as names. Not used after an honorific ("Mr-Will-Haldane").
const SLUG_NOT_A_NAME = new Set(
  `wont cant dont doesnt didnt isnt wasnt arent werent wouldnt couldnt shouldnt hasnt havent wants needs gets says will still finally again`
    .split(/\s+/)
    .filter(Boolean),
);
// Nouns and adjectives that follow a role word in headings and labels ("Tenant Reviews", "Manager Response").
const HEADING_WORDS = new Set(
  `review reviews report reports complaint complaints response responses comment comments unresponsive update updates rally rallies
  meeting meetings petition petitions voice voices story stories account accounts photo photos video videos post posts experience
  experiences testimony testimonies issue issues problem problems concern concerns rating ratings feedback survey surveys portal hotline
  guide protections outreach demand demands letter letters lawsuit lawsuits action actions alert alerts notice notices says said
  quote quotes claim claims account statement statements interview interviews protest protests strike strikes hearing hearings
  testimonial testimonials perspective perspectives satisfaction safety accountability responsiveness dispute disputes
  unreachable unresponsive unavailable responsible liable advisory engagement screening contact contacts info information
  emergency emergencies repair repairs spotlight unreachable absent missing heat hot water now help support relations portal directory
  watchlist watch list lists tips resources rights faq faqs hours office line services team teams council board liaison verification
  history profile background check checks portal turnover changes change notes summary portfolio portfolios
  displacement negligence hardship hardships fined fines fine fired ownership outrage bankruptcy settlement settlements
  eviction evictions violation violations`
    .split(/\s+/)
    .filter(Boolean),
);
const PLACE_WORDS = new Set(
  `blvd boulevard ave avenue av drive dr street st road rd place pl lane ln parkway pkwy expressway expy highway hwy way square sq plaza
  park church cathedral hospital school clinic houses house center centre library academy college university high bridge terrace court
  ct playground pool station hall`
    .split(/\s+/)
    .filter(Boolean),
);
// Common words in company names that are not personal names ("Workforce Housing Group", "Longacre Asset Management").
const COMPANY_FILLER = new Set(
  `asset assets housing royal family trust fund funds capital equity equities real estate home homes residential apartments apartment
  tower towers gardens garden heights manor village view vista east west north south bronx brooklyn queens manhattan staten island new
  york city nyc workforce community affordable global national american metro urban first united premier prime star golden empire
  liberty harbor river bay hill hills grand park parks lp llp llc inc ltd corp co and of the & sons brothers bros partners partnership`
    .split(/\s+/)
    .filter(Boolean),
);
const HONORIFIC_WORD = /^(mr|mrs|ms|miss|mx|dr|prof|sr|sra|srta)\.?$/i;

/**
 * True if a related company's name reads as an organisation and names no person who may not be named:
 * it must contain an organisation word (or be the registered owner itself), and after removing organisation words,
 * street and place words, numbers, common company words and the registered owner organisation's own words, what is left
 * must not hold an honorific, or two or more capitalised words (a first and last name) unless that name is a
 * registered owner/officer contact. "Arben Paloka LLC", "Ms. Rivera LLC" are dropped; "Casanova Realty LLC",
 * "Smith Family Trust" are kept (a single surname-like word is not read as a person).
 */
export function looksLikeOrg(name: string, allowedPeople: string[], allowedOrgs: string[] = []): boolean {
  const raw = name.split(/[\s,]+/).map((t) => t.replace(/[,]+$/, "")).filter(Boolean);
  const low = raw.map((t) => t.toLowerCase().replace(/\.$/, ""));
  const isOwner = allowedOrgs.some((o) => o.toLowerCase().trim() === name.trim().toLowerCase());
  if (isOwner) return true;
  if (!low.some((t) => ORG_WORDS.has(t))) return false;
  if (raw.some((t) => HONORIFIC_WORD.test(t))) return false;
  const ownerWords = new Set(allowedOrgs.flatMap((o) => o.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter(Boolean));
  const left = raw.filter((t, i) => {
    const w = low[i].replace(/['’]s$/, "");
    return /^\p{Lu}/u.test(t) && !/\d/.test(t) && !ORG_WORDS.has(w) && !PLACE_WORDS.has(w) && !COMPANY_FILLER.has(w) && !ownerWords.has(w) && !/^(st|ste|saint)$/.test(w);
  });
  if (left.length >= 2 && !allowedPeople.some((a) => sameName(a, left.join(" ")))) return false;
  return !textHasDisallowedPerson(name, [], allowedPeople, allowedOrgs);
}

const ORG_WORDS = new Set(
  `llc l.l.c inc incorporated corp corporation company co group management mgmt realty properties property associates holdings partners
  investment investments bank trust services enterprises development developers capital ventures equities lp llp`
    .split(/\s+/)
    .filter(Boolean),
);

// The role-word pattern uses the i flag; with /iu, \p{Lu} also matches lower case, so capitals are checked here.
const CAPITALISED = /^\p{Lu}/u;
const bare = (w: string) => w.toLowerCase().replace(/['’]s$/, "").replace(/\.$/, "");

// The words after position `at` on the same line (stops at a line break or sentence punctuation).
function wordsAfter(text: string, at: number, n: number): string[] {
  const rest = text.slice(at).split(/[\r\n]/)[0];
  const stop = rest.search(/[.!?;:](\s|$)/);
  const words: string[] = [];
  // Abbreviations such as "Jr." and "St." don't end the sentence: tokenise, then cut at the first real full stop.
  for (const t of rest.split(/[ \t,]+/).filter(Boolean)) {
    words.push(t);
    if (words.length >= n) break;
    if (/[!?;:]$/.test(t) || (/\.$/.test(t) && !/^(jr|sr|st|dr|ave|blvd|rd|mt|ft)\.$/i.test(t) && t.length > 3)) break;
  }
  void stop;
  return words;
}

const GENERATIONAL = new Set(["jr", "sr", "ii", "iii", "iv"]);

function startsAllowedFullName(words: string[], allowedPeople: string[], afterHonorific = false): boolean {
  for (let k = 2; k <= Math.min(4, words.length); k++) {
    const cand = words.slice(0, k).join(" ").replace(/['’]s$/, "");
    // A generational suffix right after the name that the registration doesn't have ("Gjok Paloka Jr.") is someone else.
    const next = (words[k] ?? "").replace(/[,.;:]+$/, "").toLowerCase();
    if (GENERATIONAL.has(next) && !allowedPeople.some((a) => sameName(a, `${cand} ${next}`))) continue;
    if (allowedPeople.some((a) => sameName(a, cand))) return true;
    // Exactly as registered, initials included ("landlord G Grossman" for registration "G Grossman"). Not after an
    // honorific: "Mrs. G. Grossman" may be someone else with the same initial.
    const pc = parseName(cand);
    const ct = pc.tokens.join(" ");
    if (!afterHonorific && allowedPeople.some((a) => { const pa = parseName(a); return pa.suffix === pc.suffix && pa.tokens.join(" ") === ct; })) return true;
  }
  return false;
}

// -tion / -sion words are heading nouns ("Tenant Verification"), except these surnames. Other endings (-able, -ness)
// are real surnames too often (Venable, Constable, Holness), so those headings are listed in HEADING_WORDS instead.
const HEADING_SUFFIX = /(tion|sion)$/;
const SUFFIX_SURNAMES = new Set(["mission", "passion", "mansion", "creation", "station"]);

function notAPerson(text: string, wordAt: number, word: string, allowedPeople: string[], allowedOrgs: string[], afterHonorific = false, slug = false): boolean {
  if (!CAPITALISED.test(word)) return true;
  const w = bare(word);
  const stem = w.length > 7 && w.endsWith("s") ? w.slice(0, -1) : w; // "Violations" -> "violation"
  // Right after an honorific a heading or place word is a surname ("Ms. Fine", "Mr. Post", "Ms. Hall"): those
  // exemptions apply only to words after a role word, or when a street or institution word follows (below).
  if (NOT_A_NAME.has(w)) return true;
  if (slug && !afterHonorific && SLUG_NOT_A_NAME.has(w)) return true;
  if (!afterHonorific && (HEADING_WORDS.has(w) || (stem.length > 6 && HEADING_SUFFIX.test(stem) && !SUFFIX_SURNAMES.has(stem)))) return true;
  const next = wordsAfter(text, wordAt, 6);
  if (startsAllowedFullName(next, allowedPeople, afterHonorific)) return true;
  // Organisation: part of the registered owner's name, or a capitalised run containing an organisation word.
  const orgTokens = new Set(allowedOrgs.flatMap((o) => o.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 2)));
  if (orgTokens.has(w) && !/['’]s$/.test(word)) return true;
  for (let i = 0; i < next.length; i++) {
    const t = next[i];
    const b = bare(t).replace(/[,.]$/, "");
    // After an honorific the name word itself never counts as a place ("Ms. Hall"); a following one does
    // ("Dr. Martin Luther King Jr. Boulevard").
    if (!(afterHonorific && i === 0) && (ORG_WORDS.has(b) || PLACE_WORDS.has(b))) return true;
    // A possessive ends the run: "Mr. Paloka's company" is a person's company, not an organisation name.
    if (/['’]s[,.]?$/.test(t)) break;
    if (!CAPITALISED.test(t) && !/^(jr|sr|st)\.?$/i.test(t) && !PLACE_WORDS.has(b)) break; // a lower-case word ends the run
  }
  return false;
}

/** Words the backstop treats as personal names in `text` (see the header). Empty if none. */
export function backstopNames(text: string | undefined, allowedPeople: string[], allowedOrgs: string[] = [], slug = false): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(HONORIFIC)) {
    const [, pre, hon, full, initial, w] = m;
    const hAt = m.index! + pre.length;
    // "Riverside Dr Manhattan": "Dr" right after a capitalised word or a number is a street, not a doctor.
    if (hon.toLowerCase() === "dr") {
      const before = text.slice(0, hAt).split(/[\r\n]/).pop()!.trimEnd(); // same line only
      if (/(\p{Lu}[\p{L}'’\-]*|\d+)$/u.test(before)) continue;
    }
    if (initial && !CAPITALISED.test(initial)) continue;
    const at = m.index! + m[0].length - full.length;
    if (!notAPerson(text, at, w, allowedPeople, allowedOrgs, true)) out.push(full);
  }
  for (const m of text.matchAll(ROLE)) {
    const [, , full, initial, w] = m;
    if (initial && !CAPITALISED.test(initial)) continue;
    const at = m.index! + m[0].length - full.length;
    if (!notAPerson(text, at, w, allowedPeople, allowedOrgs, false, slug)) out.push(full);
  }
  return [...new Set(out)];
}

// ---- Rows ----

const normText = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

/** Does this text contain the person's name (any name token of 2+ letters, as a whole word)? */
function mentions(text: string | undefined, name: string): boolean {
  if (!text) return false;
  const t = normText(text);
  return parseName(name).tokens.filter((x) => x.length >= 2).some((tok) => new RegExp(`(^|[^a-z0-9])${tok.replace(/[-]/g, "\\-")}($|[^a-z0-9])`).test(t.replace(/['’]/g, "")));
}

// ---- Link addresses ----
// A web row links to a page; its address can carry a person's name ("/people/jane-q-doe-4821", "/in/jane-doe"). The
// declaration and the backstop above read text, so the path is checked here: the declared names are looked for in it
// (via guardRows), and a path segment that is shaped like a name is checked against the same allowed people.

// Ordinary words seen in link addresses. A segment with any of these (or an organisation, place, heading or company
// word from the lists above) is not read as a name.
const SLUG_WORDS = new Set(
  `about us contact news article articles story stories blog post posts page pages index home search results tag tags topic topics
  category categories archive archives year month day html htm php aspx amp print share local metro nyc ny new york bronx brooklyn
  queens manhattan staten island city state tenant tenants landlord landlords owner owners building buildings property properties
  apartment apartments rent rental rentals lease housing heat hot water boiler no lack outage complaints complaint violation violations
  lawsuit lawsuits court courts case cases judge ruling order orders sues sued suing files filed filing fine fined fines settlement
  report reports review reviews rating ratings profile profiles listing listings details detail info data record records lookup
  street st avenue ave road rd place pl boulevard blvd drive parkway east west north south upper lower
  hpd dob nycha dhcr ag attorney general office mayor council department agency public advocate press release releases statement
  llc inc corp co lp company management mgmt realty holdings group partners associates trust capital ventures equities
  tenant-union union association coalition rights repairs repair emergency winter cold freezing families family residents
  the and of in on at for to from by with a an is are was were be its it this that what how why who when where
  2019 2020 2021 2022 2023 2024 2025 2026 2027`
    .split(/\s+/)
    .filter(Boolean),
);
// Path segments under which a page is about one person: people pages, contact and profile pages, owner and landlord
// pages, author pages, people-search and obituary sites ("/people/...", "/in/..." on LinkedIn, "/contact/nyc/<id>/...").
const PERSON_PATH = /^(?:people|person|persons|people-search|realestateagents|directory|name|names|find|profile|profiles|contact|contacts|officer|officers|principal|principals|owner|owners|landlord|landlords|author|authors|by|in|staff|team|agent|agents|realtor|realtors|broker|brokers|obituaries|obituary|user|users|member|members|directors?|executives?)$/i;
// Sites whose first path segment is a person's handle.
const SOCIAL_HOST = /(?:^|\.)(?:instagram\.com|facebook\.com|x\.com|twitter\.com|tiktok\.com|threads\.net)$/i;
// People-search and profile sites: every name-shaped segment there is about a person.
const PEOPLE_HOST = /(?:^|\.)(?:spokeo\.com|whitepages\.com|peoplefinders\.com|mylife\.com|peoplelooker\.com|radaris\.com|intelius\.com|truepeoplesearch\.com|fastpeoplesearch\.com|beenverified\.com|thatsthem\.com)$/i;
// Hyphenated NYC neighbourhood names, kept when a slug is written in capitals ("Bedford-Stuyvesant").
const NEIGHBOURHOODS = new Set(
  `bedford-stuyvesant port-richmond hunts-point mott-haven port-morris throggs-neck spuyten-duyvil van-cortlandt co-op-city marble-hill
  castle-hill clason-point morris-park morris-heights kingsbridge-heights fordham-manor university-heights mount-hope mount-eden
  pelham-bay pelham-parkway city-island bedford-park crotona-park claremont-village concourse-village west-farms westchester-square
  edgewater-park country-club east-harlem stuyvesant-town gramercy-park tudor-city battery-park-city two-bridges lower-east-side
  east-village west-village greenwich-village little-italy kips-bay turtle-bay sutton-place roosevelt-island murray-hill lenox-hill
  morningside-heights washington-heights hamilton-heights prospect-heights prospect-lefferts-gardens windsor-terrace borough-park
  bath-beach vinegar-hill clinton-hill east-new-york ocean-hill cypress-hills city-line starrett-city gerritsen-beach manhattan-beach
  ditmas-park prospect-park-south fort-greene cobble-hill carroll-gardens boerum-hill park-slope sunset-park bay-ridge dyker-heights
  red-hook coney-island brighton-beach sheepshead-bay mill-basin marine-park east-flatbush crown-heights ozone-park south-ozone-park
  richmond-hill jackson-heights forest-hills kew-gardens long-island-city far-rockaway howard-beach college-point middle-village
  rego-park fresh-meadows little-neck queens-village cambria-heights springfield-gardens rockaway-park breezy-point belle-harbor
  broad-channel st-albans port-ivory mariners-harbor todt-hill great-kills st-george west-brighton new-brighton`
    .split(/\s+/)
    .filter(Boolean),
);
// Words a people-search or obituary page adds after the name ("jane-doe_bronx-ny", "jane-doe-obituary").
const NAME_TAIL = new Set(["obituary", "obit", "ny", "nyc", "bronx", "brooklyn", "queens", "manhattan", "staten", "island", "new", "york", "us", "usa"]);

/**
 * Path segments of a link that read as a person's name (title-cased, "Jane Q Doe"). Empty if none. A segment is judged
 * only when it sits under a person page (PERSON_PATH, or a social site's handle) or is written like a name in capitals
 * ("Jane-Doe"); a lower-case headline, neighbourhood or publication slug elsewhere ("hunts-point", "hell-gate") is not.
 * File extensions, ids and one-word segments are never read as names.
 */
export function slugNames(url: string | undefined): string[] {
  if (!url) return [];
  let u: URL;
  try { u = new URL(url); } catch { return []; }
  const segs = u.pathname.split("/").map(safeDecode).filter(Boolean);
  const social = SOCIAL_HOST.test(u.hostname);
  const people = PEOPLE_HOST.test(u.hostname);
  const out: string[] = [];
  // Radaris-style pages split the name over segments ("/p/Jane/Doe/"): read the run of one-word segments as one.
  if (people) {
    const words = segs.filter((x) => /^\p{L}+$/u.test(x) && !PERSON_PATH.test(x) && x !== "p");
    if (words.length >= 2 && words.length <= 4 && segs.every((x) => /^\p{L}+$/u.test(x) || PERSON_PATH.test(x) || /^[\p{L}]+-[A-Z]{2}$/u.test(x))) segs.push(words.join("-"));
  }
  segs.forEach((seg, i) => {
    // A handle ("@jane.doe", or the first segment on a social site) is about a person, whatever the host.
    const handle = seg.startsWith("@") || (social && i === 0);
    const base = seg.replace(/^@/, "");
    const raw = handle ? base : base.replace(/\.[a-z0-9]{1,5}$/i, ""); // .html, .shtml, .page, .pdf
    if (/^\d/.test(raw)) return; // an address or an id ("2265-olinville-ave")
    if (/^[a-z0-9]{4}-[a-z0-9]{4}$/i.test(raw) && /\d/.test(raw)) return; // an Open Data id ("59kj-x8nc")
    const inPersonPage = people || segs.slice(0, i).some((x) => PERSON_PATH.test(x));
    // A handle or person-page segment written in CamelCase ("JaneDoe") is split into its words.
    const camel = (w: string) => (/^(?:\p{Lu}\p{Ll}+){2,}\p{Lu}*$/u.test(w) ? w.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2") : w);
    const parts = raw.split(/[-_.+\s]+/).flatMap((w) => (handle || inPersonPage ? camel(w).split(" ") : [w])).filter(Boolean);
    while (parts.length && /\d/.test(parts[parts.length - 1])) parts.pop(); // "jane-doe-4821", "jane-doe-a1b2c3"
    if (parts.some((t) => /[^\p{L}'’]/u.test(t))) return;
    const underPerson = handle || inPersonPage;
    // Written like a name: every word capitalised, the rest lower case, single capital initials allowed between
    // ("Jane-Doe", "Jane-Q-Doe"), on a path with no person page. A neighbourhood ("Bedford-Stuyvesant") is not one.
    const capsName =
      (parts.length === 2 || (parts.length === 3 && /^\p{Lu}$/u.test(parts[1]))) && // "Jane-Doe", "Jane-Q-Doe"; not a Title Case headline
      /^\p{Lu}\p{Ll}+$/u.test(parts[0]) && /^\p{Lu}\p{Ll}+$/u.test(parts[parts.length - 1]) &&
      parts.every((t) => /^\p{Lu}\p{Ll}*$/u.test(t)) &&
      !NEIGHBOURHOODS.has(parts.join("-").toLowerCase()) &&
      !parts.some((t) => PLACE_WORDS.has(t.toLowerCase()));
    if (!underPerson && !capsName) return;
    const toks = parts.map((t) => t.toLowerCase());
    if (underPerson) while (toks.length > 2 && NAME_TAIL.has(toks[toks.length - 1])) toks.pop();
    if (toks.length < 2 || toks.length > 4 || toks.filter((t) => t.length >= 2).length < 2) return; // one word is never judged
    const known = (t: string) => SLUG_WORDS.has(t) || ORG_WORDS.has(t) || PLACE_WORDS.has(t) || COMPANY_FILLER.has(t) || HEADING_WORDS.has(t) || NOT_A_NAME.has(t);
    if (toks.some(known)) return;
    out.push(toks.map((t) => t.charAt(0).toUpperCase() + t.slice(1)).join(" "));
  });
  return out;
}

// A name from a link ("Jane Okonkwo Reyes") against a written one ("Jane Okonkwo-Reyes"): a slug can't keep the hyphen.
const sameSlugName = (written: string, slug: string) => sameName(written, slug) || sameName(written.replace(/[-‐]/g, " "), slug);

/** True if the link's address names a person who may not be named (see slugNames; allowed as in personAllowed). */
export function slugHasDisallowedPerson(url: string | undefined, declared: DeclaredPerson[] | undefined, allowedPeople: string[], allowedOrgs: string[] = []): boolean {
  const ownerWords = new Set(allowedOrgs.flatMap((o) => o.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter(Boolean));
  const decl = (declared ?? []).filter((p) => p?.name);
  // A person the model declared and who may not be named, anywhere in the path ("/news/jane-doe-sues-landlord").
  const bad = decl.filter((p) => !personAllowed(p, allowedPeople, allowedOrgs));
  let path = "";
  try { path = safeDecode(new URL(url ?? "").pathname).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " "); } catch { /* not a URL */ }
  if (bad.some((p) => { const t = parseName(p.name!.replace(/[-‐]/g, " ")).tokens.filter((x) => x.length >= 2); return t.length >= 2 && t.every((x) => new RegExp(`(^| )${x}( |$)`).test(path)); })) return true;
  return slugNames(url).some((name) => {
    const toks = name.toLowerCase().split(" ");
    if (toks.every((t) => ownerWords.has(t) || t.length < 2)) return false; // the registered owner company's own words
    if (allowedPeople.some((a) => sameSlugName(a, name)) || startsAllowedFullName(name.split(" "), allowedPeople)) return false; // a registered owner or head officer
    // A public official the model declared in an official role, under the same name.
    if (decl.some((p) => sameSlugName(p.name!, name) && personAllowed(p, allowedPeople, allowedOrgs))) return false;
    return true;
  });
}

export type RawRow = ReportRow & { people?: DeclaredPerson[] };
export type GuardReport = { kept: number; quotesDropped: number; rowsDropped: number };

/**
 * Apply the declaration and the backstop to web rows. Checks label, value, detail, sourceName and quote.
 * Returns the rows without the `people` field.
 */
export function guardRows(rows: RawRow[], allowedPeople: string[], allowedOrgs: string[] = []): { rows: ReportRow[]; report: GuardReport } {
  const report: GuardReport = { kept: 0, quotesDropped: 0, rowsDropped: 0 };
  const out: ReportRow[] = [];
  for (const raw of rows) {
    const { people, ...r } = raw;
    // The link's address counts as visible text too (words joined by "-" or "_" read as spaces). Declared names are
    // matched in it in lower case. The backstop reads it in its own case, one path segment per line so a pattern never
    // runs across segments: "Ms-Jane-Doe-Speaks" and "Super-Mike-Fixed-It" are names; "Landlord_Wont_Fix_Boiler" is not
    // ("Wont" is on the slug-only SLUG_NOT_A_NAME list with other contractions).
    let path = "", pathLines = "";
    try {
      const segs = safeDecode(new URL(r.url).pathname).split("/").filter(Boolean);
      pathLines = segs.map((x) => x.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[-_+.]+/g, " ")).join("\n");
      path = pathLines.replace(/\n/g, " ").toLowerCase();
    } catch { /* not a URL */ }
    const body = [r.label, r.value, r.detail, r.sourceName, path];
    const bad = (Array.isArray(people) ? people : []).filter((p) => p && !personAllowed(p, allowedPeople, allowedOrgs)).map((p) => p.name ?? "");
    let dropRow = false;
    let dropQuote = false;
    for (const name of bad) {
      if (body.some((t) => mentions(t, name))) dropRow = true;
      else if (mentions(r.quote, name)) dropQuote = true;
      else dropRow = true; // declared but not found literally: can't tell where it is, so drop the row
    }
    if (body.slice(0, 4).some((t) => backstopNames(t, allowedPeople, allowedOrgs).length)) dropRow = true;
    if (backstopNames(pathLines, allowedPeople, allowedOrgs, true).length) dropRow = true; // the link path (slug word list)
    if (slugHasDisallowedPerson(r.url, people, allowedPeople, allowedOrgs)) dropRow = true;
    if (backstopNames(r.quote, allowedPeople, allowedOrgs).length) dropQuote = true;
    if (dropRow) {
      report.rowsDropped++;
      continue;
    }
    if (dropQuote && r.quote) {
      report.quotesDropped++;
      out.push({ ...r, quote: undefined });
    } else out.push(r);
  }
  report.kept = out.length;
  return { rows: out, report };
}

/** True if free text (explanation, 311 text, letter) names someone who is not allowed. */
export function textHasDisallowedPerson(text: string | undefined, declared: DeclaredPerson[] | undefined, allowedPeople: string[], allowedOrgs: string[] = []): boolean {
  if (!text) return false;
  const bad = (declared ?? []).filter((p) => p && !personAllowed(p, allowedPeople, allowedOrgs) && mentions(text, p.name ?? ""));
  return bad.length > 0 || backstopNames(text, allowedPeople, allowedOrgs).length > 0;
}
