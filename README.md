# No Heat NYC

**Is your landlord breaking the heat law right now?** Type a New York City address. You get a yes/no verdict in under a second, then the building's record with a source on every line, a ready-to-send complaint in about 15 to 20 seconds, the first fact-checked web findings about 20 to 25 seconds after their search results are in, and the landlord research last (it usually takes 35 to 55 seconds, with a limit of 110). A whole run usually takes about a minute. These are ranges from a handful of live runs in December 2026, not guarantees.

Built in one afternoon at the Claude Community × Tavily Build Day, NYC, Dec 12 2026. Built with Claude, Tavily and NYC open data.

Information, not legal advice. Not affiliated with the City of New York.

## The problem

New York landlords must provide heat from Oct 1 to May 31: at least 68°F inside during the day when it's below 55°F outside, and at least 62°F at night, no matter the weather. Many don't.

- **234,474** heat complaints to 311 between Dec 1 2025 and Feb 3 2026, up 11% (RentHop).
- **901** buildings had heat problems **seven winters in a row** (NYC Comptroller).

A cold tenant usually can't answer three questions: *Is my landlord breaking the law right now? Has this building been doing this for years? What do I do next?*

## What already exists, and what this adds

JustFix's [Who Owns What](https://whoownswhat.justfix.org) and [HPD Online](https://hpdonline.nyc.gov) already show a building's registered owner, complaints and violations. No Heat NYC uses the same public city data. What it adds:

- a live check of whether heat is legally owed **right now** (NYC time plus the current outdoor temperature);
- the building's heat history in one view (complaints, open heat and hot water violations, court cases, repeat winters);
- a ready 311 complaint and demand letter in six languages, with the escalation path and the nearest drop-in center.

## What it does

### 1. A verdict in about a second
The map flies to the building and shows nearby heat complaints from the last 7 days (live; if they can't be loaded, no dots are shown and the legend says so, or on a phone, where the legend is hidden, a line above the report; the recorded dots are used only in the demo replay). A deterministic heat-law check (`lib/heat-law.ts`: time in NYC plus live outdoor temperature from Open-Meteo) says whether heat is owed right now and the required minimum. Claude then explains it in plain words.

Before any of this runs, the address is checked: if the geocoder's best match is not clearly the building typed, the app asks "Which building is yours?" with up to three candidates (one per tax lot; a spaced Queens house number such as "37 06" is also tried as "37-06"). The server enforces this too: `/api/agent` starts a run only on an exact match, or when the request carries a `bbl` that is among the server's own candidates for that address; otherwise it returns 409 with the candidates. Addresses outside the five boroughs, or not found, get a plain message and no paid calls are made. Any earlier report is cleared when the chooser or a message is shown.

### 2. The building's record from city data
Heat and hot water complaints to HPD (last 30 days and since Oct 1), open heat and hot water violations, HPD housing court cases, prior winters with complaints, the owner on the HPD registration, the owner's other buildings, and a 0–100 Freeze Score computed by No Heat NYC (not an official city rating). Every row links to its source. If a city dataset doesn't respond, that row says "Unavailable" (never zero) and the Freeze Score is not shown.

<!-- demo-table:start (written by scripts/readme-table.ts from the recorded files; do not edit by hand) -->
**Demo building, 2265 Olinville Avenue, Bronx, NY (recorded Dec 14, 2026)**, as the app labels each figure:

| App label | Value |
|---|---|
| Heat / hot water complaints to HPD, last 30 days | 167 (72 not flagged as duplicates by HPD · from 21 apartments and building-wide) |
| Heat / hot water complaints to HPD since Oct 1, 2026 | 307 (149 not flagged as duplicates by HPD · from 25 apartments and building-wide) |
| Prior winters with heat / hot water complaints (last 5) | 5 of 5 |
| Open heat / hot water violations | 201 (68 heat (§27-2028, 2029, 2032) · 133 hot water (§27-2031) · 201 class C (immediately hazardous) · plus 180 other heating / hot water system violations (boiler access, notices, heat sensors, fixtures)) |
| HPD housing court cases | 17 (6 heat/hot water cases, 5 open/pending) |
| Apartments | 40 |
| Freeze Score | 100/100 |
<!-- demo-table:end -->

These figures come from the recorded run in `public/data/hero-building.json`; the recorder rewrites this table after each recording (`npx tsx scripts/readme-table.ts` does it on its own). They change as the city data updates.

### 3. What the city data doesn't know, from the live web
Tavily searches and reads the web while the city data loads: news coverage, lawsuits and tenant posts about this building and owner. A separate Claude call (the fact-check) writes the web rows from that material; it is the only call that sees web material. It runs in two phases: as soon as the news, tenant, owner-identity and drop-in lanes are in, their material is checked and those rows appear; the landlord dossier (Tavily `/research`, the slowest lane, usually 35 to 55 seconds) keeps researching meanwhile, with up to 110 s, and when it returns its material is checked alone and its rows are appended below; a link already shown is not shown again (links are compared after normalising, as in the URL check below). If the faster lanes all fail while the dossier is still running, their lane cards say "unavailable" and the web section says "Nothing yet from news and tenant searches. Landlord research is still running."; "Live web research didn't respond" appears only if every lane failed, and a fact-check that fails is reported inside the web section. If two rows in the combined list have the same label (case and punctuation ignored) and come from the same site, only the first is kept; the same generic label from two different sites is kept twice. Each row's lane tag comes from which lane's results contain its link, not from the model (one link-to-lane map for the building's whole bundle, so a page that news and the dossier both returned is tagged news in either phase); a row from the drop-in lane that isn't the drop-in center itself is tagged "local help". Code drops rows that only restate the registered owner (labels such as "Owner on record (HPD)", "Property owner", "Head officer"; the owner card shows the registration), rows saying a search or lookup found nothing ("No lawsuits found", "No articles", "No court records for this building", "Not found"; a finding about inaction such as "No action by owner after court order" is kept), and rows whose label, value or detail contains an apartment or unit identifier as the code recognises it: apartment, apt or unit followed by a number or letter ("Apt 6A", "units 4 and 5", "apartments: 1R"), "#6A", a person or household word followed by in/of/from and a unit code ("the tenant in 4C", "tenants of 6A"), a floor-position apartment ("a 6th floor rear apartment", "basement apartment", "the 4th fl. apt", "her third-floor walk-up"), an apartment or person word followed by "on the <floor> floor" ("the apartment on the 5th floor", "a tenant on the sixth floor"), a hyphenated unit code after in/at/of ("in 3-F"), a penthouse code ("PH-B"), "room" followed by digits and a letter ("room 4B"), or "the super's apartment"; the source name is checked too; a count such as "from 20 apartments" is fine, and room and suite numbers made of digits only ("Room 503", "Suite 400") are not treated as apartments; a quote containing one is removed. Each row's date is the cited page's published date as Tavily returned it (search results' published date; the research sources' date when the response has one; extracted and crawled pages have none), set in code, not by the model; without one the row says "date not given", and Claude is told to word any ranking, list position, status or count with the year the page states or add "(date not given)", and to support every sentence with the cited page alone. In the recorded demo the time each row was found is shown as a date and time ("found Dec 14, 12:35 PM"); a live run shows "found 2 min ago". Claude is also told to keep one row per story, to word claims with the date of the source's data rather than as a present condition, and to give every count its scope and date; the section says "Web sources may count different things or dates than the city records above." What the code does to keep those rows honest:

- **Prompted fact-check.** Claude is told to keep only claims supported by the text Tavily returned, to drop claims about a different building or owner, and to copy tenant quotes exactly. This is an instruction to the model; the code does not compare quotes or claims against the page text.
- **URL check (code).** A row is kept only if its URL, after normalising, equals one Tavily returned after the same normalising (lower-case scheme and host, a leading "www." removed, no `#fragment`, no tracking parameters such as `utm_*`, no trailing slash). A different path (including a difference in case), another subdomain or an extra query parameter is dropped.
- **Name guard (code, `lib/agent/name-guard.ts`).** People may be named only if they are owner/officer contacts on the HPD registration, or public officials in an official role. Registration contacts: the same full name, or exactly the name as registered even with an initial (such as "G Grossman"), and in that case only if the declared role names no relative or staff member and the name carries no honorific the registration doesn't ("Mrs. G. Grossman, the owner's wife" is someone else); a lone surname is never enough for a private person, and a relative or staff word in the declared role or in brackets after the name ("Gjok Paloka (son)") blocks the person even when the name matches. Officials (an official named by office and surname, "Mayor Smith", is fine): the declared role must begin with an office title ("Mayor", "State Senator", "Housing Court judge") and name no relative, staff member, tenant, organizer, clerk, aide or spokesperson, and no company, club or league. President and Vice President count only in government forms ("U.S. President", "Borough President"), Commissioner as the bare title or with a government body ("HPD Commissioner"; never with a company, club or league), Judge as the bare title, of a named court ("Housing Court Judge", "Judge of the Bronx Civil Court") or with a court qualifier ("U.S. District Judge"), Speaker only of a legislature ("Speaker of the City Council", "Assembly Speaker"), qualifiers such as "former", "acting" or "deputy" are accepted in front of any of these titles, and roles at a hearing, show, pageant, contest or panel never count, and someone who shares a registered contact's surname never gets through as an official. Claude must list every person it names: a `people` array on each row and a `peopleNamed` list for the explanation, 311 text and letter. The code then checks each declared person against the registration (`lib/names.ts`: same first and last name, honorifics ignored, Jr/Sr must agree on both sides, conservative on middle names and hyphenated surnames). A disallowed person named only in the quote drops the quote; anywhere else in the row (label, value, detail, source name) it drops the row. A declared name that does not appear in the row also drops it. A narrow code backstop catches undeclared names after an honorific ("Ms. Brown", "Ms. J. Brown", "Sra. García") or a family/building-role word ("his son Tomas", "his son, T. Smith", "the super, Mike", "landlord Mike"), on the same line only, and skips headings ("Tenant Reviews", "Resident Advisory Board"), organisations ("manager Dardani Investment Group LLC") and places ("Mother Gaston Blvd"); labels are asked for in sentence case ("Tenant review"). If the explanation is flagged it is left out; a flagged 311 text or letter is replaced by the built-in template's version. Logs record counts only, never names. The declaration is the main check: in tests with the declarations removed, the backstop alone caught roughly half or fewer of the test names, so a private name Claude fails to declare, with no honorific or role word before it, can get through.

`AGENT_DEBUG=1` prints Claude's raw output to the server log for local debugging; that output can include people's names from web pages. It does nothing when `NODE_ENV` is production.

### 4. Owner on record
The "Owner on record" card lists the owner and officer contacts on the building's HPD registration with their roles (for example corporate owner, head officer, officer); managing agents, site managers, lessees and co-op shareholders on the registration are not listed. It also shows the business address and a link to the registration. Registration details are self-reported by the owner and may be out of date.

A Tavily lane searches the web for the registered owner and reads the pages it finds; Claude extracts people and related companies only from those pages, each with its source URL. The server keeps a web-found person only if the page URL came from Tavily **and** the name matches an owner/officer contact on the registration (same first and last name). Those matches are shown under "Also named on public web pages" with their source. A related company is kept only if its name contains an organisation word (LLC, Inc, Corp, Realty, Holdings and similar) or is the registered owner itself, and, once organisation words, street words, numbers, common company words ("Housing", "Asset", "Family") and the registered owner's own words are removed, what is left holds no honorific and no two capitalised words that read as a first and last name, unless that name is a registered owner/officer contact ("Arben Paloka LLC" and "Ms. Rivera LLC" are dropped; "Casanova Realty LLC" is kept, since a single surname-like word is not read as a person). The text is also passed through the same honorific and role-word backstop as the rows. Nothing is marked "confirmed". For the demo building, the registration lists Dardani Investment Group LLC, with Gjok Paloka as head officer.

### 5. What to do now
Written by Claude from the heat verdict, the city record, the tenant's own inputs (apartment, indoor reading, language) and the drop-in center only (from city data; when the city dataset has no center nearby, a Tavily crawl of nyc.gov looks for Code Blue information, and what is shown then is a general city information page about drop-in sites, not a particular center); no other web findings go into it, so it doesn't wait for the web research. The explanation states the time of the check ("At Mon 9:46 AM, with 63°F outside, ...") rather than "right now"; when heat was not required at that time, the 311 text and letter leave out the time and the outdoor temperature and state the legal rule and that heat has not been provided when the law requires it. Complaint counts carry a phrase computed in code from the city data ("from 20 apartments", "from 20 apartments and building-wide" or "building-wide or no apartment given" when no apartment was counted), and the 311 text and letter cite only counts above zero. The letter is addressed to the owner exactly as registered with no honorific, and sets no deadline other than "immediately". A 311 complaint text and a demand letter citing NYC Admin Code §27-2029 and the building's own record, the escalation path (311 → HPD → HP Action in Housing Court → Met Council on Housing / tenant union → City Council member), and the nearest drop-in center from city data. Available in English, Spanish, Chinese, Bengali, Russian and Haitian Creole. The 311 text and letter are labelled "AI-drafted from the records above. Read before sending."

**NYCHA public housing.** NYCHA heat complaints are not in HPD data, so for NYCHA buildings the Freeze Score is not shown, the owner row explains that NYCHA does not file HPD registrations, and the pack is written for NYCHA's Customer Contact Center (718-707-7771 or the MyNYCHA app) instead of 311. If the NYCHA check itself fails, the app says it couldn't tell and gives the NYCHA route as well.

Screenshots will be added after the next recording of the demo.

## How Claude and Tavily work together

Tavily skills used: **Search** (search, extract, crawl), **Research** (structured, streamed `/research`), **Entity** (owner identity).

```
address ─► /api/agent: validate body ─► NYC GeoSearch + match check ─► building (BBL)
             (no clear match: chooser or message, no paid calls)       │
                                                                       ▼
                                                        per-IP rate limit, daily caps
             ├─► Open-Meteo + heat-law code ─► verdict                        (~1s)
             ├─► NYC open data (HPD complaints, violations, litigations,
             │     registrations, buildings; 311 for the map) ─► city records  (seconds)
             └─► Tavily, 5 lanes in parallel (or the 24h cache for this building):
                   landlord dossier  /research + output_schema, streamed
                   recent news       /search topic=news, NYC outlets preferred
                   tenant voices     /search + /extract with a heat query
                   drop-in center    /crawl of nyc.gov DHS (nearest site from city drop-in data)
                   owner identity    /search with two identifiers + /extract
                        │
                        ▼
                 Claude, fact-check phase 1: news, tenants, owner identity, drop-in lanes
                 Claude, fact-check phase 2: the dossier alone, rows appended (URL check + name guard)
                 Claude, owner record (kept only if names match the HPD registration)

             Claude, action pack: verdict explanation, 311 text, letter, escalation,
             from the verdict + city record + tenant inputs + drop-in center only
             (built-in template if Claude is capped or fails)
```

- **The law is code; Claude explains it.** `lib/heat-law.ts` decides whether heat is owed, so the model never guesses at the rule.
- **Computed vs AI-drafted.** The verdict, every city count and the Freeze Score are computed in code. The verdict explanation, web rows, 311 text, letter and escalation wording are written by Claude; the pack is written from city records, not web findings.
- **Streaming.** The page fills in as results land: verdict first, then the pack and the first web rows, the deep landlord research last. While the dossier runs its lane says it is still researching; it shows "unavailable" only if it fails or passes its 110 s limit, and then the first rows stand. Each phase's fact-check fails on its own: if the first one fails, the dossier's rows are still shown when they arrive. The run ends ("done") only after every lane has settled; a lane still running when the run ends shows "didn't finish", and if the connection is cut before the end the page says the run was cut short and what is shown is partial. The route's `maxDuration` is 180 s to cover the dossier plus its fact-check.

## Limits and safeguards

**Spend protection** (`lib/server/`):

- **Web research cache.** Tavily findings, fact-checked rows and the owner record are cached per building for 24 hours from when they were gathered; concurrent runs on the same building share one set of Tavily calls, one fact-check per phase and one owner-record call (each shared call re-reads the cache before it calls Claude). The cache records which lanes' material is already in the rows, so a lane added later (the dossier, a lane that finished after its time limit, a retried lane) is fact-checked alone and appended. A lane that times out keeps running; if it finishes later its result is merged into the cache and checked by the next run. A lane that errored is retried on its own after 60 minutes; so is a lane left pending by a server process that has gone, 60 minutes after that lane's last attempt, so a lane that keeps timing out is tried at most once an hour. If every lane failed, no Claude fact-check call is made. Cached findings show the time they were found.
- **Demo seed.** The demo building is served from a saved recording (`data/hero-web-cache.json`, with its recording time) and does not call Tavily. The seed keeps only the fact-checked rows, the owner record, the drop-in center and each lane's source count and found time, never page text, because it is committed to the repository; the progress list says "Using web research recorded on <date>" and rows show their real found time. The seed is ignored after `DEMO_SEED_MAX_AGE_DAYS` days (default 7), and the building is then researched live like any other.
- **Per-IP rate limits and daily caps**, set by environment variables. A refused request is not counted against the limit that refused it. On `/api/agent` the per-minute (free-route) limit is checked after the request body is validated and before the geocoder is called: a request refused by validation uses no slot, and every request that passes validation uses one free-route slot, including one later refused by the run limit. The per-hour and per-day run limits are fixed windows: each starts at the first counted run and resets an hour (or 24 hours) later; they are not sliding windows. Concurrent runs on the same building make one set of web calls and use one daily web slot.

  **Client IP.** The IP is taken only from a source the host sets. On Vercel (`VERCEL` set) it is `x-vercel-forwarded-for` (the last entry if it holds a list). Vercel's documentation says this header is the same as `x-forwarded-for` and is not overwritten by a proxy placed in front of Vercel; it does not say whether a client can set it. This has not been tested on a live deployment. Elsewhere, if `TRUSTED_PROXY_HOPS` is n ≥ 1, it is the n-th entry from the right of `X-Forwarded-For` (set it to the number of proxies you run in front of the app). In both cases the value is used only if it looks like an IPv4 or IPv6 address of at most 45 characters. Otherwise forwarding headers are ignored and all visitors share one bucket, so the per-IP limits act as site-wide limits.

  | Variable | Default | What happens when reached |
  |---|---|---|
  | `RATE_LIMIT_RUNS_PER_HOUR` | 5 | Full runs per IP per hour; 429 with a "try again in N minutes" message |
  | `RATE_LIMIT_RUNS_PER_DAY` | 15 | Full runs per IP in a fixed 24-hour window that starts at the first counted run |
  | `RATE_LIMIT_FREE_PER_MINUTE` | 60 | Requests per IP per minute to `/api/building`, `/api/nearby`, `/api/geocode`, and the address check in `/api/agent` |
  | `DAILY_WEB_RUN_CAP` | 30 | Runs per day that may call Tavily; after that, live web research pauses and city records plus the pack still work |
  | `DAILY_PACK_RUN_CAP` | 150 | Runs per day that may call Claude; after that, the built-in pack is shown, with a notice that live research is paused if no cached findings exist |

- **Built-in fallback pack.** If Claude is capped or fails, a fixed English template (`lib/pack-template.ts`) with the same escalation steps is shown, labelled "Showing the standard action pack." (for other languages, "Showing the standard action pack in English.")
- **Input checks.** Request bodies are limited to 4 KB; the address must be 3–200 characters, the language one of the six supported, `indoorF` a number (or numeric string), and `bbl` 10 digits.

**Privacy.** There is no database of searches. The typed address is never logged. `/api/geocode` and `/api/nearby` take the address or the building's coordinates in a POST body (not the URL), and `/api/building` accepts only a BBL. The address goes to NYC GeoSearch; the matched address, tax lot or location go to NYC Open Data, Open-Meteo, Tavily and Claude; the apartment and indoor temperature (if given) go to Claude to write the complaint and letter. The map provider (OpenFreeMap, or Mapbox if `NEXT_PUBLIC_MAPBOX_TOKEN` is set) receives map-tile requests for the area around the building. Web findings about a building (not who asked) are kept in server memory up to 24 hours (the demo building's are a recording), and a count of requests per network address is kept up to a day to limit abuse. The hosting provider keeps its own request logs.
- **The store is in memory.** Caches, rate limits and caps live in server memory (`lib/server/store.ts`). They protect a single server process only. On serverless hosting each instance has its own counters that reset on a cold start, so they are not global; a deployment needs a durable store (for example Redis) behind the same interface (`get`, `set` with TTL, `incr`, `decr`).

**Known data limits:**

- **NYCHA:** heat complaints go to NYCHA, not HPD, so the HPD record understates problems; no score is shown.
- **Tax lots:** city data is by tax lot (BBL). On a lot with several buildings, counts cover all of them, and the app says so.
- **Co-ops and condos:** the HPD registration may list a board or managing agent rather than an individual owner, and some buildings have no current registration ("None found").
- **Delays:** city datasets update on their own schedules, usually daily, so the newest complaints may be missing. Registration data is self-reported.
- **Web findings** depend on what Tavily finds and can be incomplete; the name guard can miss or over-catch names (see above).

## Run it

You need Node 20+, an Anthropic key and a Tavily key (a Mapbox token is optional; without it the map uses MapLibre + OpenFreeMap). The 3D map needs WebGL (in Chrome: Settings → System → "Use graphics acceleration when available").

```bash
npm install
cp .env.example .env    # add ANTHROPIC_API_KEY, TAVILY_API_KEY (optional NEXT_PUBLIC_MAPBOX_TOKEN); never commit .env
npm run dev             # http://localhost:3000
```

**Deploying.** Share links and images use `NEXT_PUBLIC_SITE_URL`; on Vercel it falls back to `VERCEL_PROJECT_PRODUCTION_URL`. On any other host, set `NEXT_PUBLIC_SITE_URL` (for example `https://example.org`) before `npm run build`, or share tags will point at localhost. Also set `TRUSTED_PROXY_HOPS` if you run behind a proxy (see Limits).

Replay a recorded real run without spending credits: http://localhost:3000/?demo=1 (add `&speed=2` to speed it up). The replay shows a banner, "Recorded demo from <date, time>. Enter your address for a live result.", and keeps the recording's real times; if the live server can't be reached the app shows an error rather than falling back to the recording. To re-record it (run it between 10 PM and 6 AM New York time to show the night rule): `npx tsx --env-file=.env scripts/agent-record-hero.ts`. It writes the replay (`public/data/hero-events.json`), the stripped seed (`data/hero-web-cache.json`, built from what the run showed), the city record and the map dots.

## Code map

| Path | What |
|---|---|
| `app/api/agent/route.ts` | Validates the request, checks the address match and rate limit, then streams the run (server-sent events). |
| `app/api/geocode/`, `building/`, `nearby/` | Free routes: address match (POST body), city record (by BBL only), nearby complaints (rate limited per minute). |
| `app/opengraph-image.tsx`, `twitter-image.tsx`, `apple-icon.tsx` | Share image and icons (`lib/og/share-image.tsx`). |
| `lib/agent/run.ts` | Orchestration: lanes, per-building cache, shared in-flight jobs, caps, fallbacks, disconnect handling. |
| `lib/agent/claude.ts` | Claude call: web rows (exact URL check, declared people), verdict explanation, action pack. |
| `lib/agent/name-guard.ts` | Checks the people Claude declares against the registration, plus a narrow honorific / role-word backstop. |
| `lib/agent/entity.ts` | Owner record from Tavily pages, filtered to HPD owner/officer names. |
| `lib/tavily/lanes.ts` | The five Tavily lanes. |
| `lib/data/` | NYC open data: GeoSearch and address matching (`geomatch.ts`), `chooseBuilding` for the server-side chooser check, HPD complaints / violations / litigations / registrations / buildings (`building.ts`, `building-constants.ts`), New York time helpers (`time.ts`), Socrata client, Open-Meteo, drop-in centers. |
| `lib/server/` | In-memory store, client IP and rate limits, daily caps, web cache (partial bundles, retries, demo seed), request validation. |
| `lib/heat-law.ts` | The NYC heat rule as plain code. |
| `lib/freeze-score.ts` | Freeze Score weights and calculation. |
| `lib/pack-template.ts` | Built-in action pack and escalation steps. |
| `lib/names.ts`, `lib/languages.ts`, `lib/site-config.ts` | Name matching, supported languages, contact and code links. |
| `components/` | 3D map (Mapbox, MapLibre fallback), results panel, About sheet. |
| `public/data/` | Snapshots: citywide dots, and a recorded demo run for replay. |
| `data/hero-web-cache.json` | Saved web research for the demo building. |
| `scripts/agent-record-hero.ts` | Re-records the demo run. |
| `docs/PRD.md` | The product spec we built from. |

## Credits

Built on Tavily's [hackathon starter](https://github.com/lakshyaag-tavily/tavily-hackathon-starter) (MIT, see `LICENSE`); `.agents/skills/` and `quickstart/claude.py` come from it. Data: NYC Open Data (311, HPD), NYC Planning Labs GeoSearch, Open-Meteo, OpenStreetMap / OpenFreeMap.

Information, not legal advice. Not affiliated with the City of New York.
