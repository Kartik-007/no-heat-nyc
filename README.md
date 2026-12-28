# No Heat NYC

**Type a New York City address. Find out if your landlord owes you heat right now, see the building's record, and get a complaint you can send.**

**[Try it live](https://no-heat-nyc.vercel.app)** · [Watch a recorded run](https://no-heat-nyc.vercel.app/?demo=1) (press "Am I owed heat?") · [How it works in detail](docs/DETAILS.md)

![No Heat NYC checking a Bronx building: the heat check, the building's record, and a drafted 311 complaint](docs/media/demo.gif)

*A recorded run, sped up and trimmed. A full live run usually takes about a minute.*

🏆 First place in New York at the Claude Community x Tavily Build Day, December 12, 2026.

## Why

From October to May, New York landlords must keep apartments at 68°F or more during the day when it's below 55°F outside, and 62°F or more at night. Many don't. A cold tenant needs three answers: is this illegal right now, has this building done it before, and what do I do next?

## What you get

- **A yes or no.** Is heat legally required at this hour, at this temperature?
- **The building's record.** Complaints, open violations, court cases and past winters, each linked to its city source.
- **What the web knows.** News, lawsuits and tenant posts about the building, with links.
- **Something to send.** A 311 complaint and a letter to the landlord, plus the next steps if nothing happens.
- **Six site languages.** English, Spanish, Chinese, Bengali, Russian and Haitian Creole. The complaint and letter stay in English, so 311 and the owner can read them.

## How it works

```mermaid
flowchart LR
  A[Address] --> B[Match the building]
  B --> C[Heat-law check<br/>plain code]
  B --> D[City records<br/>NYC Open Data]
  B --> E[Web research<br/>Tavily]
  C --> F[Claude drafts the<br/>complaint and letter]
  D --> F
  E --> G[Claude checks the findings]
  G --> H[Code drops any link<br/>the search didn't return]
  F --> I[Your report]
  H --> I
```

**The law is code; Claude explains it.** The model never decides whether heat is owed, and never counts complaints. The complaint and letter are drafted from the heat check, the city records and what you typed, never from the web findings.

## How I check it

- Every web finding must link to a page the search returned. Code drops the rest.
- People are named only if they are on the city's owner registration, or are public officials in that role. Code checks this too, though it can miss a name.
- If a city dataset doesn't answer, the app says "Unavailable". It never shows zero.
- If Claude is down or over budget, you still get the heat check, the city records and a standard complaint.

## Limits

- Claude is told to keep only claims the page supports, but code checks the link, not the claim. Read the source.
- There is no scored test set for the web findings yet.
- City data can lag by a day or more. Public housing complaints aren't in it, and the app says so.
- This is information, not legal advice, and it isn't affiliated with the City of New York.

[More on limits, privacy and spending caps](docs/DETAILS.md#limits-and-safeguards)

## Run it

You need Node 20+, an Anthropic key and a Tavily key.

```bash
git clone https://github.com/Kartik-007/no-heat-nyc.git
cd no-heat-nyc
npm install
cp .env.example .env    # add ANTHROPIC_API_KEY and TAVILY_API_KEY
npm run dev             # http://localhost:3000
```

To replay the recorded run without spending credits, open http://localhost:3000/?demo=1. Before putting it on a public address, read [Running it in public](docs/DETAILS.md#running-it-in-public).

## Built with

TypeScript, Next.js, the Claude API, Tavily, NYC Open Data, Open-Meteo and MapLibre. It started from Tavily's [hackathon starter](https://github.com/lakshyaag-tavily/tavily-hackathon-starter) (MIT).

[MIT license](LICENSE)
