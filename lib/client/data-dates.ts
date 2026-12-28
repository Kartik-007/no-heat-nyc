import type { MessageKey } from "@/lib/i18n/en";
import type { Translator } from "@/lib/i18n/core";

// "City records last updated Dec 14", or per source when the datasets were updated more than a day apart.
const DATASET_NAME: Record<string, MessageKey> = {
  "ygpa-z7cr": "ds.complaints",
  "wvxf-dwi5": "ds.violations",
  "59kj-x8nc": "ds.cases",
  "tesw-yqqr": "ds.registrations",
  "feu5-w2e2": "ds.registrations",
  "kj4p-ruqc": "ds.buildings",
};
const DAY = 86400_000;
export function dataDatesLine({ t, date, lang }: Translator, m?: Record<string, string>): string {
  const nyDay = (ms: number) => date(ms, { month: "short", day: "numeric", timeZone: "America/New_York" });
  // "a, b, and c" as the language writes it (Creole has no browser data, so it is written here).
  const andList = (xs: string[]) => (lang === "ht" ? (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ak ${xs[xs.length - 1]}`) : new Intl.ListFormat(lang).format(xs));
  const list = Object.entries(m ?? {})
    .map(([id, at]) => ({ name: DATASET_NAME[id] && t(DATASET_NAME[id]), at: Date.parse(at) }))
    .filter((x) => x.name && Number.isFinite(x.at))
    .sort((a, b) => b.at - a.at);
  if (!list.length) return "";
  // Within a day of each other: one date, the oldest, so no source is made to look newer than it is.
  if (list[0].at - list[list.length - 1].at <= DAY) return t("r.updated", { date: nyDay(list[list.length - 1].at) });
  // Grouped by New York calendar day, newest first.
  const groups: { day: string; names: string[] }[] = [];
  for (const x of list) {
    const day = nyDay(x.at);
    const g = groups.find((gr) => gr.day === day);
    if (g) { if (!g.names.includes(x.name)) g.names.push(x.name); }
    else groups.push({ day, names: [x.name] });
  }
  return t("r.updatedList", { list: groups.map((g) => `${andList(g.names)} ${g.day}`).join(" · ") });
}

