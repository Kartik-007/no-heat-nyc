// Built-in English action pack (no AI). Used when the daily AI cap is reached, when the AI call fails, and as the
// demo fallback. Follows the same tenant-facts rules as the AI prompt (lib/agent/claude.ts): states only what the
// tenant gave (apartment, indoor reading), fills the date, never claims a 311 complaint was already filed, leaves
// name and contact blanks, and uses each number with its exact meaning.
import type { ActionPack, BuildingRecord, HeatVerdict, WarmPlace } from "./types";
import { displayAddress } from "./address";
import { complaintSource } from "./complaint-source";

export const NYCHA_CCC_URL = "https://www.nyc.gov/site/nycha/residents/customer-contact-center.page";

export const ESCALATION_STEPS: ActionPack["escalation"] = [
  { step: "File a 311 heat complaint", who: "NYC 311", how: "Report no heat online, in the 311 app, or by calling 311. Write down the service request number.", url: "https://portal.311.nyc.gov" },
  { step: "Follow up with HPD", who: "NYC Housing Preservation and Development (HPD)", how: "HPD inspects heat complaints and can issue violations. Check the building's complaints and violations on HPD Online.", url: "https://www.nyc.gov/site/hpd/index.page" },
  { step: "Start an HP Action", who: "Housing Court", how: "Tenants can start an HP Action to ask the court to order repairs, including heat.", url: "https://www.nyc.gov/site/hpd/services-and-information/housing-court.page" },
  { step: "Organize with neighbors", who: "Met Council on Housing / your tenant association", how: "Tenant unions help buildings act together and know their rights.", url: "https://www.metcouncilonhousing.org" },
  { step: "Contact your Council member", who: "Your NYC Council member", how: "Council offices can press HPD and the owner on behalf of tenants.", url: "https://council.nyc.gov/districts/" },
];

export const NYCHA_ESCALATION: ActionPack["escalation"] = [
  { step: "Report to NYCHA", who: "NYCHA Customer Contact Center", how: "Call 718-707-7771 (24/7) or use the MyNYCHA app. Write down the ticket number.", url: NYCHA_CCC_URL },
  ESCALATION_STEPS[2],
  ESCALATION_STEPS[3],
  ESCALATION_STEPS[4],
];

const NYCHA_IF_UNKNOWN: ActionPack["escalation"][number] = {
  step: "If this is NYCHA public housing",
  who: "NYCHA Customer Contact Center",
  how: "We couldn't check the building type. NYCHA tenants report heat problems to NYCHA at 718-707-7771 (24/7) or in the MyNYCHA app instead of 311.",
  url: NYCHA_CCC_URL,
};

export const TEMPLATE_NOTICE = "Showing the standard action pack.";
export const TEMPLATE_NOTICE_EN = "Showing the standard action pack in English.";

/** The notice for a template pack: says "in English" when another language was asked for. */
export const templateNotice = (language?: string) => (language && language !== "English" ? TEMPLATE_NOTICE_EN : TEMPLATE_NOTICE);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const cleanAddress = displayAddress;

export function buildTemplatePack(a: {
  address: string; // geocoder label
  unit?: string; // already sanitised
  today: string; // New York date, written out
  indoorF?: number;
  verdict?: HeatVerdict;
  building?: BuildingRecord;
  warmPlace?: WarmPlace;
  notice?: string;
}): ActionPack {
  const addr = cleanAddress(a.address);
  const apt = a.unit ? `, Apt ${a.unit}` : "";
  const b = a.building;
  const nycha = !!b?.nycha;
  const v = a.verdict;
  const down = new Set(b?.unavailable ?? []);

  const law =
    v && v.inSeason && v.required && v.minIndoorF
      ? `At ${v.nowNYC}, with ${v.outdoorF}°F outside, NYC law (Admin Code §27-2029) requires at least ${v.minIndoorF}°F inside.`
      : "NYC law (Admin Code §27-2029) requires at least 68°F inside during the day when it is below 55°F outside, and at least 62°F at night, from October 1 to May 31. Heat has not been provided when the law requires it.";
  const reading = a.indoorF != null ? ` I measured ${a.indoorF}°F inside my apartment.` : "";

  const facts: string[] = [];
  if (b && !nycha) {
    if (!down.has("complaints") && b.heatComplaints30d > 0)
      facts.push(`${plural(b.heatComplaints30d, "heat or hot water complaint", "heat or hot water complaints")} to HPD in the last 30 days${b.heatComplaints30dNonDup != null ? ` (${b.heatComplaints30dNonDup} not flagged as duplicates by HPD)` : ""}${complaintSource(b.complaintApartments30d, b.complaintBuildingWide30d) ? `, ${complaintSource(b.complaintApartments30d, b.complaintBuildingWide30d)}` : ""}`);
    if (!down.has("violations") && b.openHeatViolations > 0) facts.push(`${plural(b.openHeatViolations, "open violation", "open violations")} for failing to supply heat or hot water`);
  }
  const record = facts.length ? ` City records for this building show ${facts.join(" and ")}${b?.lotBuildings && b.lotBuildings > 1 ? " (all buildings on the tax lot)" : ""}.` : "";

  const text311 = nycha
    ? `There is no heat or not enough heat in my apartment at ${addr}${apt}.${reading} ${law} Please create a heat service ticket, send someone to fix it, and give me a ticket number.`
    : `There is no heat or not enough heat in my apartment at ${addr}${apt}.${reading} ${law}${record} Please send an inspector.`;

  const to = nycha ? "NYCHA Property Management" : b?.owner?.name ? `${b.owner.name} (owner on HPD registration)` : "Owner / managing agent";
  const ref = nycha ? "NYCHA ticket number: [________]" : "311 service request number: [________]";
  const demandLetter = [
    a.today,
    "",
    `To: ${to}`,
    `Re: No heat at ${addr}${apt}`,
    "",
    `I am a tenant at ${addr}${apt}. There is no heat or not enough heat in my apartment.${reading}`,
    "",
    `${law}${record}`,
    "",
    `Please restore adequate heat immediately. I am ${nycha ? "reporting this to NYCHA's Customer Contact Center" : "filing a complaint with 311"} and may take further action, including an HP Action in Housing Court, if heat is not restored.`,
    "",
    ref,
    "",
    "Sincerely,",
    "[Your name]",
    "[Your phone/email]",
  ].join("\n");

  return {
    language: "English",
    text311,
    demandLetter,
    escalation: nycha ? NYCHA_ESCALATION : down.has("buildings") ? [...ESCALATION_STEPS, NYCHA_IF_UNKNOWN] : ESCALATION_STEPS,
    warmPlace: a.warmPlace,
    template: true,
    notice: a.notice ?? TEMPLATE_NOTICE,
  };
}
