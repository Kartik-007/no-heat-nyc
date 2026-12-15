// En and em dashes in web text, shown without them (the app's text uses none). Display only.
// - no spaces around the dash ("Dec 8–10", "Smith–Jones", "Apt 4–B"), or a dash starting a number ("–5°F"): a hyphen;
// - a spaced dash between two values of the same kind (dates, times, amounts, years, or numbers with the same unit or
//   none: "Dec 8 – Jan 3", "pages 10 — 12"): " to " in English text, a hyphen in other text;
// - any other spaced dash ("tenants — many elderly — went", "Case 2024 – 15 units"): a comma; at the start or end of
//   the text it is dropped.
// Links in the text are left exactly as they are.
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";

type Kind = "money" | "time" | "temp" | "percent" | "year" | "date" | "number";

function leftKind(s: string): Kind | undefined {
  const t = s.trimEnd();
  if (/\$[\d,.]+$/.test(t)) return "money";
  if (/\d\s*[ap]\.?m\.?$/i.test(t)) return "time";
  if (/\d\s*°[FC]?$/i.test(t)) return "temp";
  if (/\d%$/.test(t)) return "percent";
  if (new RegExp(`\\b${MONTH}\\s+\\d{1,2}$`, "i").test(t)) return "date";
  if (/(?<![\d,.])(?:19|20)\d\d$/.test(t)) return "year";
  if (/(?<![\p{L}\d])\d[\d,.]*$/u.test(t)) return "number";
  return undefined;
}
function rightKind(s: string): Kind | undefined {
  const t = s.trimStart();
  if (/^\$\d/.test(t)) return "money";
  if (/^\d[\d:]*\s*[ap]\.?m\.?/i.test(t)) return "time";
  if (/^\d+\s*°/.test(t)) return "temp";
  if (/^\d+(?:\.\d+)?%/.test(t)) return "percent";
  if (new RegExp(`^${MONTH}\\s+\\d`, "i").test(t)) return "date";
  if (/^(?:19|20)\d\d(?![\d,.])/.test(t)) return "year";
  if (/^\d[\d,.]*(?![\p{L}\d])/u.test(t) || /^\d[\d,.]*\s/.test(t)) return "number";
  return undefined;
}
/** Both sides are the same kind of value, so the dash reads as a range. */
function sameKind(l?: Kind, r?: Kind): boolean {
  if (!l || !r) return false;
  if (l === r) return true;
  if (l === "date" && r === "number") return true; // "Dec 8 – 10"
  if (l === "number" && (r === "time" || r === "temp" || r === "percent")) return true; // "6 – 10 p.m.", "55 – 62°F"
  return false;
}

function plainPart(t: string, english: boolean, first = true, last = true): string {
  return t.replace(/(\s*)[–—](\s*)/g, (m, a: string, b: string, at: number, all: string) => {
    const before = all.slice(0, at), after = all.slice(at + m.length);
    if (!b && /^\d/.test(after)) return a + "-"; // a minus: "low of –5", "–5°F tonight"
    // A spaced minus after a word that takes a value ("Low of – 5 degrees"): a minus sign.
    if (/^\d/.test(after) && /\b(?:of|to|at|near|around|about|below|hit|reached|was|were|is|de|a)$/i.test(before.trimEnd())) return a + "-";
    // A dash opening or closing the text is dropped; next to a link it leaves one space, so the link stays apart.
    if (!before.trim()) return first ? "" : " ";
    if (!after.trim()) return last ? "" : " ";
    if (!a && !b) return "-";
    if (sameKind(leftKind(before), rightKind(after))) return english ? " to " : "-";
    if (!english && /[\d日月年号]$/.test(before.trimEnd()) && /^\d/.test(after)) return "-"; // "12月8日 — 12月10日"
    return ", ";
  });
}

/**
 * The text without en or em dashes. `language` is the text's language when known ("en" by default); for other
 * languages, and for text with no Latin letters, a range dash becomes a hyphen instead of the English " to ".
 */
export function plainDash(text: string, language?: string): string;
export function plainDash(text: string | undefined, language?: string): string | undefined;
export function plainDash(text: string | undefined, language = "en"): string | undefined {
  if (!text || !/[–—]/.test(text)) return text;
  // Not English: another language, or letters that are all outside the Latin alphabet (text with no letters, such as
  // "2019 – 2021", counts as English).
  const plain = text.replace(/https?:\/\/\S+/g, "");
  // Spanish text in an English row (a quoted tenant): Spanish small words and no English ones.
  const words = plain.toLowerCase().match(/\p{L}+/gu) ?? [];
  const spanish =
    /[áéíóúñü¿¡]/i.test(plain) ||
    (words.some((w) => /^(?:de|del|los|las|el|la|y|en|para|sin|con|por|que|una?)$/.test(w)) && !words.some((w) => /^(?:the|of|and|to|in|for|with|on|at|from)$/.test(w)));
  const english = /^en\b/i.test(language) && !spanish && (/[A-Za-z]/.test(plain) || !/\p{L}/u.test(plain));
  const pieces = text.split(/(https?:\/\/\S+)/);
  return pieces.map((p, i) => (i % 2 ? p : plainPart(p, english, i === 0, i === pieces.length - 1))).join("");
}
