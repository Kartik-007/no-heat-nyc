// Decide whether the geocoder's top hit is the building the person typed (pure function; no network).
// NYC GeoSearch (Pelias) always answers with its nearest guess (match_type "fallback", confidence 0.8 even for wrong
// streets), so its own match metadata can't tell a typo from an exact hit. What it does give us is its parse of the
// input (parsed_text: housenumber, street, locality, region, postcode), which we compare with each candidate.

export type GeoFeature = {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    label?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    borough?: string;
    postalcode?: string;
    addendum?: { pad?: { bbl?: string; bin?: string } };
  };
};
export type ParsedText = { housenumber?: string; street?: string; locality?: string; region?: string; postcode?: string; admin?: string };

export type Candidate = { label: string; geoLabel: string; bbl: string; bin?: string; lat: number; lng: number; borough: string; postalcode?: string };
export type GeoMatch = {
  status: "exact" | "ambiguous" | "none" | "outside";
  exact: boolean;
  candidates: Candidate[];
  message?: string;
};

export const MSG_NONE = "We couldn't find that address in NYC. Check the spelling, and include the borough.";
export const MSG_OUTSIDE = "No Heat NYC only covers buildings in the five boroughs.";

const BOROUGHS: [RegExp, string][] = [
  [/\bmanhattan\b/i, "Manhattan"],
  [/\b(?:the\s+)?bronx\b/i, "Bronx"],
  [/\bbrooklyn\b/i, "Brooklyn"],
  [/\bqueens\b/i, "Queens"],
  [/\bstaten\s+island\b/i, "Staten Island"],
];

const STATES = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR";
const STATE_NAMES = /\b(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|puerto rico)\b/i;
// Places people may type that are outside the five boroughs (nearby cities and big US cities).
const NON_NYC_CITIES = /\b(yonkers|mount vernon|new rochelle|white plains|hempstead|long beach|valley stream|elmont|hoboken|jersey city|newark|paterson|elizabeth|stamford|boston|philadelphia|chicago|los angeles|san francisco|washington dc|miami|atlanta|houston|dallas|seattle|baltimore|detroit)\b/i;

// NYC ZIP prefixes: Manhattan 100-102, Bronx 104, Staten Island 103, Brooklyn 112, Queens 110/111/113/114/116.
const NYC_ZIP = /^(10[0-4]|11[0-46])\d\d$/;

const ABBR: Record<string, string> = {
  ST: "STREET", STR: "STREET", AVE: "AVENUE", AV: "AVENUE", AVENU: "AVENUE", BLVD: "BOULEVARD", BL: "BOULEVARD", RD: "ROAD",
  PL: "PLACE", DR: "DRIVE", LN: "LANE", CT: "COURT", TER: "TERRACE", TERR: "TERRACE", PKWY: "PARKWAY", PKY: "PARKWAY",
  HWY: "HIGHWAY", EXPY: "EXPRESSWAY", SQ: "SQUARE", PLZ: "PLAZA", CONC: "CONCOURSE", CRES: "CRESCENT", TPKE: "TURNPIKE",
  E: "EAST", W: "WEST", N: "NORTH", S: "SOUTH", FT: "FORT", MT: "MOUNT",
};
const WORD_ORDINALS: Record<string, string> = {
  FIRST: "1", SECOND: "2", THIRD: "3", FOURTH: "4", FIFTH: "5", SIXTH: "6", SEVENTH: "7", EIGHTH: "8", NINTH: "9", TENTH: "10",
  ELEVENTH: "11", TWELFTH: "12",
};

export function normStreet(s: string | undefined): string {
  const toks = (s ?? "")
    .toUpperCase()
    .replace(/[.,'’#]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  return toks
    .map((t, i) => {
      if (/^\d+(ST|ND|RD|TH)$/.test(t)) return t.replace(/(ST|ND|RD|TH)$/, "");
      if (WORD_ORDINALS[t]) return WORD_ORDINALS[t];
      if (t === "ST" && i === 0 && toks.length > 1) return "SAINT"; // "St Marks Pl"
      if (t === "CENTRE") return "CENTER"; // the geocoder labels "Centre Street" as "Center Street"
      return ABBR[t] ?? t;
    })
    .join(" ");
}

export function normHouse(s: string | undefined): string {
  return (s ?? "").toUpperCase().replace(/\s+/g, "").replace(/–|—/g, "-");
}

/** The part of the input before the first comma, minus the house number: a fallback when the geocoder didn't parse. */
function fallbackParse(input: string): ParsedText {
  const first = input.split(",")[0].trim();
  const m = first.match(/^(\d+[A-Za-z]?(?:-\d+[A-Za-z]?)?)\s+(.+)$/);
  return m ? { housenumber: m[1], street: m[2] } : { street: first };
}

export function inputBorough(input: string): string | undefined {
  // Only after the street part, so "Queens Blvd" or "Brooklyn Ave" don't count as a borough.
  const rest = input.includes(",") ? input.slice(input.indexOf(",")) : input.replace(/^\s*\d[\w-]*\s+\S+\s+\S+/, "");
  for (const [re, b] of BOROUGHS) if (re.test(rest)) return b;
  return undefined;
}

export function isOutsideNyc(input: string, parsed?: ParsedText): boolean {
  const region = (parsed?.region ?? "").trim().toUpperCase();
  if (region && !["NY", "NEW YORK", "NYC", "N Y"].includes(region)) return true;
  const tail = input.includes(",") ? input.slice(input.indexOf(",")) : "";
  const stateCode = tail.match(/(?:,|\s)\s*([A-Za-z]{2})\.?(?:\s+\d{5}(?:-\d{4})?)?\s*$/)?.[1]?.toUpperCase();
  if (stateCode && stateCode !== "NY" && STATES.split(" ").includes(stateCode)) return true;
  if (STATE_NAMES.test(tail) && !/new york/i.test(tail)) return true;
  if (NON_NYC_CITIES.test(tail || input)) return true;
  const zip = parsed?.postcode ?? tail.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1];
  if (zip && !NYC_ZIP.test(zip)) return true;
  return false;
}

function titleCase(s: string) {
  return s
    .toLowerCase()
    .replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
    .replace(/(\d)(\p{Ll})\b/gu, (_, d, l) => d + l.toUpperCase()); // "350a" -> "350A"
}

export function toCandidate(f: GeoFeature): Candidate | null {
  const p = f.properties ?? {};
  const bbl = p.addendum?.pad?.bbl ?? "";
  const [lng, lat] = f.geometry?.coordinates ?? [NaN, NaN];
  if (!/^\d{10}$/.test(bbl) || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const borough = p.borough ?? "";
  const label = `${titleCase(p.name ?? p.label ?? "")}, ${borough}, NY${p.postalcode ? ` ${p.postalcode}` : ""}`;
  return { label, geoLabel: p.label ?? label, bbl, bin: p.addendum?.pad?.bin, lat, lng, borough, postalcode: p.postalcode };
}

export function candidateMatches(input: string, parsed: ParsedText | undefined, f: GeoFeature): boolean {
  const p = f.properties ?? {};
  const fb = fallbackParse(input);
  const house = normHouse(parsed?.housenumber ?? fb.housenumber);
  const street = normStreet(parsed?.street ?? fb.street);
  if (!house || !street) return false;
  if (house !== normHouse(p.housenumber)) return false;
  if (street !== normStreet(p.street)) return false;
  const b = inputBorough(input);
  if (b && p.borough && b !== p.borough) return false;
  const zip = parsed?.postcode ?? input.match(/,.*\b(\d{5})(?:-\d{4})?\b/)?.[1];
  if (zip && p.postalcode && zip !== p.postalcode) return false;
  return true;
}

/** Classify the geocoder's answer for this input. */
export function classify(input: string, parsed: ParsedText | undefined, features: GeoFeature[]): GeoMatch {
  if (isOutsideNyc(input, parsed)) return { status: "outside", exact: false, candidates: [], message: MSG_OUTSIDE };
  const usable = features.filter((f) => toCandidate(f));
  // One entry per tax lot (the geocoder often returns several addresses of the same building).
  const candidates: Candidate[] = [];
  for (const f of usable) {
    const c = toCandidate(f)!;
    if (!candidates.some((x) => x.bbl === c.bbl)) candidates.push(c);
  }
  candidates.splice(3);
  if (!candidates.length) return { status: "none", exact: false, candidates: [], message: MSG_NONE };
  const top = usable[0];
  const topExact = candidateMatches(input, parsed, top);
  // Another candidate on a different lot that also matches (e.g. "350 5th Ave" in Manhattan and Brooklyn) = ambiguous.
  const rival = usable.slice(1).some((f) => toCandidate(f)!.bbl !== candidates[0].bbl && candidateMatches(input, parsed, f));
  const exact = topExact && !rival;
  return { status: exact ? "exact" : "ambiguous", exact, candidates };
}

/**
 * Queens-style house numbers typed with a space ("37 06 82 St") are read by the geocoder as house 37 or 3706.
 * Returns the hyphenated form to try as well ("37-06 82 St"), or undefined.
 */
export function hyphenVariant(input: string): string | undefined {
  const m = input.trim().match(/^(\d{1,3})\s+(\d{1,4}[A-Za-z]?)\s+(\S.*)$/);
  if (!m) return undefined;
  return `${m[1]}-${m[2]} ${m[3]}`;
}

/** Merge a variant's answer into the main one: candidates de-duplicated by tax lot, never "exact" (the person picks). */
export function mergeVariant(main: GeoMatch, variant: GeoMatch): GeoMatch {
  if (main.status === "outside") return main;
  const candidates: Candidate[] = [];
  for (const c of [...variant.candidates, ...main.candidates]) if (!candidates.some((x) => x.bbl === c.bbl)) candidates.push(c);
  if (!candidates.length) return main;
  if (!variant.candidates.length) return main;
  return { status: "ambiguous", exact: false, candidates: candidates.slice(0, 3) };
}

/**
 * The building a run may start on: the exact match, or the candidate the person picked (its BBL must be among the
 * candidates for this same address). Undefined means "ask which building" (the route answers 409 with candidates).
 */
export function chooseBuilding(m: GeoMatch, pickedBbl?: string): Candidate | undefined {
  if (pickedBbl) return m.candidates.find((c) => c.bbl === pickedBbl);
  return m.exact ? m.candidates[0] : undefined;
}
