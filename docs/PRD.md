# No Heat NYC: PRD

**Event:** Claude Community × Tavily Build Day, NYC, Sat Dec 12 2026. 3-person team, ~2h55m build.
**Deadline:** recorded demo submitted by 3:15 PM (target 3:05). Top 5 present to judges.
**One line:** Type an NYC address. In about 20 seconds, learn whether your landlord owes you heat right now, see the building's record with sources, and get the text and steps to make them fix it.

**Roles (from PITCH.md):** T1 = Map & Data. T2 = Agent & Tavily. Kartik = Product, Outputs & Demo.

---

## 1. Problem

**Who:** NYC renters without heat in winter, and the people who help them.

**Pain:** they sit in coats, file 311 complaints, and hear nothing back.

**Evidence**
- **234,474** unique heat complaints Dec 1 2025 to Feb 3 2026, up 11% year over year ([RentHop](https://www.renthop.com/research/heat-complaints-2026/)).
- **901 buildings** with persistent heat problems for 7 straight years, 2017 to 2024 ([NYC Comptroller, *Turn Up the Heat* 2025 update](https://comptroller.nyc.gov/reports/turn-up-the-heat-2025-update/)).
- Mayor Mamdani's Nov 15 2026 no-heat reel drew **~2.7M likes**; commenters report 54°F indoors and "nothing happens" after complaints ([Instagram](https://www.instagram.com/reel/Dfx2rZXRYqJ/)).
- **86,942** HPD heat/hot-water complaint records Oct 1 to Dec 11 2026, from our live query of [ygpa-z7cr](https://data.cityofnewyork.us/d/ygpa-z7cr).

**The gap:** tenants can't tell if they are legally owed heat right now, can't see what happened to their complaint, and can't escalate against landlords who do this every winter. The data is public. Nobody has stitched it together.

## 2. Users

- **Tenant** (Maria, Bronx): radiator cold for days, no callback. Wants "am I in the right, and what do I do next?" on her phone, in her language.
- **Adult child of an elderly parent** (Dev): lives elsewhere, can't check mom's apartment. Wants to check her building, send a letter for her, and find a warm place tonight.
- **Tenant organizer** (Tasha): wants the freezing buildings near her, who owns them, and a way to get neighbors filing together.

## 3. Input

| Input | Required | Notes |
|---|---|---|
| NYC address | Yes | Geocoded by NYC GeoSearch to lat/lng + BBL |
| Thermostat photo | No | Read by Claude vision, logged as timestamped evidence |
| Language | No | Default English |
| Apartment / unit | No | Goes into the 311 text and letter |
| Current time | Implicit | NYC local time, drives day/night rule |
| Outdoor temperature | Implicit | Live from Open-Meteo at the address |

## 4. Output

1. **3D map fly-to** to the building, with nearby buildings highlighted by recent heat complaints.
2. **"Heat owed right now" verdict:** yes/no, required indoor minimum, and the reason (time, outdoor temp, rule).
3. **Building report card:** rows from city data and rows from Tavily web results, visually separated. Every row has a source link. Includes a Freeze Score.
4. **Landlord portfolio:** owner's other buildings and their complaint counts, lit up on the map.
5. **Action pack:** 311 complaint text, demand letter, escalation path (HPD, HP Action in Housing Court, tenant union, council member), nearest warm place tonight.
6. **Multilingual:** the site, the verdict and the next steps in the chosen language; the 311 text and demand letter in English.

## 5. What Claude does

- **Orchestrates the agent loop.** Tool use: Claude decides which tools to call, with what queries, and in what order (geocode, city records, weather, heat law, Tavily, drafting).
- **Explains the heat-law verdict.** The rule is deterministic code (Section 9). Claude only explains the result in plain language.
- **Synthesizes the report card** with citations. Any claim without a tool result and URL behind it is dropped before render.
- **Writes** the 311 complaint text and the demand letter, citing the specific rule and the building's records.
- **Reads thermostat photos** with vision.
- **Translates** the action pack.
- **Model:** latest Claude. Opus 5.5 (`claude-opus-5-5`) or Sonnet 5.5 (`claude-sonnet-5-5`). Open decision: speed vs quality (Section 11).

## 6. What Tavily does and what it looks for

Tavily searches **web pages, not datasets**. It finds what city data can't: lawsuits, press, tenant posts, tonight's warming sites.

| Looking for | Query shape |
|---|---|
| Owner / address in recent news | `/search` owner + address, `topic=news`, `time_range=month` |
| Tenant posts | `include_domains`: reddit.com, openigloo.com |
| Worst Landlords Watchlist | `include_domains`: landlordwatchlist.com |
| Ownership network | `include_domains`: whoownswhat.justfix.org |
| AG lawsuits | `include_domains`: ag.ny.gov |
| HPD press releases | `include_domains`: nyc.gov |
| Local news | `include_domains`: thecity.nyc, citylimits.org, gothamist.com, nypost.com |
| Tonight's Code Blue / warming sites | nyc.gov, `max_age_hours=0` for freshness |

### Tavily plan: four lanes in parallel

After the address resolves, the backend fires four Tavily lanes at once (async client). Each lane uses a different advanced feature and fills its own panel live, so judges see exactly what Tavily added.

| Lane | Endpoint + advanced params | What it returns | Where it shows |
|---|---|---|---|
| 1. Landlord dossier | `/research`, `output_schema`, `stream=true`, `citation_format="numbered"`, model mini | Structured JSON: lawsuits, enforcement, news, tenant reports, on Worst Landlords Watchlist (yes/no), each with a source | Report card web rows, no reformatting by Claude |
| 2. Recent news | `/search`, `topic="news"`, `time_range="month"`, `search_depth="advanced"`, `include_answer="advanced"`, `include_domains` + `include_domains_mode="prefer"` (thecity.nyc, citylimits.org, gothamist.com, ag.ny.gov), `include_images=true` | Dated headlines, one-paragraph summary, building photo | News strip + report card header photo |
| 3. Tenant voices | `/search` on reddit.com, openigloo.com with `chunks_per_source=3`, then `/extract` on top 2 to 3 URLs with `query="heat, boiler, radiator"` | Only the heat-related paragraphs, so quotes are verbatim | "What tenants say" quotes |
| 4. Warm place tonight | `/crawl` on the nyc.gov homeless services site with `instructions="pages listing warming centers or Code Blue locations open tonight"`, `max_age_hours=0` | Tonight's warming sites, fetched fresh | Action pack "warm place tonight" |

**Lane 1 output_schema (draft)**

```json
{
  "owner": "string",
  "on_worst_landlords_watchlist": "boolean",
  "lawsuits": [{"title": "string", "date": "string", "source": "url"}],
  "enforcement": [{"what": "string", "date": "string", "source": "url"}],
  "news": [{"headline": "string", "date": "string", "source": "url"}],
  "tenant_reports": [{"quote": "string", "date": "string", "source": "url"}]
}
```

**Two extras that make Tavily visible**
- **Fact check:** before a claim goes on the card, Claude checks it against the extracted page text. Unsupported claims are dropped. Pitch line: "Tavily doesn't just find claims, it backs them up."
- **Freshness label:** every web row shows "found 2 min ago" plus the source's date. Proves it's live, not model memory.

**Who does what**
- **Tavily:** finds, reads, structures the live web.
- **Claude:** picks which lanes to run (skip lane 4 outside heat season), resolves conflicts between sources, fact-checks, writes the verdict and letters.

**Credits per address (8,000 each, 24,000 team)**

| Call | Credits |
|---|---|
| `/research` mini | 4 to 110 |
| 2 to 3 advanced searches | 2 each |
| `/extract` | about 2 |
| `/crawl` | about 3 to 10 |
| **Total** | **about 20 to 130** |

That's hundreds of runs. Pre-run the hero address once and cache it as the demo fallback.

**Verify in the first 15 minutes**
- `/research` without streaming returns a request id first; the result-fetch endpoint is unverified. Use streaming, or confirm in docs.
- Python SDK parameter names: the names above come from the REST docs; confirm the SDK matches.
- If nyc.gov blocks the crawl: fall back to the Drop-In Centers dataset (`bmxf-3rd4`) plus a plain search.

**Known limit:** NYSCEF court records block automated access. Rely on news coverage of cases instead.

## 7. How this helps the user

| Before | After |
|---|---|
| "Is 60°F at 9pm illegal?" Unsure, so does nothing | Verdict with the rule, time, and outdoor temp |
| Files 311, never sees the outcome | Sees the building's complaints, violations, and court cases with sources |
| Thinks it's one broken boiler | Sees the owner's other buildings and the pattern |
| Doesn't know what to write or where to go next | Copy-ready 311 text, demand letter, and escalation path |
| Cold tonight with no plan | Nearest warm place tonight |
| English-only information | The site, verdict and next steps in their language |

## 8. Datasets & APIs

Join key: **BBL** across city datasets; **BIN** for footprints.

| Name | ID / URL | Fields we use | Join key | Key? |
|---|---|---|---|---|
| 311 Service Requests | [erm2-nwe9](https://data.cityofnewyork.us/d/erm2-nwe9) | complaint_type, created_date, status, resolution, lat/lng, bbl | BBL | No |
| HPD Complaints and Problems | [ygpa-z7cr](https://data.cityofnewyork.us/d/ygpa-z7cr) | heat complaints, status, dates, bbl. Freshest source | BBL | No |
| HPD Violations | [wvxf-dwi5](https://data.cityofnewyork.us/d/wvxf-dwi5) | open/closed violations, inspection dates | BBL | No |
| HPD Litigations | [59kj-x8nc](https://data.cityofnewyork.us/d/59kj-x8nc) | housing court cases by building | BBL | No |
| HPD Registrations | [tesw-yqqr](https://data.cityofnewyork.us/d/tesw-yqqr) | building to registration ID | BBL | No |
| HPD Registration Contacts | [feu5-w2e2](https://data.cityofnewyork.us/d/feu5-w2e2) | owner / agent / corporation names | Registration ID | No |
| HPD Buildings | [kj4p-ruqc](https://data.cityofnewyork.us/d/kj4p-ruqc) | building metadata, units | BBL | No |
| Building Footprints | [5zhs-2jue](https://data.cityofnewyork.us/d/5zhs-2jue) | height_roof, bin, base_bbl | BIN / BBL | No |
| Homeless Drop-In Centers | [bmxf-3rd4](https://data.cityofnewyork.us/d/bmxf-3rd4) | 24/7 warm places, address | Location | No |
| NYC GeoSearch | geosearch.planninglabs.nyc | address to lat/lng + BBL (verified) | produces BBL | No |
| Open-Meteo | api.open-meteo.com | current temperature_2m (°F) | lat/lng | No |
| Tavily | api.tavily.com | /search, /extract, /research | n/a | Yes |
| Claude API | api.anthropic.com | Messages API, tool use, vision | n/a | Yes |
| OpenFreeMap tiles | openfreemap.org | building-3d layer | n/a | No |

**Gotchas**
- 311 changed `complaint_type` casing around Dec 1 to `Heat/Hot Water`. Always filter `upper(complaint_type)='HEAT/HOT WATER'` and use `$order=created_date DESC` (otherwise you get old rows).
- Sample: BBL **2028210010** (1520 Grand Concourse) has **332** records in ygpa-z7cr. Good hero candidate.

## 9. Heat law

Source: [HPD Heat and Hot Water](https://www.nyc.gov/site/hpd/services-and-information/heat-and-hot-water-information.page).

- Heat season: **Oct 1 to May 31**.
- **6am to 10pm:** if outdoor < 55°F, indoor must be ≥ **68°F**.
- **10pm to 6am:** indoor must be ≥ **62°F**, regardless of outdoor temp.
- Hot water ≥ **120°F**, year-round.

Implemented as a pure, tested function: `owedHeat(nowNYC, outdoorF) -> { required, minIndoorF, reason }`. Optional `indoorF` (from thermostat photo) returns `violation: true/false`. Owner: Kartik.

## 10. Scope

**MVP (must work by 3:00)**
1. Address search, map fly-to, nearby buildings colored by recent heat complaints.
2. Heat-owed verdict (live weather + time + law function), explained by Claude.
3. Building report card from city data with Freeze Score and sources.
4. Tavily research rows (news, lawsuits, tenant posts), each cited.
5. Action pack: 311 text, demand letter, escalation path.

**Stretch (only if MVP is green by 1:50)**
- Landlord portfolio join and map highlight.
- Thermostat photo reader + evidence log.
- Multilingual action pack.
- Warm place tonight (drop-in centers + Tavily Code Blue search).
- Opening citywide "freezing buildings" pulse map.
- Tavily `/research` deep dive.

**Out of scope (pitch only)**
- SMS / voice line, user accounts, neighbor sign-up and group HP Action packets, IoT temperature loggers, weekly reports to officials, filing 311 on the user's behalf.

## 11. Open technical decisions

| Decision | Options | Recommendation | Owner / when |
|---|---|---|---|
| 3D map renderer | MapLibre + OpenFreeMap (free, no key) / Mapbox Standard (free-tier token) / Google Photorealistic 3D Tiles (Google Cloud key with billing) | Compared visually (see the 3D map comparison section). Leaning Mapbox Standard with the night preset: big quality jump for a 5-minute token; Google only if a teammate already has a billing-enabled Cloud key. Kartik decides | Kartik, before 12:20 |
| Frontend framework | Next.js App Router / Vite + React | Next.js: API route and UI in one repo, easy deploy | T1, by 12:30 |
| Backend location | Next.js API route / separate Python FastAPI | Next.js API route; one language, one deploy | T2, by 12:30 |
| Streaming | SSE / plain JSON | SSE so judges see agent steps; plain JSON as fallback | T2, by 12:30 |
| Claude model | Opus 5.5 / Sonnet 5.5 | Time one full run on each; pick Sonnet if Opus is too slow for a 20s demo | T2, by 1:15 |
| Agent design | Free tool-use loop / fixed pipeline / hybrid | Hybrid: Claude chooses tools, system prompt gives an order hint, hard cap of 8 tool calls | T2, by 12:30 |
| Tavily search depth | basic / advanced | basic for live calls; advanced for the precomputed hero run. 8,000 credits per builder is ample | T2, by 1:00 |
| Caching / fallback | none / cached JSON for hero address / full precompute | Cached JSON for hero address + citywide dots in `/public`; live call replaces it if it returns in time | T1 + T2, by 1:50 |
| Hosting | Vercel via `npx` / local-only demo | Local-only for the recording; Vercel only if time allows | Kartik, by 2:30 |
| Hero demo address | 1520 Grand Concourse (BBL 2028210010) / other high-complaint building | Pick one with high complaints, open violations, and real Tavily hits; verify all three | Kartik, by 12:30 |
| Owner matching for portfolio | Exact corporation name / fuzzy | Exact corp name + business address; label "likely same owner" | T1, at stretch start |
| Letter output | Copy text / PDF | Copy text for MVP; PDF is stretch | Kartik, by 1:00 |
| Language list | English + Spanish / + Chinese, Bengali, Russian, Haitian Creole | Ship Spanish first; add others only if free (Claude translation costs no build time) | Kartik, at stretch |
| Complaint time window | 7 days / 30 days | 30 days for the report card count; 7 days for map "now" coloring. Label windows on screen | T1, by 1:00 |
| Freeze Score formula | Weighted sum of season complaints, open heat violations, litigations, repeat seasons | Simple weighted sum, normalized 0 to 100, weights in one config file; show the inputs on hover | T1, by 1:15 |

## 12. Success criteria and risks

**Demo success**
- Hero address goes from typing to verdict, report card, and action pack in one take, under ~90 seconds total.
- Every report card row has a clickable source; zero uncited claims on screen.
- Verdict matches the law function for the live time and temperature.
- At least one Tavily result appears that no city dataset has (news, lawsuit, or tenant post).
- Recording submitted by 3:05.

**Risks**

| Risk | Mitigation |
|---|---|
| Socrata slow or down | Cached hero JSON and citywide dots |
| 311 lag | HPD Complaints (ygpa-z7cr) as primary; label windows honestly |
| Tavily slow live | Precomputed hero research; live call races it |
| Agent wanders | 8-call cap, order hint, deterministic law function |
| Hallucinated landlord facts | Drop anything not tied to a tool result URL |
| Messy LLC names | "Likely same owner" wording |
| Legal advice concern | "Information, not legal advice"; link HPD and Housing Court pages |
| Scope creep | Hard freeze at 2:30, bug fixes only |
