# Agent guide

This repo is No Heat NYC, built at the Claude Community × Tavily Build Day (NYC, Dec 12 2026) from Tavily's hackathon starter. The spec is `docs/PRD.md`; read it before building features.

## Web access for your coding agent

Use Tavily whenever a task needs live information:

- **Recent or changing information** (news, prices, releases, anything newer than your training data): search.
- **Documentation and code examples** (API docs, library usage): search, then read the page.
- **A specific URL**: extract it instead of guessing its contents.

How to reach Tavily, in order of preference:

1. Tavily MCP tools (`tavily_search`, `tavily_extract`, `tavily_map`, `tavily_crawl`, `tavily_research`) if your tool list has them. The server is configured in `.mcp.json`.
2. The `tvly` CLI, as described in the skills under `.agents/skills/`.

Start with the `tavily-search` skill.

## Building in this repo

- **Stack:** Next.js 16 App Router + TypeScript + Tailwind, `@anthropic-ai/sdk`, `@tavily/core`, `mapbox-gl` (fallback `maplibre-gl`). The Python `quickstart/claude.py` is reference only for the Claude + Tavily tool loop.
- **Read `.agents/skills/tavily-sdk/SKILL.md` first** (and its `references/` files) whenever writing code that calls `@tavily/core`. Check exact JS signatures in `node_modules/@tavily/core/dist/index.d.ts`.
- **Contracts:** `lib/types.ts` (shared types + SSE events), `lib/data/index.ts` (data layer signatures), `lib/heat-law.ts` (deterministic heat rule). Add optional fields only; never rename.
- **Claude:** `ANTHROPIC_API_KEY`; model from `process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5"`.
- **Secrets** live in `.env` (Next.js loads it). Never commit or print their values. Scripts: `npx tsx --env-file=.env scripts/x.ts`.
- **Build Day project:** No Heat NYC (Track 1 City Hall Decoded, overlapping Track 3). `IDEAS.md` examples are illustrations only.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
