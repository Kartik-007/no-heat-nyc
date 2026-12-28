// Claude calls. Two modes:
// - "rows": fact-check the Tavily lane output into web rows (the only mode that sees web material).
// - "pack": explain the verdict and write the action pack from the heat verdict, the city record, the tenant's own
//   inputs and the drop-in center only. No web material goes into it, for any building.
import Anthropic from "@anthropic-ai/sdk";
import type { ActionPack, BuildingRecord, HeatVerdict, LaneId, ReportRow, WarmPlace } from "../types";
import type { LaneResult } from "../tavily/lanes";
import { ownerOfficerPeople, ownerOrgs } from "../names";
import { guardRows, textHasDisallowedPerson, type DeclaredPerson, type RawRow } from "./name-guard";
import { normUrl } from "../url";
import { ownerScopeFilter } from "./owner-scope";
import { complaintSource } from "../complaint-source";
import { complaintSentence, leadCount, leadWithNonDup } from "../complaint-count";

export { normUrl };

const PERSON_ITEM = {
  type: "object",
  properties: {
    name: { type: "string", description: "The person's name exactly as written (or a description such as 'the owner's son' if unnamed but identifiable)" },
    role: { type: "string", description: "The role in which they appear, e.g. 'head officer on the HPD registration', 'tenant', 'building manager', 'Attorney General'" },
  },
  required: ["name", "role"],
};

/** Shared instruction for the people declarations (also used by the name-guard test script). */
export const PEOPLE_RULE = `People declaration: for every row, "people" must list EVERY individual human being who is named or identifiable in that row's label, value, detail, sourceName or quote (a first name alone, a surname with a title such as "Ms. Brown", a name in capitals or lower case, a relative such as "the owner's son"), with the role in which they appear. Organisations, companies, LLCs, places, streets, neighbourhoods, buildings, programmes, laws, events, holidays and publications are NOT people and must not be listed. Use an empty array if nobody is named. "peopleNamed" does the same for the explanation, text311 and demandLetter you write. List people even if you think they are allowed; the app decides.`;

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
            label: { type: "string", description: "Short label in sentence case, e.g. 'AG lawsuit', 'Tenant on Reddit', 'Tenant review' (not 'Tenant Review')" },
            value: { type: "string", description: "The finding in under 15 words" },
            detail: { type: "string" },
            sourceName: { type: "string", description: "Publication or site name, e.g. THE CITY, Reddit" },
            url: { type: "string", description: "Exact source URL from the provided material" },
            quote: { type: "string", description: "Verbatim text copied from the source supporting the claim" },
            people: { type: "array", description: "Every individual person named or identifiable in this row (see the people declaration rule). Empty if none.", items: PERSON_ITEM },
          },
          required: ["label", "value", "sourceName", "url", "people"],
        },
      },
      explanation: { type: "string", description: "One plain-language paragraph (<=90 words) explaining what heat the tenant was owed at the time of the check (state that time, e.g. 'At Mon 9:46 AM, with 63°F outside, ...'; never 'right now', 'currently', 'tonight', 'today' or 'it is night') and what the building record shows." },
      text311: { type: "string", description: "Ready-to-paste 311 heat complaint text, first person, <=80 words. Follow the tenant-facts rules in the prompt." },
      demandLetter: { type: "string", description: "Short demand letter to the registered owner citing NYC Admin Code §27-2029 (68°F day when below 55°F outside, 62°F at night) and the building's record. Starts with the date given in the prompt. Addressed 'To: <name exactly as on the registration>' with no honorific and no 'Dear ...' line. No deadline other than 'immediately'. Follow the tenant-facts rules in the prompt." },
      peopleNamed: { type: "array", description: "Every individual person named in explanation, text311 and demandLetter (see the people declaration rule). Empty if none.", items: PERSON_ITEM },
      escalation: {
        type: "array",
        items: {
          type: "object",
          properties: { step: { type: "string" }, who: { type: "string" }, how: { type: "string" }, url: { type: "string" } },
          required: ["step", "who", "how"],
        },
      },
    },
    required: ["rows", "explanation", "text311", "demandLetter", "escalation", "peopleNamed"],
  },
};

function compactLanes(lanes: LaneResult[]) {
  return lanes.map((l) => {
    if (l.lane === "dossier") return { lane: l.lane, data: l.data ?? l.raw, sources: l.sources.slice(0, 12) };
    if (l.lane === "news") return { lane: l.lane, answer: l.answer, docs: l.docs };
    return { lane: l.lane, docs: l.docs };
  });
}

// Every number carries its exact meaning so the model cannot blur "complaints" into "heat complaints" or 0 into "unavailable".
function compactBuilding(b?: BuildingRecord) {
  if (!b) return null;
  const down = new Set(b.unavailable ?? []);
  const scored = !b.nycha && !down.has("complaints") && !down.has("violations") && !down.has("litigations") && !down.has("buildings");
  return {
    address: b.geo.label,
    apartmentsOnLot: b.units,
    buildingsOnTaxLot: b.lotBuildings,
    nychaPublicHousing: down.has("buildings") ? "UNKNOWN (the check did not respond)" : !!b.nycha,
    unavailableSections: b.unavailable ?? [],
    ownerOnHpdRegistration: down.has("registration") ? "UNAVAILABLE" : b.owner?.name,
    ...(down.has("complaints")
      ? { complaints: "UNAVAILABLE (the city's data service did not respond; this is not zero)" }
      : {
          heatOrHotWaterComplaintsToHpdLast30DaysIncludingDuplicates: b.heatComplaints30d,
          ofThoseNotFlaggedDuplicateByHpdLast30Days: b.heatComplaints30dNonDup,
          // Ready-made sentences (lib/complaint-count.ts): copy them as written. The non-duplicate count leads.
          last30DaysComplaintsSentence: complaintSentence(b.heatComplaints30d, b.heatComplaints30dNonDup, "in the last 30 days", complaintSource(b.complaintApartments30d, b.complaintBuildingWide30d)),
          last30DaysLeadCount: leadCount(b.heatComplaints30d, b.heatComplaints30dNonDup),
          heatOrHotWaterComplaintsToHpdSinceOct1IncludingDuplicates: b.heatComplaintsSeason,
          ofThoseNotFlaggedDuplicateByHpdSinceOct1: b.heatComplaintsSeasonNonDup,
          sinceOct1ComplaintsSentence: complaintSentence(b.heatComplaintsSeason, b.heatComplaintsSeasonNonDup, "since October 1"),
          sinceOct1LeadCount: leadCount(b.heatComplaintsSeason, b.heatComplaintsSeasonNonDup),
          priorWintersWithHeatOrHotWaterComplaintsOutOf5: b.repeatSeasons,
        }),
    ...(down.has("violations")
      ? { openViolations: "UNAVAILABLE (the city's data service did not respond; this is not zero)" }
      : {
          openViolationsForFailingToSupplyHeatOrHotWater: b.openHeatViolations,
          ofWhichHeat_27_2028_2029_2032: b.openHeatOnlyViolations,
          ofWhichHotWater_27_2031: b.openHotWaterViolations,
          ofWhichClassC: b.openHeatViolationsClassC,
          otherOpenHeatingSystemViolationsNotCountedAbove: b.otherHeatingViolations,
        }),
    hpdHousingCourtCases: down.has("litigations") ? "UNAVAILABLE (not zero)" : b.litigations,
    freezeScore0to100HigherIsWorse_notOfficial: scored ? b.freezeScore : "not scored",
    otherBuildingsSameOwnerName: b.portfolioUnavailable ? "UNAVAILABLE (not zero)" : b.portfolioCapped ? `at least ${b.portfolio?.length}` : b.portfolio?.length,
    ownerOnHpdRegistrationFound: b.registrationNone ? false : undefined,
  };
}

/** Fields whose text named a person who may not be named; the caller replaces them with the built-in template. */
export type NamedFields = { explanation?: boolean; text311?: boolean; demandLetter?: boolean };
export type ClaudeOut = { rows: ReportRow[]; explanation: string; pack: ActionPack; namedFields?: NamedFields };

// If several lanes returned the same page, the row is tagged with the first lane in this order.
const LANE_ORDER: LaneId[] = ["news", "tenants", "entity", "warm", "dossier"];

// A row that only restates the HPD registration ("Owner on record (HPD)", "Registered owner and head officer").
const OWNER_ONLY_LABEL =
  /^(?:the\s+)?(?:(?:building|property|registered|current|listed|corporate|llc|individual|joint)\s+)?(?:owners?|ownership|owner identity|landlord)(?:\s+(?:and|&)\s+(?:registered\s+)?(?:head\s+)?officers?)?(?:\s+(?:on|of)\s+record)?$|^(?:registered\s+)?(?:head\s+officers?|officers?\s+on\s+record)$/i;
export function ownerOnlyRow(r: { label?: unknown }): boolean {
  const l = String(r.label ?? "").replace(/\([^)]*\)/g, " ").replace(/[:.\-–—]+\s*$/, "").replace(/\s+/g, " ").trim();
  return OWNER_ONLY_LABEL.test(l);
}
// A row about something not found: the absence of search results or records about the building ("No lawsuits found",
// "Lawsuits: none found", "No articles", value "Not found"). "No" inside a finding stays ("No heat found during HPD
// inspection", "No permits on record for boiler work since 2019").
const SEARCH_NOUN =
  "(?:lawsuits?|suits?|cases?|court\\s+(?:records?|cases?|filings?)|(?<!\\bon\\s)records?|results?|coverage|news|articles?|stories|mentions?|reports?|posts?|reviews?|information|info|data|matches|hits|filings?|actions?|press|sources?|evidence)";
const NOT_FOUND = [
  /^\s*(?:none|nothing|not)\b[^.]{0,20}?\b(?:found|located|identified|available|on file)\b/i,
  // "No <search noun>" that ends there, or goes on to say the lookup found nothing ("No lawsuits found", "No articles",
  // "No court records for this building"). "No action by owner after court order" is a finding and stays.
  new RegExp(`^\\s*no\\s+(?:[\\w'-]+\\s+){0,2}?${SEARCH_NOUN}(?:\\s*[.!]?\\s*$|\\s+(?:were\\s+|was\\s+)?(?:found|located|identified|on record|on file|online|available|(?:for|about|on)\\s+(?:this|the)\\s+(?:building|owner|landlord|address|property)))`, "i"),
  /\b(?:none|nothing)\s+(?:was\s+|were\s+)?(?:found|located|identified)\b/i,
];
export function notFoundRow(r: { label?: unknown; value?: unknown }): boolean {
  const l = String(r.label ?? ""), v = String(r.value ?? "");
  return NOT_FOUND.some((re) => re.test(l) || re.test(v));
}
// Apartment or unit identifiers ("Apt 6A", "apartment 3D", "unit 4", "apts 1D, 3A", "apartments: 1R", "the tenant in
// 4C", "a 6th floor rear apartment"). A count ("from 20 apartments") has the number before the word and is fine. Room
// and suite are not apartment words ("Part F, Room 503", "Suite 400" in a business address are kept).
const UNIT_WORD = "(?:[Aa][Pp][Tt][Ss]?|APTS?|[Aa]partments?|APARTMENTS?|[Uu]nits?|UNITS?)";
const UNIT_ID = new RegExp(`\\b${UNIT_WORD}\\.?\\s*(?:#|[Nn]o\\.?|[Nn]umbers?)?\\s*[:#]?\\s*[A-Z]{0,2}-?\\d{1,4}-?[A-Za-z]{0,2}\\b`, "u");
// A letter alone ("Apartment B") only after the singular word.
const UNIT_LETTER = /\b(?:[Aa][Pp][Tt]|APT|[Aa]partment|APARTMENT|[Uu]nit|UNIT)\.?\s*#?\s*[A-Z]{1,2}(?![\p{L}\d])/u;
const HASH_UNIT = /(^|\s)#\s?\d{1,4}[A-Z]{1,2}\b/;
// A person or household word, then in/of/from and a unit code: "the tenant in 4C", "tenants of 6A", "the woman in 5G".
const PERSON_IN_UNIT =
  /\b(?:tenants?|residents?|famil(?:y|ies)|household|neighbou?rs?|wom[ae]n|m[ae]n|mother|father|parents?|kids?|children|child|people|occupants?|couple|senior|elderly|someone|those|he|she|they|we|I|who\s+lives?)\b(?:\s+\w+){0,2}?\s+(?:in|of|from|at)\s+(?:#\s?)?(?:\d{1,4}-?[A-Z]{1,2}|[A-Z]{1,2}-?\d{1,4})(?![\p{L}\d])/u;
// A floor-position apartment: "6th floor rear apartment", "top-floor rear apartment", "basement apartment",
// "the 4th fl. apt", "her third-floor walk-up".
const ORD = String.raw`(?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|top|ground|basement|garden|cellar|parlor)`;
const FLOOR = String.raw`(?:floor|fl\.?)`;
const FLOOR_UNIT = new RegExp(String.raw`\b${ORD}(?:[\s-]+${FLOOR})?(?:[\s-]+(?:front|rear|back|side|corner|left|right))?[\s-]+(?:apartment|apt|unit|walk-?up)s?\b`, "i");
// An apartment word, then "on the <floor>": "the apartment on the 5th floor", "the corner apartment on the top floor".
const UNIT_ON_FLOOR = new RegExp(String.raw`\b(?:apartment|apt|unit)\.?\s+on\s+the\s+${ORD}\s+${FLOOR}`, "i");
// A person or household word, then "on the <floor>": "a tenant on the sixth floor", "the family on the 4th floor, rear".
const PERSON_ON_FLOOR = new RegExp(String.raw`\b(?:tenants?|residents?|famil(?:y|ies)|household|neighbou?rs?|wom[ae]n|m[ae]n|mother|father|couple|occupants?|kids?|children|she|he|they)\b(?:\s+\w+){0,2}?\s+on\s+the\s+${ORD}\s+${FLOOR}`, "i");
// A unit code after in/at/of, hyphenated or a penthouse code: "in 3-F", "PH-B has had no heat", "at PH2".
const CODE_AFTER_PREP = /\b(?:in|at|of)\s+(?:\d{1,3}-[A-Z]{1,2}|[A-Z]-\d{1,3})(?![\p{L}\d])/u;
const PENTHOUSE = /\bPH-?(?:[A-Z]|\d{1,2})(?![\p{L}\d])/u;
// An SRO room: "room 4B" (digits plus a letter); "Room 503" and "Room 1100" are offices or courtrooms and are kept.
const ROOM_UNIT = /\b[Rr]oom\s+#?\d{1,4}-?[A-Z](?![\p{L}\d])/u;
// "the super's apartment".
const STAFF_UNIT = /\b(?:super(?:intendent)?|porter|janitor|landlord|owner)['’]s\s+(?:apartment|apt|unit)\b/i;
export function mentionsUnit(text: unknown): boolean {
  const t = String(text ?? "");
  return [UNIT_ID, UNIT_LETTER, HASH_UNIT, PERSON_IN_UNIT, FLOOR_UNIT, UNIT_ON_FLOOR, PERSON_ON_FLOOR, CODE_AFTER_PREP, PENTHOUSE, ROOM_UNIT, STAFF_UNIT].some((re) => re.test(t));
}
/** A published date as YYYY-MM-DD, or undefined if there is none or it can't be read. */
function isoDate(d?: string): string | undefined {
  if (!d) return undefined;
  const t = Date.parse(d);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : undefined;
}
// Old-pattern counts ("167 ... (72 not flagged as duplicates)") are rewritten whole to lead with the non-duplicate count;
// any other "(N not flagged as duplicates)" says who flagged them.
export function hpdDuplicates(t: string): string {
  return leadWithNonDup(t);
}

export async function synthesize(args: {
  address: string;
  unit?: string; // already sanitized by the caller
  today?: string; // today's date in New York, written out
  indoorF?: number;
  language: string; // of the explanation and escalation; text311 and demandLetter are always in English
  verdict?: HeatVerdict;
  building?: BuildingRecord;
  lanes?: LaneResult[]; // rows mode only; ignored in pack mode
  // rows mode: every lane of the building's bundle, used only to tag each row's lane, so a page that news and the
  // dossier both returned is tagged the same whichever phase checks it. Defaults to `lanes`.
  tagLanes?: LaneResult[];
  shownRows?: ReportRow[]; // rows mode: rows already on screen (phase 1), so the same story isn't added twice
  warmPlace?: WarmPlace;
  mode: "pack" | "rows";
}): Promise<ClaudeOut> {
  const mode = args.mode;
  // The action pack never sees web material (it may name private people); only the fact-check does.
  const lanes = mode === "rows" ? args.lanes ?? [] : [];
  const keys = mode === "rows" ? ["rows"] : ["explanation", "text311", "demandLetter", "escalation", "peopleNamed"];
  const tool = {
    ...TOOL,
    input_schema: {
      type: "object" as const,
      properties: Object.fromEntries(Object.entries(TOOL.input_schema.properties).filter(([k]) => keys.includes(k))),
      required: keys,
    },
  };
  const task = mode === "rows" ? "Only produce rows." : "Write the explanation and action pack from the heat verdict, the city record and the tenant facts only.";
  const client = new Anthropic();
  const model = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";
  const unitLine = args.unit
    ? `- The tenant's apartment is "${args.unit}". Use it in text311 and in the demandLetter (e.g. "Apt ${args.unit}").`
    : `- The tenant gave no apartment number. Do not mention an apartment number at all: no "[Apt]" or any other apartment placeholder; write those sentences without one.`;
  const indoorLine =
    args.indoorF != null
      ? `- The tenant measured ${args.indoorF}°F inside the apartment. You may state that reading.`
      : `- The tenant did not measure the indoor temperature. Do not state or imply any indoor temperature reading (no "my apartment is below 68°F" or any number); say only that there is no heat or not enough heat.`;
  const tenantFacts = `Tenant facts (only state what the tenant actually provided; never invent facts about the tenant):
${unitLine}
${indoorLine}
- demandLetter: put this exact date on its first line: ${args.today ?? "today's date"}. Never write a "[Date]" placeholder.
- The tenant's name and contact details are not known: leave blanks in square brackets for the signature and sender line: "[Your name]" and "[Your phone/email]".
- Do not claim a 311 complaint has already been filed. You may say the tenant is filing one, with a blank for the number (e.g. "311 service request number: [________]").`;
  const b = args.building;
  const nychaRules = b?.nycha
    ? `
NYCHA PUBLIC HOUSING: this building is NYCHA public housing. NYCHA heat complaints are NOT in the HPD data, so the city record above can look clean when it is not; never call the building's record clean or say it has few complaints.
- text311 becomes a report to NYCHA (first person, ready to read to NYCHA's Customer Contact Center at 718-707-7771 or paste into the MyNYCHA app). Do not tell the tenant to file with 311 or HPD.
- demandLetter is addressed to NYCHA property management for the development, not a private landlord.
- escalation starts with NYCHA's Customer Contact Center (718-707-7771, 24/7, or the MyNYCHA app; https://www.nyc.gov/site/nycha/residents/customer-contact-center.page). Do not list 311 or HPD as the first step.`
    : "";
  const nychaUnknown = !!b?.unavailable?.includes("buildings");
  const nychaUnknownRule = nychaUnknown
    ? `
BUILDING TYPE UNKNOWN: the check for whether this is NYCHA public housing did not respond. Write the pack for a private building as usual, but add one sentence to the explanation and one escalation note saying: if this is a NYCHA building, report the heat problem to NYCHA's Customer Contact Center at 718-707-7771 (24/7) or in the MyNYCHA app (https://www.nyc.gov/site/nycha/residents/customer-contact-center.page) instead of 311.`
    : "";
  const allowedPeople = ownerOfficerPeople(b?.owner);
  const allowedOrgs = ownerOrgs(b?.owner);
  const namesRule = `- Naming people: a row, quote, explanation or letter may name an individual ONLY if that person is one of these owner/officer contacts on the HPD registration: ${JSON.stringify(allowedPeople)}. Anyone else (building managers, supers, agents, relatives, tenants, neighbours) is referred to by role only ("a building manager", "a tenant"), with no name and no age. If a verbatim quote contains another individual's name, do not use the quote; write a short paraphrase without the name instead and leave "quote" empty. Organisations (e.g. ${JSON.stringify(allowedOrgs.slice(0, 2))}), publications, and public officials acting in their official role may be named.`;
  const unavailableRule = b?.unavailable?.length
    ? `\n- These city data sections are UNAVAILABLE because the city's data service did not respond: ${b.unavailable.join(", ")}. Unavailable is NOT zero: never say the building has no complaints, no violations or no court cases for an unavailable section; just leave it out.`
    : "";
  const v = args.verdict;
  const when = v ? `At ${v.nowNYC}, with ${v.outdoorF}°F outside` : "At the time of the check";
  // When heat was not required at the time of the check, the tenant's own 311 text and letter must not undercut them.
  const notRequiredRule =
    v && !v.required
      ? `
- At the time of the check heat was NOT legally required. Only the explanation says so (with the time and outdoor temperature). text311 and demandLetter must NOT mention the time of the check, the outdoor temperature, or that heat "was not required"; they state the legal rule (68°F during the day when it is below 55°F outside, 62°F at night, October 1 to May 31) and that heat has not been provided when the law requires it.`
      : "";
  const owner = b?.owner;
  const to = b?.nycha ? "NYCHA property management for the development" : owner?.name ? `"To: ${owner.name}"${owner.headOfficer ? ` (you may add a line "Attn: ${owner.headOfficer}")` : ""}` : `"To the owner:"`;
  const numbersRule = `- Numbers: cite complaint numbers with their exact meaning and say "heat or hot water", not just "heat". Complaint counts lead with the number HPD did not flag as duplicates, with the total including duplicates as the detail. When you cite those counts, use the city record's last30DaysComplaintsSentence and sinceOct1ComplaintsSentence (for example "72 heat or hot water complaints to HPD in the last 30 days, not counting ones HPD flagged as duplicates (167 including duplicates), from 21 apartments and building-wide"). In English text, copy them exactly as written. In text written in another language, translate them faithfully and keep their order: the count HPD did not flag as duplicates first, then the total including duplicates, with HPD named as the one that flagged the duplicates. Never lead with the total including duplicates, and never change the numbers. Never write "from 0 apartments" or "some of them building-wide". In text311 and demandLetter, cite only counts above zero: leave out a complaint count whose lead count (last30DaysLeadCount, sinceOct1LeadCount) is zero, and any other count that is zero (no "0 open violations"); only the explanation may say there are none. Cite violations as "open violations for failing to supply heat or hot water". Never add the "other heating-system" violations into that number. If buildingsOnTaxLot is more than 1, say the counts cover all buildings on the tax lot.`;
  const packRules = `- Write explanation and escalation in ${args.language}. Always write text311 and demandLetter in English, whatever that language is: 311 and the owner read them. Keep §27-2029 and numbers as is.
${numbersRule}
- Time: the verdict was computed at ${v?.nowNYC ?? "an unknown time"} New York time. The text may be read later, so never write "right now", "currently", "at the moment", "tonight", "today", "this morning" or "it is night" (or the same in ${args.language}). ${v && !v.required ? `In the explanation, state the time instead: "${when}, ...".` : `State the time instead: "${when}, ...".`}${notRequiredRule}
- demandLetter: address it ${to}, exactly as written on the registration, with no honorific (no Mr., Ms., Mrs., Sr., Sra.) and no salutation line such as "Dear ...". Do not guess anyone's gender.
- Deadlines: ask for heat to be restored "immediately". Never set any other deadline (no "within 24 hours", "within N days" or "by <date>").
- escalation steps say who to contact and how. Don't restate the temperature rules in them (they are stated once in the letter).
- You have no web research. Write only from the heat verdict, the city record and the tenant facts; do not mention news, lawsuits or tenant posts.${unavailableRule}
- escalation${b?.nycha ? " (only if the building were not NYCHA)" : ""}: 311 (https://portal.311.nyc.gov) → HPD (https://www.nyc.gov/site/hpd/index.page) → HP Action in Housing Court (https://www.nyc.gov/site/hpd/services-and-information/housing-court.page) → tenant union / Met Council on Housing (https://www.metcouncilonhousing.org) → your City Council member (https://council.nyc.gov/districts/).
${namesRule}
- ${PEOPLE_RULE}
${tenantFacts}${nychaRules}${nychaUnknownRule}`;
  const rowsRules = `Web research from Tavily (the ONLY allowed source for web rows):
${JSON.stringify(compactLanes(lanes)).slice(0, 24000)}

Rules:
- rows: fact-check every web claim against the provided text. Drop anything not supported, anything about a different building/owner, and anything whose URL is not in the material. Prefer verbatim quotes. Tenant quotes must be copied exactly. Max 8 rows, most damning first. Keep each field short (quote <= 40 words). Write rows in English.
- When a row cites a complaint count with duplicates removed, say "N, not counting ones HPD flagged as duplicates".
- When a row cites any count (violations, complaints, cases, units), give the scope and date the source gives, e.g. "1,280 open violations of all kinds, per Bulwark, Nov 20, 2026". Never present a web count as a heat-only count unless the source says so.
- Every row reports something a source states. Never write a row about what was not found ("No tenant reports", "No lawsuits found"); leave it out.
- Labels are short and written in sentence case ("Tenant review", "Contempt motion"), not title case ("Tenant Review").
- No row may only restate who the registered owner is or who its officers are: the app already shows the HPD registration. Never use the label "Owner on record". A row about the owner must add something the registration doesn't say (a lawsuit, a court order, other buildings, a news story).
- Every sentence in value and detail must be supported by the cited page alone (its text in the material above): nothing from another page, another source or your own knowledge.
- Dates: a page's published date, when Tavily gave one, is its "date" field; the app shows that date with the row, so don't add your own. When a page has no "date" field, word any ranking, list position, status or count with the year the page itself states ("ranked No. 3 on the 2016 Worst Landlords list"), or, if the page states no year, add "(date not given)" in the value. Never state a ranking or list position in the present tense without a year.
- Rows report what the sources said, with their dates. Never write "today", "right now", "currently" or "tonight", and don't discuss whether heat is required. Word each claim with the date of the source's data ("As of Nov 2025, ...", "In a 2023 lawsuit, ..."); never state a present condition from old data (write "had 40 open violations as of March 2024", not "has 40 open violations").
- One row per story: if several sources report the same event, lawsuit or finding, keep a single row, citing the better-sourced one (court record or established news outlet over a blog or aggregator).${args.shownRows?.length ? `
- These rows are already shown; do not add another row about any of their stories: ${JSON.stringify(args.shownRows.map((r) => ({ label: r.label, value: r.value, url: r.url }))).slice(0, 4000)}` : ""}
- Every count carries its scope: what is counted, where (this building, the tax lot, all the owner's buildings) and over what period.
- Never write an apartment or unit identifier ("Apt 6A", "apartment 3D", "unit 4", "apartments 1D, 3A", "the tenant in 4C", "a 6th floor rear apartment", "basement apartment") in any field, and don't use a quote that contains one. Counts such as "from 20 apartments" are fine.
${namesRule}
- ${PEOPLE_RULE}`;
  // The rows call gets no verdict: web rows report what sources said, and the verdict's time would read as "now".
  const prompt = `You help a NYC tenant with no heat. Address: ${args.address}.
${mode === "rows" ? "" : `Heat verdict (deterministic, trust it): ${JSON.stringify(v ?? null)}\n`}City record: ${JSON.stringify(compactBuilding(args.building))}
${mode === "rows" ? rowsRules : `\nRules:\n${packRules}`}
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

  // Local debugging only: AGENT_DEBUG prints the raw model output, which can include people's names from web pages.
  // It does nothing in production builds.
  if (process.env.AGENT_DEBUG && process.env.NODE_ENV !== "production") console.error("CLAUDE RAW", mode, res.stop_reason, JSON.stringify(res.usage), JSON.stringify(out).slice(0, 3000));
  // Keep only rows whose URL is one of the pages Tavily returned (same URL after normalising; see normUrl). Each row's
  // lane is the lane whose material contains that URL (decided here, not by the model); if several lanes returned
  // the same page, the first in LANE_ORDER wins.
  const urlMap = (from: LaneResult[]) => {
    const m = new Map<string, LaneId>();
    for (const id of LANE_ORDER) {
      const l = from.find((x) => x.lane === id);
      if (!l) continue;
      const add = (u: string) => { const n = normUrl(u); if (n && !m.has(n)) m.set(n, id); };
      if (l.lane === "dossier") { l.sources.forEach((s) => add(s.url)); JSON.stringify(l.data ?? "").match(/https?:\/\/[^"\s,\]]+/g)?.forEach(add); }
      else l.docs.forEach((d) => add(d.url));
    }
    return m;
  };
  const known = urlMap(lanes); // allowed: pages in this call's material
  // Published date per page, from the search results and research sources (none for extracted or crawled pages).
  const dates = new Map<string, string>();
  for (const l of [...lanes, ...(args.tagLanes ?? [])]) {
    const put = (u: string, d?: string) => { const n = normUrl(u); const iso = isoDate(d); if (n && iso && !dates.has(n)) dates.set(n, iso); };
    if (l.lane === "dossier") l.sources.forEach((x) => put(x.url, x.date));
    else l.docs.forEach((d) => put(d.url, d.date));
  }
  const pageDate = (u: string) => dates.get(normUrl(u) ?? "\u0000");
  const tags = urlMap([...(args.tagLanes ?? []), ...lanes.filter((l) => !args.tagLanes?.some((t) => t.lane === l.lane))]);
  const now = new Date().toISOString();
  // Each filter in turn, counted for the log (counts only, never row text).
  type ModelRow = { label: string; value: string; detail?: string; date?: string; sourceName: string; url: string; quote?: string; people?: DeclaredPerson[] };
  const returned: ModelRow[] = Array.isArray(out.rows) ? out.rows : [];
  const urlOk = returned.filter((r) => typeof r?.url === "string" && known.has(normUrl(r.url) ?? "\u0000"));
  const notOwnerOnly = urlOk.filter((r) => !ownerOnlyRow(r));
  const notNotFound = notOwnerOnly.filter((r) => !notFoundRow(r));
  const noUnit0 = notNotFound.filter((r) => !mentionsUnit(`${r.label ?? ""}\n${r.value ?? ""}\n${r.detail ?? ""}\n${r.sourceName ?? ""}`));
  // No owner on record in this run: only rows tied to this building's address (owner-level claims can't be checked).
  const noUnit = mode === "rows" ? ownerScopeFilter(noUnit0.map((r) => ({ ...r, lane: tags.get(normUrl(r.url)!) ?? known.get(normUrl(r.url)!) })), args.building, lanes) : noUnit0;
  const rawRows: RawRow[] = noUnit
    .map((r, i) => ({
      id: `web-${i}`,
      kind: "web" as const,
      label: r.label,
      value: hpdDuplicates(r.value),
      detail: r.detail ? hpdDuplicates(r.detail) : r.detail,
      // The date shown is the cited page's published date from Tavily, set here, never the model's.
      date: pageDate(r.url),
      sourceName: r.sourceName,
      url: r.url,
      foundAt: now,
      lane: tags.get(normUrl(r.url)!) ?? known.get(normUrl(r.url)!)!,
      quote: r.quote && !mentionsUnit(r.quote) ? r.quote : undefined,
      people: Array.isArray(r.people) ? r.people : [],
    }));
  // Names: drop quotes or rows that name someone other than an owner/officer contact or a public official.
  // Counts only in the log, never the names.
  const guarded = guardRows(rawRows, allowedPeople, allowedOrgs);
  if (guarded.report.quotesDropped || guarded.report.rowsDropped) console.warn("[name-guard] rows", JSON.stringify(guarded.report));
  const rows = guarded.rows.map((r, i) => ({ ...r, id: `web-${i}` }));
  if (mode === "rows") {
    const docs = lanes.reduce((n, l) => n + (l.lane === "dossier" ? l.sources.length : l.docs.length), 0);
    console.info(`[rows] lanes ${lanes.map((l) => l.lane).join(",")} docs ${docs}: model returned ${returned.length}, URL check ${urlOk.length}, owner-only filter ${notOwnerOnly.length}, not-found filter ${notNotFound.length}, unit filter ${noUnit0.length}, owner scope ${noUnit.length}, name guard ${rows.length}`);
  }
  const declared: DeclaredPerson[] = Array.isArray(out.peopleNamed) ? out.peopleNamed : [];
  const namedFields: NamedFields = {
    explanation: textHasDisallowedPerson(out.explanation, declared, allowedPeople, allowedOrgs) || undefined,
    text311: textHasDisallowedPerson(out.text311, declared, allowedPeople, allowedOrgs) || undefined,
    demandLetter: textHasDisallowedPerson(out.demandLetter, declared, allowedPeople, allowedOrgs) || undefined,
  };
  if (namedFields.explanation || namedFields.text311 || namedFields.demandLetter) console.warn("[name-guard] pack fields replaced:", Object.keys(namedFields).filter((k) => namedFields[k as keyof NamedFields]).length);

  return {
    rows,
    namedFields,
    explanation: hpdDuplicates(out.explanation ?? ""),
    pack: {
      language: "English",
      guideLanguage: args.language,
      text311: hpdDuplicates(out.text311 ?? ""),
      demandLetter: hpdDuplicates(out.demandLetter ?? ""),
      escalation: out.escalation ?? [],
      warmPlace: args.warmPlace,
    },
  };
}
