// "City records last updated Dec 14", or per source when the datasets were updated more than a day apart.
const DATASET_NAME: Record<string, string> = {
  "ygpa-z7cr": "HPD complaints",
  "wvxf-dwi5": "HPD violations",
  "59kj-x8nc": "housing court cases",
  "tesw-yqqr": "registrations",
  "feu5-w2e2": "registrations",
  "kj4p-ruqc": "HPD building list",
};
const DAY = 86400_000;
const nyDay = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
export function dataDatesLine(m?: Record<string, string>): string {
  const list = Object.entries(m ?? {})
    .map(([id, at]) => ({ name: DATASET_NAME[id], t: Date.parse(at) }))
    .filter((x) => x.name && Number.isFinite(x.t))
    .sort((a, b) => b.t - a.t);
  if (!list.length) return "";
  // Within a day of each other: one date, the oldest, so no source is made to look newer than it is.
  if (list[0].t - list[list.length - 1].t <= DAY) return `City records last updated ${nyDay(list[list.length - 1].t)}.`;
  // Grouped by New York calendar day, newest first.
  const groups: { day: string; names: string[] }[] = [];
  for (const x of list) {
    const day = nyDay(x.t);
    const g = groups.find((gr) => gr.day === day);
    if (g) { if (!g.names.includes(x.name)) g.names.push(x.name); }
    else groups.push({ day, names: [x.name] });
  }
  return `City records last updated: ${groups.map((g) => `${andList(g.names)} ${g.day}`).join(" · ")}.`;
}

