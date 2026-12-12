import { runAgent } from "../lib/agent/run";
const address = process.argv[2] ?? "2265 Olinville Avenue, Bronx, NY 10467";
const t0 = Date.now();
runAgent({ address, language: process.argv[3] }, (e) => {
  const s = JSON.stringify(e);
  console.log(`${String(Date.now() - t0).padStart(6)}ms ${e.type.padEnd(12)} ${s.length > 400 && e.type !== "rows" ? s.slice(0, 400) + "…" : s}`);
}).then(() => console.log("END", Date.now() - t0));
