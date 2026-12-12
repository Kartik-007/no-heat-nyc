# No Heat NYC

Claude Community × Tavily Build Day, NYC, Dec 12 2026.

Enter a NYC address → see heat complaints on a 3D map, whether you're legally owed heat right now, a cited building report (city data + live web via Tavily), and a ready-to-send action pack.

Built with Claude + Tavily + NYC open data.

## Run it

You need Node 20+, an Anthropic key and a Tavily key (Mapbox token optional).

```bash
npm install
cp .env.example .env    # add ANTHROPIC_API_KEY, TAVILY_API_KEY (optional NEXT_PUBLIC_MAPBOX_TOKEN); never commit .env
npm run dev             # http://localhost:3000
```

Replay a recorded real run without spending credits: http://localhost:3000/?demo=1 (add `&speed=2` to speed it up).

## How it works

| Path | What |
|---|---|
| `app/api/agent/route.ts` | Streams the whole run to the page (server-sent events). |
| `lib/agent/` | Orchestration + Claude: verdict explanation, action pack, fact-check of every web claim. |
| `lib/tavily/lanes.ts` | Four Tavily lanes in parallel: landlord dossier (`/research` + `output_schema`, streamed), recent news (`/search`, news topic), tenant voices (`/search` + `/extract` with query), warm place (`/crawl` with instructions). |
| `lib/data/` | NYC open data: GeoSearch, 311, HPD complaints / violations / litigations / registrations, Open-Meteo, drop-in centers. |
| `lib/heat-law.ts` | The NYC heat rule as plain code, so the AI never decides whether you're owed heat. |
| `components/` | 3D map (Mapbox, MapLibre fallback) and the results panel. |
| `public/data/` | Snapshots: citywide dots, and a recorded hero run for replay. |
| `HERO.md` | Why the demo uses 2265 Olinville Avenue, Bronx. |

Information, not legal advice.

## Credits

Built on Tavily's [hackathon starter](https://github.com/lakshyaag-tavily/tavily-hackathon-starter) (MIT, see `LICENSE`). `.agents/skills/` and `quickstart/claude.py` come from it.
