# No Heat NYC

**Is your landlord breaking the heat law right now?** Type a New York City address. In seconds you get a yes/no verdict, the building's record with a source on every line, and a ready-to-send complaint.

Built in one afternoon at the Claude Community × Tavily Build Day, NYC, Dec 12 2026. Built with Claude, Tavily and NYC open data.

![Citywide map of heat complaints](docs/screenshots/1-citywide.jpg)

## The problem

New York landlords must provide heat from Oct 1 to May 31: at least 68°F inside during the day when it's below 55°F outside, and at least 62°F at night, no matter the weather. Many don't.

- **234,474** heat complaints to 311 between Dec 1 2025 and Feb 3 2026, up 11% (RentHop).
- **901** buildings had heat problems **seven winters in a row** (NYC Comptroller).

A cold tenant usually can't answer three questions: *Is my landlord breaking the law right now? Has this building been doing this for years? What do I do next?* The answers are spread across city datasets, news sites and tenant forums.

## What it does

### 1. A verdict in about a second
The map flies to the building and shows nearby heat complaints. A deterministic heat-law check (time in NYC plus live outdoor temperature) says whether heat is owed right now and the required minimum. Claude then explains it in plain words.

![Verdict and agent progress](docs/screenshots/2-verdict.jpg)

### 2. The building's record from city data
Heat complaints (last 30 days and this season), open heat/hot-water violations, housing court cases, how many winters in a row, the registered owner, and a 0–100 Freeze Score. Every row links to its source.

![Building report card: city records](docs/screenshots/3-city-records.jpg)

### 3. What the city data doesn't know, from the live web
Tavily searches and reads the web while the city data loads: news coverage, lawsuits and tenant posts about this exact building and owner. Claude fact-checks each claim against the page text Tavily extracted and drops anything it can't back up. **No source, no row.**

![Building report card: live web findings](docs/screenshots/4-live-web.jpg)

### 4. Who's behind the LLC
Buildings are owned by LLCs. Tavily resolves the registered owner into a person: it searches the LLC with a second identifier from city records (head officer or business address) and reads the pages that state it. Claude fills the record only from those pages and marks it confirmed when two identifiers agree. For the demo building: Dardani Investment Group LLC → head officer Gjok Paloka.

### 5. What to do now
A 311 complaint text, a demand letter citing the law and the building's own record, the escalation path (311 → HPD → HP Action in Housing Court → tenant organizers → council member), and the nearest drop-in center tonight. Available in English, Spanish, Chinese, Bengali, Russian and Haitian Creole.

![Action pack](docs/screenshots/5-action-pack.jpg)

## How Claude and Tavily work together

Tavily skills used: **Search** (search, extract, crawl), **Research** (structured, streamed `/research`), **Entity** (owner identity).

```
address ─► NYC GeoSearch ─► building (BBL)
             ├─► Open-Meteo + heat-law code ─► verdict            (~1s)
             ├─► NYC open data (311, HPD) ─► city records         (~4s)
             └─► Tavily, 5 lanes in parallel:
                   landlord dossier  /research + output_schema, streamed
                   recent news       /search  topic=news, last month, NYC outlets preferred
                   tenant voices     /search + /extract with a heat query (verbatim quotes)
                   warm place        /crawl with instructions (falls back to city drop-in data)
                   owner identity    Entity recipe: /search with two identifiers + /extract
                        │
                        ▼
                 Claude: explains the verdict, writes the action pack,
                 fact-checks every web claim against extracted text,
                 resolves who's behind the owner LLC
```

- **The law is code; Claude explains it.** `lib/heat-law.ts` decides whether heat is owed, so the model never guesses at the rule.
- **Citations are enforced.** A web row survives only if its URL came back from Tavily and the extracted text supports it.
- **Streaming.** The page fills in as results land: verdict first, the deep landlord research last.

Demo building: 2265 Olinville Avenue, Bronx (see `HERO.md`): 40 apartments, 164 heat complaints in 30 days, 320 open heat/hot-water violations, covered by Hell Gate and the subject of a Legal Services NYC suit.

## Run it

You need Node 20+, an Anthropic key and a Tavily key (a Mapbox token is optional; without it the map uses MapLibre + OpenFreeMap). The 3D map needs WebGL (in Chrome: Settings → System → "Use graphics acceleration when available").

```bash
npm install
cp .env.example .env    # add ANTHROPIC_API_KEY, TAVILY_API_KEY (optional NEXT_PUBLIC_MAPBOX_TOKEN); never commit .env
npm run dev             # http://localhost:3000
```

Replay a recorded real run without spending credits: http://localhost:3000/?demo=1 (add `&speed=2` to speed it up).

## Code map

| Path | What |
|---|---|
| `app/api/agent/route.ts` | Streams the whole run to the page (server-sent events). |
| `lib/agent/` | Orchestration + Claude: verdict explanation, action pack, fact-check of every web claim. |
| `lib/tavily/lanes.ts` | The five Tavily lanes. |
| `lib/agent/entity.ts` | Owner identity: Claude fills a confirmed owner record from Tavily pages only. |
| `lib/data/` | NYC open data: GeoSearch, 311, HPD complaints / violations / litigations / registrations, Open-Meteo, drop-in centers. |
| `lib/heat-law.ts` | The NYC heat rule as plain code. |
| `components/` | 3D map (Mapbox, MapLibre fallback) and the results panel. |
| `public/data/` | Snapshots: citywide dots, and a recorded hero run for replay. |
| `docs/PRD.md` | The product spec we built from. |

Information, not legal advice.

## Credits

Built on Tavily's [hackathon starter](https://github.com/lakshyaag-tavily/tavily-hackathon-starter) (MIT, see `LICENSE`); `.agents/skills/` and `quickstart/claude.py` come from it. Data: NYC Open Data (311, HPD), NYC Planning Labs GeoSearch, Open-Meteo, OpenStreetMap / OpenFreeMap.
