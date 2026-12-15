import type { ActionPack } from "@/lib/types";
import { leadWithNonDup } from "@/lib/complaint-count";

const LOCALE: Record<string, string> = {
  English: "en-US",
  Español: "es-US",
  中文: "zh-CN",
  বাংলা: "bn-BD",
  Русский: "ru-RU",
  Kreyòl: "fr-HT",
};

/** Today's date in New York, written out in the pack's language (e.g. "December 13, 2026"). */
export function todayNY(language = "English", now = new Date()): string {
  return new Intl.DateTimeFormat(LOCALE[language] ?? "en-US", { timeZone: "America/New_York", dateStyle: "long" }).format(now);
}

// Links that older recorded packs carry but that no longer resolve.
const DEAD_LINKS: Record<string, string> = {
  "https://www.nyc.gov/site/hpd": "https://www.nyc.gov/site/hpd/index.page",
  "https://www.nyc.gov/site/hpd/": "https://www.nyc.gov/site/hpd/index.page",
  "https://www.nycourts.gov/courts/nyc/housing/hpactions.shtml": "https://www.nyc.gov/site/hpd/services-and-information/housing-court.page",
};

const APT_TAG = String.raw`\[(?:Apt|Apt\.|Apartment|Unit|Apto\.?|Apartamento|Unidad)(?:\s*(?:#|number|no\.?))?\]`;
const DATE_TAG = /\[(?:Date|Today's date|Fecha|Date du jour)\]/gi;

/** Fill or drop the placeholders a model (or an older recording) left in a text. */
export function cleanPackText(text: string, unit: string, language = "English"): string {
  // Older recordings led with the total including duplicates: rewritten to the current wording (whole pattern only).
  let t = leadWithNonDup(text).replace(DATE_TAG, todayNY(language));
  if (unit) {
    t = t.replace(new RegExp(APT_TAG, "gi"), unit);
  } else {
    // ", Apt [Apt]" / " Apt. [Apt]" / "Apartment [Apt]" -> nothing; then any bare "[Apt]".
    t = t.replace(new RegExp(String.raw`,?\s*(?:Apt\.?|Apartment|Unit|Apto\.?|Apartamento)\s*#?\s*${APT_TAG}`, "gi"), "");
    t = t.replace(new RegExp(String.raw`,?\s*${APT_TAG}`, "gi"), "");
  }
  return t;
}

/** Display-time clean-up for any action pack, live or replayed. */
export function cleanPack(pack: ActionPack, unit: string): ActionPack {
  const lang = pack.language || "English";
  return {
    ...pack,
    text311: cleanPackText(pack.text311, unit, lang),
    demandLetter: cleanPackText(pack.demandLetter, unit, lang),
    escalation: pack.escalation.map((e) => (e.url && DEAD_LINKS[e.url] ? { ...e, url: DEAD_LINKS[e.url] } : e)),
  };
}
