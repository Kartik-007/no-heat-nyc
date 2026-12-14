// Records the demo in one live run (Tavily + Claude) and writes:
//   public/data/hero-events.json   the replay for /?demo=1
//   data/hero-web-cache.json       the web-cache seed for the demo building (lib/server/webcache.ts), so live runs
//                                  on that building never spend Tavily credits. Stripped (seedFromEvents): fact-checked rows,
//                                  owner profile, drop-in center, per-lane source counts and times; no page text.
//                                  Committed to a public repository, so no raw web material goes in it.
//   public/data/hero-building.json fallback city record (used only if the replay file is missing)
//   public/data/hero-nearby.json   map dots for the replay (7 days, 1.5 km, same as live)
//   README.md                      the demo-building table between the demo-table markers (scripts/readme-table.ts)
// Recorded with no apartment and no indoor temperature, in English.
// Run: npx tsx --env-file=.env scripts/agent-record-hero.ts ["address"]
// Re-record at night (10 PM to 6 AM New York time) to show the 62°F night rule in the replay.
import { writeFileSync } from "node:fs";
import { runAgent } from "../lib/agent/run";
import { geocode, getNearbyComplaints } from "../lib/data";
import { MemoryKV } from "../lib/server/store";
import type { AgentEvent, BuildingRecord } from "../lib/types";
import { seedFromEvents } from "../lib/server/webcache";
import { updateReadmeTable } from "./readme-table";

// The demo building. Pass another address as the first argument to record a different one.
const DEMO_ADDRESS = "2265 Olinville Avenue, Bronx, NY 10467";
const heroAddress = () => process.argv[2] || DEMO_ADDRESS;

(async () => {
  const address = heroAddress();
  console.log("Recording hero run for:", address);
  const geo = await geocode(address);
  const kv = new MemoryKV(); // fresh counters and cache, so nothing is capped or served from a seed
  const t0 = Date.now();
  const events: { t: number; event: AgentEvent }[] = [];
  await runAgent({ address, language: "English" }, (event) => {
    events.push({ t: Date.now() - t0, event });
    console.log(Date.now() - t0, event.type, event.type === "lane" ? `${event.lane} ${event.status} ${event.message ?? ""}` : event.type === "error" ? event.message : "");
  }, { geo, fresh: true, deps: { kv } });

  writeFileSync("public/data/hero-events.json", JSON.stringify(events, null, 1));
  console.log(`wrote ${events.length} events to public/data/hero-events.json in ${Date.now() - t0}ms`);

  // The seed is built from what the run showed (the replay), not from the cache: the last rows event holds every row
  // shown (phase 1 plus the dossier's), and a lane that only finished after its time limit is not claimed.
  const seed = seedFromEvents(geo.bbl, t0, events);
  if (seed.lanes.length) {
    writeFileSync("data/hero-web-cache.json", JSON.stringify(seed, null, 2) + "\n");
    console.log(`wrote web-cache seed for ${geo.bbl}: ${seed.lanes.length} lanes (${seed.failed.length} unavailable), ${seed.rows.length} rows, profile ${seed.profile ? "yes" : "no"}, drop-in ${seed.warmPlace ? "yes" : "no"} (stripped: no page text)`);
  } else {
    console.log("no web research finished: the existing seed was left as it was");
  }

  const b = (events.find((e) => e.event.type === "building")?.event as { building?: BuildingRecord } | undefined)?.building;
  if (b) writeFileSync("public/data/hero-building.json", JSON.stringify(b, null, 1));
  const nearby = await getNearbyComplaints(geo.lat, geo.lng, 7, 1500);
  writeFileSync("public/data/hero-nearby.json", JSON.stringify({ complaints: nearby }));
  console.log(`wrote hero-building.json (${b ? "ok" : "missing"}) and hero-nearby.json (${nearby.length} complaints, 7 days)`);
  // The README's demo-building table is written from the files just recorded.
  if (b) console.log(updateReadmeTable() ? "updated the README demo table" : "README demo table already current");
  process.exit(0);
})();
