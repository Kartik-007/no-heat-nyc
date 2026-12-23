// Writes the demo-building table in docs/DETAILS.md from the recorded files (public/data/hero-building.json and the
// recording time in public/data/hero-events.json), between the demo-table markers. Called by the recorder after
// each recording; can also be run on its own: npx tsx scripts/readme-table.ts
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { BuildingRecord } from "../lib/types";
import { recordingStart, type Recorded } from "../lib/client/stream";
import { displayAddress } from "../lib/address";
import { displayCityRow } from "../lib/complaint-count";

const START = "<!-- demo-table:start (written by scripts/readme-table.ts from the recorded files; do not edit by hand) -->";
const END = "<!-- demo-table:end -->";

export function demoTable(b: BuildingRecord, recordedAt?: number): string {
  const when = recordedAt
    ? new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" }).format(new Date(recordedAt))
    : "date unknown";
  // Complaint rows are written the way the app shows them (the non-duplicate count leads), also from older recordings.
  const city = (b.rows ?? []).filter((r) => r.kind === "city" && !/^Owner on HPD registration$/i.test(r.label) && !/^Freeze Score$/i.test(r.label)).map((r) => displayCityRow(r, b));
  const cell = (s: string) => s.replace(/\|/g, "\\|");
  const lines = [
    `**Demo building, ${displayAddress(b.geo.label)} (recorded ${when})**, as the app labels each figure:`,
    "",
    "| App label | Value |",
    "|---|---|",
    ...city.map((r) => `| ${cell(r.label)} | ${cell(r.detail ? `${r.value} · ${r.detail}` : r.value)} |`),
    ...(b.units != null ? [`| Apartments | ${b.units} |`] : []),
    ...(b.freezeScore != null ? [`| Freeze Score | ${b.freezeScore}/100 |`] : []),
  ];
  return lines.join("\n");
}

/** Replace the table between the markers in docs/DETAILS.md. Returns true if the file changed. */
export function updateReadmeTable(readme = "docs/DETAILS.md", buildingFile = "public/data/hero-building.json", eventsFile = "public/data/hero-events.json"): boolean {
  const b = JSON.parse(readFileSync(buildingFile, "utf8")) as BuildingRecord;
  let at: number | undefined;
  try { at = recordingStart(JSON.parse(readFileSync(eventsFile, "utf8")) as Recorded); } catch { at = undefined; }
  const text = readFileSync(readme, "utf8");
  const i = text.indexOf(START), j = text.indexOf(END);
  if (i < 0 || j < i) throw new Error("docs/DETAILS.md demo-table markers not found");
  const next = `${text.slice(0, i + START.length)}\n${demoTable(b, at)}\n${text.slice(j)}`;
  if (next === text) return false;
  writeFileSync(readme, next);
  return true;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  console.log(updateReadmeTable() ? "docs/DETAILS.md demo table updated" : "docs/DETAILS.md demo table already current");
}
