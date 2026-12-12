// Quick Tavily news check for hero candidates: npx tsx --env-file=.env scripts/data-news.ts "query" ...
import { tavily } from "@tavily/core";
const tv = tavily({ apiKey: process.env.TAVILY_API_KEY! });
(async () => {
  await Promise.all(process.argv.slice(2).map(async (q) => {
    try {
      const r = await tv.search(q, { maxResults: 5 });
      console.log(`\n## ${q}`);
      for (const x of r.results) console.log(`- ${x.title} | ${x.url} | ${x.content.slice(0, 140).replace(/\n/g, " ")}`);
    } catch (e) { console.log(`## ${q} ERR ${(e as Error).message}`); }
  }));
})();
