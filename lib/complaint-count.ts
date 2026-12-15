// How a complaint count is written, everywhere it is shown or written: the report card, the template pack, the
// Claude prompt (and its post-processing), the README demo table. The lead number is the count HPD did not flag as
// duplicates (the one the Freeze Score uses); the total including duplicates is the detail.
// Shared by server and client: no server imports here.
import type { BuildingRecord, PortfolioBuilding, ReportRow } from "./types";
import { complaintSource } from "./complaint-source";

export const DUP_CLAUSE = "not counting ones HPD flagged as duplicates";
const NONE_DUP = "none flagged as duplicates by HPD";

const fmt = (n: number) => n.toLocaleString("en-US");
const noun = (n: number) => (n === 1 ? "heat or hot water complaint" : "heat or hot water complaints");

/** The number to lead with: the non-duplicate count, or the total when the non-duplicate count is missing. */
export function leadCount(total: number, nonDup?: number | null): number {
  return nonDup != null && Number.isFinite(nonDup) ? nonDup : total;
}

/** "(167 including duplicates)" part, or "" when there is nothing to add (count missing, total 0, or no duplicates). */
function dupTail(total: number, nonDup?: number | null): string {
  if (nonDup == null || !Number.isFinite(nonDup) || total <= 0) return "";
  if (nonDup >= total) return NONE_DUP;
  if (nonDup === 0) return total === 1 ? "flagged as a duplicate by HPD" : `all ${fmt(total)} flagged as duplicates by HPD`;
  return `${DUP_CLAUSE} (${fmt(total)} including duplicates)`;
}

/**
 * One sentence part, e.g. "72 heat or hot water complaints to HPD in the last 30 days, not counting ones HPD flagged as
 * duplicates (167 including duplicates), from 21 apartments and building-wide".
 * `period`: "in the last 30 days" or "since Oct 1, 2026". `source`: complaintSource(...) for the 30-day count, or "".
 */
export function complaintSentence(total: number, nonDup: number | null | undefined, period: string, source = ""): string {
  // Every complaint flagged as a duplicate: "5 heat or hot water complaints ..., all flagged as duplicates by HPD".
  if (nonDup === 0 && total > 0) {
    const all = total === 1 ? "flagged as a duplicate by HPD" : "all flagged as duplicates by HPD";
    return [`${fmt(total)} ${noun(total)} to HPD ${period}`, all, source].filter(Boolean).join(", ");
  }
  const lead = leadCount(total, nonDup);
  const tail = dupTail(total, nonDup);
  return [`${fmt(lead)} ${noun(lead)} to HPD ${period}`, tail, source].filter(Boolean).join(", ");
}

/** The report card row's detail line: "Not counting ones HPD flagged as duplicates (167 including duplicates) · from 21 apartments and building-wide". */
export function complaintDetail(total: number, nonDup: number | null | undefined, source = ""): string {
  const tail = dupTail(total, nonDup);
  return [tail ? tail.charAt(0).toUpperCase() + tail.slice(1) : "", source].filter(Boolean).join(" · ");
}

/**
 * The owner's other buildings: the counts to show and how to label them. Non-duplicate counts when every building has
 * one (the same rule as the building's own count); otherwise (a record saved before they were counted) the totals,
 * labelled "including duplicates", never passed off as non-duplicate.
 */
export function portfolioCounts(list: PortfolioBuilding[]): { nonDup: boolean; total: number; of: (p: PortfolioBuilding) => number } {
  const nonDup = list.length > 0 && list.every((p) => typeof p.heatComplaints30dNonDup === "number");
  const of = (p: PortfolioBuilding) => (nonDup ? p.heatComplaints30dNonDup! : p.heatComplaints30d);
  return { nonDup, total: list.reduce((s, p) => s + of(p), 0), of };
}

/** "34 heat or hot water complaints to HPD in 30 days across them, not counting ones HPD flagged as duplicates". */
export function portfolioDetail(list: PortfolioBuilding[], capped: boolean): string {
  const c = portfolioCounts(list);
  return `${fmt(c.total)} ${noun(c.total)} to HPD in 30 days across ${capped ? `the ${list.length} checked` : "them"}, ${c.nonDup ? DUP_CLAUSE : "including duplicates"}`;
}

const OLD_DUP = /not flagged as duplicates( by HPD)?/;

/**
 * The 30-day and since-Oct-1 complaint rows, written from the building's own numbers at render time, so a record saved
 * before this wording (the recorded demo) shows the same lead number. Other rows, and rows without a number, are
 * returned as they are. Parts of the old detail that are not the duplicate note or the apartments phrase (the tax-lot
 * note) are kept.
 */
export function displayCityRow(r: ReportRow, b: BuildingRecord): ReportRow {
  // The owner's other buildings: the detail is rewritten from the list, so an older record says "including duplicates".
  if (r.kind === "city" && r.id === "portfolio" && b.portfolio?.length && !b.portfolioUnavailable) return { ...r, detail: portfolioDetail(b.portfolio, !!b.portfolioCapped) };
  if (r.kind !== "city" || (r.id !== "heat-30d" && r.id !== "heat-season")) return r;
  if (!/^\d[\d,]*$/.test(r.value.trim())) return r; // "Unavailable"
  const thirty = r.id === "heat-30d";
  const total = thirty ? b.heatComplaints30d : b.heatComplaintsSeason;
  const nonDup = thirty ? b.heatComplaints30dNonDup : b.heatComplaintsSeasonNonDup;
  if (typeof total !== "number") return r;
  const source = total > 0 ? complaintSource(thirty ? b.complaintApartments30d : b.complaintApartmentsSeason, thirty ? b.complaintBuildingWide30d : b.complaintBuildingWideSeason) : "";
  const kept = (r.detail ?? "").split(" · ").filter((p) => p && !OLD_DUP.test(p) && !/^(not counting ones HPD flagged|none flagged as duplicates|all [\d,]+ flagged as duplicates|flagged as a duplicate)/i.test(p) && p !== source && !/^from \d+ apartments?/.test(p) && p !== "building-wide or no apartment given");
  const detail = [complaintDetail(total, nonDup, source), ...kept].filter(Boolean).join(" · ");
  return { ...r, value: fmt(leadCount(total, nonDup)), detail: detail || undefined };
}

// Old wording (before the non-duplicate count led): "167 heat or hot water complaints to HPD in the last 30 days (72 not
// flagged as duplicates by HPD)" or "... since October 1 (149 not flagged as duplicates)". Only this whole pattern is
// rewritten, so a sentence is never half-changed; "(N not flagged as duplicates)" elsewhere just gets "by HPD".
const OLD_PATTERN = /(\d[\d,]*) heat or hot water complaints? to HPD (in the last 30 days|since (?:October|Oct\.?) 1(?:, \d{4})?) \((\d[\d,]*) not flagged as duplicates(?: by HPD)?\)/g;

/** Rewrite model text written in the old pattern into the current wording. Text in other languages is left alone. */
export function leadWithNonDup(t: string): string {
  if (!t) return t;
  return t
    .replace(OLD_PATTERN, (_m, total: string, period: string, nonDup: string) => {
      const tot = Number(total.replace(/,/g, ""));
      const nd = Number(nonDup.replace(/,/g, ""));
      return complaintSentence(tot, nd, period);
    })
    .replace(/\((\d[\d,]*) including duplicates\) from /g, "($1 including duplicates), from ") // old text had no comma before "from"
    .replace(/(flagged as (?:a )?duplicates? by HPD) from /g, "$1, from ")
    .replace(/not flagged as duplicates\)/g, "not flagged as duplicates by HPD)");
}
