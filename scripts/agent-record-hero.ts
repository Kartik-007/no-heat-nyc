import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { runAgent } from "../lib/agent/run";
import type { AgentEvent } from "../lib/types";

function heroAddress(): string {
  if (process.argv[2]) return process.argv[2];
  for (const p of ["../HERO.md", "HERO.md"]) {
    if (!existsSync(p)) continue;
    const t = readFileSync(p, "utf8");
    const m = t.match(/address[^:\n]*:\s*\**\s*([^\n*]+)/i) ?? t.match(/(\d+[^\n]*,\s*(Bronx|Brooklyn|Manhattan|Queens|Staten Island|New York)[^\n]*)/i);
    if (m) return m[1].replace(/\(.*?\)/g, "").replace(/[`"*]/g, "").trim();
  }
  return "2265 Olinville Avenue, Bronx, NY 10467";
}

const address = heroAddress();
console.log("Recording hero run for:", address);
const t0 = Date.now();
const events: { t: number; event: AgentEvent }[] = [];
runAgent({ address }, (event) => {
  events.push({ t: Date.now() - t0, event });
  console.log(Date.now() - t0, event.type, event.type === "lane" ? `${event.lane} ${event.status} ${event.message ?? ""}` : "");
}).then(() => {
  writeFileSync("public/data/hero-events.json", JSON.stringify(events, null, 1));
  console.log(`wrote ${events.length} events to public/data/hero-events.json in ${Date.now() - t0}ms`);
});
