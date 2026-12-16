"use client";

import { createContext, useContext, useMemo, useRef, useState } from "react";
import type { ReportRow } from "@/lib/types";
import { LANES, ago, type RunState } from "@/lib/client/state";
import { cleanPack } from "@/lib/client/pack";
import { matchedWebPeople, registrationPeople } from "@/lib/client/owner";
import { NYCHA_CCC_URL } from "@/lib/pack-template";
import AboutLink, { FreezeTable, openAbout } from "./About";
import { complaintSentence, displayCityRow, leadWithNonDup, portfolioCounts } from "@/lib/complaint-count";
import { WEB_RESEARCH_PAUSED_TEXT } from "@/lib/notices";
import { dataDatesLine } from "@/lib/client/data-dates";
import { displayName, sentenceCase } from "@/lib/client/name-style";
import { plainDash } from "@/lib/client/plain-dash";
import { displayAddress } from "@/lib/address";
import { track } from "@/lib/client/track";

// Plain source names for the grey tags in the progress list (the server sends short tool ids; an older recording too).
const TOOL_NAME: Record<string, string> = {
  geosearch: "NYC address lookup",
  weather: "Open-Meteo weather",
  "nyc-open-data": "NYC Open Data",
  tavily: "Tavily web search",
  cache: "saved earlier",
  claude: "Claude",
};
// Step labels in plain words ("Searching the live web (5 lanes)" in older recordings).
const stepText = (l: string) => l.replace(/\s*\(\d+ lanes?\)/i, "").replace(/\blanes\b/gi, "searches").replace(/\blane\b/gi, "search");

// One short sentence under each report section heading: what it is and where it comes from.
function Lead({ children }: { children: React.ReactNode }) {
  return <p className="-mt-1 mb-2 text-[12.5px] leading-snug text-[var(--mute)]">{children}</p>;
}

// Plain lane names for row tags, the same words the lane cards use.
const LANE_NAME: Record<string, string> = { dossier: "landlord research", news: "news", tenants: "tenant voices", warm: "drop-in center", entity: "owner identity" };

// Source dates as the source gave them: a date-only value is a calendar date (no time-zone shift), a month-only value
// stays a month, and a full timestamp is shown in New York time.
// Impossible dates ("2026-13-45", "2026-02-30", "2026-00") and anything that doesn't parse give "" (nothing shown).
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const daysIn = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate(); // mo is 1-12
export function fmtDate(d: string): string {
  const s = (d ?? "").trim();
  const ymd = (y: number, mo: number, day: number) =>
    mo >= 1 && mo <= 12 && day >= 1 && day <= daysIn(y, mo)
      ? new Date(Date.UTC(y, mo - 1, day)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
      : "";
  // Date-only, midnight UTC, or a floating New York timestamp (city data, no offset): read the calendar date as written.
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?|T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)?$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{4})-(\d{2})$/);
  if (m) return +m[2] >= 1 && +m[2] <= 12 ? new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : "";
  m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{4})$/); // "Nov 2026", "November 2026"
  if (m) return MONTHS.some((x) => x.toLowerCase().startsWith(m![1].toLowerCase()) && (m![1].length === 3 || x.toLowerCase() === m![1].toLowerCase())) ? s : "";
  if (/^(19|20)\d{2}$/.test(s)) return s;
  m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/); // "Dec 10, 2026", "December 10 2026"
  if (m) {
    const i = MONTHS.findIndex((x) => x.toLowerCase().startsWith(m![1].toLowerCase()) && (m![1].length === 3 || x.toLowerCase() === m![1].toLowerCase()));
    return i >= 0 ? ymd(+m[3], i + 1, +m[2]) : "";
  }
  // Other full timestamps (with an offset) in New York time; the date part must itself be a real date.
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (m && !ymd(+m[1], +m[2], +m[3])) return "";
  const t = Date.parse(s);
  // ISO timestamps with an offset, or RFC 2822 ("Fri, 20 Nov 2026 16:30:00 GMT", from feeds and HTTP headers).
  const rfc = /^[A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}(?::\d{2})?\s+(?:GMT|UTC|[+-]\d{4})$/.test(s);
  if (Number.isNaN(t) || !(/^\d{4}-\d{2}-\d{2}T/.test(s) || rfc)) return "";
  if (rfc) {
    const r = s.match(/^[A-Za-z]{3},\s+(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/)!;
    const mo = MONTHS.findIndex((x) => x.slice(0, 3).toLowerCase() === r[2].toLowerCase());
    if (mo < 0 || !ymd(+r[3], mo + 1, +r[1])) return "";
  }
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
}

/** "Dec 14, 12:39 AM" in New York time. */
function fmtRecorded(ms: number) {
  return new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// In a replay, "found 9 hr ago" would be measured against the viewer's clock: show the found time as a date and time.
const ReplayContext = createContext(false);
function useFound() {
  const replay = useContext(ReplayContext);
  return (at?: string | number) => (replay && at != null ? fmtRecorded(typeof at === "number" ? at : Date.parse(at)) : ago(at));
}

function ReplayBanner({ recordedAt }: { recordedAt?: number }) {
  return (
    <div role="status" className="nh-in rounded-xl border border-[#3a5272] bg-[#10233b] px-4 py-3 text-[14px] font-semibold text-[#cfe3ff]">
      Recorded demo{recordedAt ? ` from ${fmtRecorded(recordedAt)}` : ""}. Enter your address for a live result.
    </div>
  );
}

function Spinner() {
  return <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-[var(--ice)] border-t-transparent" />;
}
function Check() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2.5">
      <path d="M3 8.5l3 3 7-7" />
    </svg>
  );
}

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`nh-card nh-in ${className}`}>{children}</section>;
}

function H({ children }: { children: React.ReactNode }) {
  return <h4 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-[var(--mute)]">{children}</h4>;
}

export function Shimmer({ lines = 3 }: { lines?: number }) {
  return (
    <div className="nh-card space-y-2">
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="nh-shimmer h-3.5 rounded" style={{ width: `${90 - i * 18}%` }} />
      ))}
    </div>
  );
}

// Demo replays a recorded run: show when it was recorded instead of a stale "now".
function recordedLabel(s: RunState) {
  const v = s.verdict!;
  const obs = s.weather?.observedAt ?? "";
  const m = obs.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const date = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
  return `Recorded ${[v.nowNYC.split(" ")[0], date].filter(Boolean).join(" ")}${date ? "," : ""} ${v.nowNYC.split(" ").slice(1).join(" ")}`;
}

function VerdictCard({ s, demo }: { s: RunState; demo?: boolean }) {
  const v = s.verdict!;
  const yes = v.required;
  return (
    <section className={`nh-in rounded-2xl p-5 ${yes ? "bg-[var(--red)] text-white shadow-[0_10px_40px_-10px_#ff4a3d99]" : "bg-[var(--card)]"}`}>
      <div className="mb-1 text-[12px] font-semibold uppercase tracking-widest opacity-80">Heat check · {demo ? recordedLabel(s) : v.nowNYC}</div>
      <h2 className="font-display text-[26px] leading-[1.05]">
        {yes ? (
          <>YES, heat {demo ? "was owed then" : "is owed right now"}{v.minIndoorF ? <>: at least {v.minIndoorF}°F</> : null}</>
        ) : (
          <>{demo ? "Not required at that time" : "Not required right now"}</>
        )}
      </h2>
      <p className="mt-2 text-[14px] opacity-90">
        {Math.round(v.outdoorF)}°F outside{s.weather?.source ? ` (${s.weather.source})` : ""}.{s.explanation ? "" : ` ${v.reason}`}
      </p>
      {v.indoorF != null && (
        <div className={`mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-[14px] font-semibold ${v.violation ? "bg-white text-[var(--red)]" : "bg-black/20"}`}>
          {v.violation ? "Violation" : "Within the law"}: your apartment is {v.indoorF}°F
        </div>
      )}
      {s.explanation ? (
        <p className="nh-in mt-3 border-t border-white/25 pt-3 text-[14px] leading-relaxed">{leadWithNonDup(s.explanation)}</p>
      ) : s.running ? (
        <div className="mt-3 space-y-1.5 border-t border-white/25 pt-3">
          <div className="nh-shimmer-light h-3 w-11/12 rounded" />
          <div className="nh-shimmer-light h-3 w-8/12 rounded" />
        </div>
      ) : null}
    </section>
  );
}

// A web search the server skipped or stopped because live web research is paused (the provider refused): shown as
// not run, never as a failure.
const pausedLane = (ls: RunState["lanes"][keyof RunState["lanes"]]) => ls.status === "error" && ls.message === "paused";

function ProgressCard({ s }: { s: RunState }) {
  const found = useFound();
  // While web research is paused, the searches that never ran (or were stopped by the pause) are not listed at all:
  // the web section says it once.
  const paused = s.webNoticeRaw === WEB_RESEARCH_PAUSED_TEXT;
  const anyLane = LANES.some((l) => s.lanes[l.id].status !== "idle" && !pausedLane(s.lanes[l.id])) && !(paused && !LANES.some((l) => s.lanes[l.id].status === "done"));
  return (
    <Card>
      <H>Agent at work {s.doneMs ? <span className="normal-case tracking-normal text-[var(--ice)]">· done in {(s.doneMs / 1000).toFixed(1)}s</span> : null}</H>
      <Lead>Each step and the source it uses. City records come first; the web searches and the action pack then run side by side, and Claude checks what the searches found.</Lead>
      <ol className="space-y-1.5 text-[14px]">
        {s.steps.map((st, i) => {
          const last = i === s.steps.length - 1 && s.running;
          return (
            <li key={i} className="nh-in flex items-center gap-2">
              {last ? <Spinner /> : <Check />}
              <span className={last ? "text-[var(--ink)]" : "text-[var(--mute)]"}>{stepText(st.label)}</span>
              {st.tool && <span className="ml-auto shrink-0 pl-2 text-right text-[11px] text-[#5f7896]">{TOOL_NAME[st.tool] ?? st.tool}</span>}
            </li>
          );
        })}
      </ol>
      {s.cutShort && (
        <div className="mt-2 text-[13px] text-[var(--mute)]">The run was cut short before it finished, so what is shown is partial.</div>
      )}
      {anyLane && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {LANES.map((l) => {
            const ls0 = s.lanes[l.id];
            const ls = pausedLane(ls0) ? { ...ls0, status: "idle" as const } : ls0;
            return (
              <div
                key={l.id}
                className={`rounded-lg border px-2.5 py-2 text-[13px] transition-colors ${l.id === "dossier" ? "col-span-2" : ""} ${
                  ls.status === "done" ? "border-[#2b4a6b] bg-[#13263f]" : ls.status === "error" ? "border-[#5a2a2a]" : "border-[var(--line)]"
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {ls.status === "done" ? <Check /> : ls.status === "idle" || ls.status === "unfinished" ? <span className="h-3.5 w-3.5 rounded-full border border-[var(--line)]" /> : ls.status === "error" ? <span className="text-[var(--red)]">!</span> : <Spinner />}
                  {l.id === "warm" && s.warm && s.warm.source !== "tavily" ? "Nearest drop-in center" : l.label}
                  {l.id === "dossier" && (ls.status === "start" || ls.status === "progress") && (
                    <span className="ml-auto text-[10.5px] font-normal uppercase tracking-wider text-[var(--ice)]">Tavily research</span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[11.5px] text-[var(--mute)]">
                  {l.id === "warm" && s.warm && s.warm.source !== "tavily"
                    ? `NYC data · ${s.warm.name}`
                    : ls.status === "done"
                    ? `${ls.sources != null ? `${ls.sources} sources · ` : ""}found ${found(ls.doneAt)}`
                    : ls.status === "error"
                      ? "unavailable"
                      : ls.status === "unfinished"
                        ? "didn't finish"
                        : ls.status === "idle"
                          ? s.running ? "waiting" : "not run"
                          : ls.message ?? "Tavily searching…"}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

const dossierRunning = (s: RunState) => s.lanes.dossier.status === "start" || s.lanes.dossier.status === "progress";

// What the web section says while it has no rows yet.
function WebWaiting({ s }: { s: RunState }) {
  // "Fact-checking" only once the server says the fact-check has started.
  const checking = s.steps.some((st) => /^Claude is fact-checking/.test(st.label));
  const text = s.webErrors?.length && dossierRunning(s)
    ? "Landlord research is still running."
    : s.webRowsSeen && dossierRunning(s)
    ? "Nothing yet from news and tenant searches. Landlord research is still running."
    : checking
      ? "Claude is fact-checking what Tavily found against each page…"
      : "Tavily is searching the web…";
  return (
    <div className="space-y-2 py-2">
      <div className="flex items-center gap-2 text-[12.5px] text-[var(--mute)]"><Spinner /> {text}</div>
      {!s.webRowsSeen && <div className="nh-shimmer h-3.5 w-10/12 rounded" />}
      {!s.webRowsSeen && <div className="nh-shimmer h-3.5 w-7/12 rounded" />}
    </div>
  );
}

// A web row from the warm lane that is not the drop-in center itself (legal help, a tenant group) is "local help".
function laneTag(r: ReportRow, warmUrl?: string) {
  if (r.lane === "warm" && (!warmUrl || r.url !== warmUrl)) return "local help";
  return LANE_NAME[r.lane ?? ""] ?? r.lane ?? "web";
}

// Web text can carry en or em dashes ("Dec 8–10"); see lib/client/plain-dash.ts.
const plainDashRow = (r: ReportRow): ReportRow => ({ ...r, label: plainDash(r.label) ?? r.label, value: plainDash(r.value) ?? r.value, detail: plainDash(r.detail), quote: plainDash(r.quote), sourceName: plainDash(r.sourceName) ?? r.sourceName });

function Row({ r: raw, warmUrl }: { r: ReportRow; warmUrl?: string }) {
  const r = plainDashRow(raw);
  const found = useFound();
  const long = (r.value?.length ?? 0) > 14;
  const chip =
    r.kind === "city" ? (
      <span className="chip">NYC data</span>
    ) : (
      <span className="chip chip-t">Tavily · {laneTag(r, warmUrl)}</span>
    );
  const meta = (
    <div className="mt-0.5 text-[11.5px] text-[#6f85a1]">
      {r.sourceName}
      {r.date && fmtDate(r.date) ? ` · ${fmtDate(r.date)}` : r.kind === "web" ? " · date not given" : ""}
      {r.foundAt ? ` · found ${found(r.foundAt)}` : ""} ↗
    </div>
  );
  if (long)
    return (
      <a href={r.url} target="_blank" rel="noopener noreferrer" className="nh-row group nh-in !block">
        <div className="flex items-center justify-between gap-2">
          <span className={`text-[11.5px] font-semibold text-[var(--mute)] ${r.kind === "city" ? "uppercase tracking-wide" : "text-[12.5px]"}`}>{r.kind === "city" ? r.label : sentenceCase(r.label)}</span>
          {chip}
        </div>
        <div className="mt-0.5 text-[14px] leading-snug text-[var(--ink)] group-hover:underline">{r.value}</div>
        {r.quote && <div className="mt-1 border-l-2 border-[#ffb3ab55] pl-2 text-[13px] italic leading-snug text-[#c9d6e5]">“{r.quote}”</div>}
        {r.kind === "city" && r.detail && <div className="mt-0.5 text-[12.5px] text-[var(--mute)]">{r.detail}</div>}
        {meta}
      </a>
    );
  return (
    <a href={r.url} target="_blank" rel="noopener noreferrer" className="nh-row group nh-in">
      <div className="min-w-0 flex-1">
        <div className="text-[14px] text-[var(--ink)] group-hover:underline">{r.kind === "city" ? r.label : sentenceCase(r.label)}</div>
        {r.quote && <div className="mt-1 border-l-2 border-[#ffb3ab55] pl-2 text-[13px] italic text-[#c9d6e5]">“{r.quote}”</div>}
        {r.detail && !r.quote && <div className="mt-0.5 text-[12.5px] text-[var(--mute)]">{r.detail}</div>}
        {meta}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {r.value && <span className="font-display text-[16px] leading-none">{r.value}</span>}
        {chip}
      </div>
    </a>
  );
}

function FreezeDial({ score }: { score: number }) {
  const r = 34, c = 2 * Math.PI * r, frac = Math.max(0, Math.min(100, score)) / 100;
  return (
    <div className="relative h-[84px] w-[84px] shrink-0">
      <svg viewBox="0 0 84 84" className="h-full w-full -rotate-90">
        <circle cx="42" cy="42" r={r} fill="none" stroke="#24364f" strokeWidth="8" />
        <circle
          cx="42" cy="42" r={r} fill="none" stroke="#ff4a3d" strokeWidth="8" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - frac)} style={{ transition: "stroke-dashoffset 1.2s ease" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-[24px] leading-none">{Math.round(score)}</span>
        <span className="text-[10px] text-[var(--mute)]">/100</span>
      </div>
    </div>
  );
}

// NYCHA's Customer Contact Center handles heat and hot water for public housing.
// Source (checked Dec 2026): https://www.nyc.gov/site/nycha/residents/customer-contact-center.page
// ("call the Customer Contact Center (CCC) at 718-707-7771 ... Report heat and hot water interruptions"; 24/7; MyNYCHA app).
// DHS page describing drop-in centers (checked Dec 2026): "Drop-In Centers (DICs) ... low-barrier programs specifically targeted
// toward unsheltered individuals" and "All drop-in centers are open 24-hours per day when Code Blue procedures are in effect".
const DHS_DROP_IN_URL = "https://www.nyc.gov/site/dhs/outreach/street-outreach.page";

function scoreShown(b: NonNullable<RunState["building"]>) {
  const down = b.unavailable ?? [];
  return !b.nycha && !["complaints", "violations", "litigations", "buildings"].some((k) => down.includes(k as (typeof down)[number]));
}

function NychaUnknownNotice() {
  return (
    <div className="nh-in mb-3 rounded-lg border border-[#ffb02066] bg-[#ffb0201a] p-3 text-[13px] leading-snug">
      <div className="font-semibold text-[#ffd27a]">Building type not checked</div>
      <p className="mt-1">
        We couldn&apos;t check whether this is NYCHA public housing. If it is, NYCHA heat complaints are not in the data below; report to NYCHA at{" "}
        <a href="tel:+17187077771" className="font-semibold text-[var(--ice)] hover:underline">718-707-7771</a> (24/7) or in the MyNYCHA app.
      </p>
      <a href={NYCHA_CCC_URL} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center text-[var(--ice)] hover:underline lg:min-h-0">
        NYCHA Customer Contact Center ↗
      </a>
    </div>
  );
}

function NychaNotice() {
  return (
    <div className="nh-in mb-3 rounded-lg border border-[#ffb02066] bg-[#ffb0201a] p-3 text-[13px] leading-snug">
      <div className="font-semibold text-[#ffd27a]">NYCHA public housing</div>
      <p className="mt-1">
        This is a NYCHA building. NYCHA heat complaints are not in the HPD data below, so this record can look clean when it is not.
      </p>
      <p className="mt-1">
        To report no heat, call NYCHA&apos;s Customer Contact Center at{" "}
        <a href="tel:+17187077771" className="font-semibold text-[var(--ice)] hover:underline">718-707-7771</a> (24/7) or use the MyNYCHA app.
      </p>
      <a href={NYCHA_CCC_URL} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center text-[var(--ice)] hover:underline lg:min-h-0">
        NYCHA Customer Contact Center ↗
      </a>
    </div>
  );
}

/** The owner row in the same readable form as the owner card (registration names are stored in capitals). */
function ownerRow(r: ReportRow): ReportRow {
  if (r.kind !== "city" || r.id !== "owner") return r;
  const detail = r.detail?.replace(/^((?:Head officer|Officer|Owner|Agent)[^:]*: )([^·]+?)(\s*(?:·|$))/, (_m, a: string, n: string, z: string) => `${a}${displayName(n)}${z}`);
  return { ...r, value: /^(Unavailable|None found|Couldn't confirm)$/.test(r.value) ? r.value : displayName(r.value), detail };
}

function FreezeScoreButton({ score, open, onToggle }: { score: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls="freeze-detail"
      aria-label={`Freeze Score ${Math.round(score)} out of 100, ${open ? "Hide inputs" : "How scored"}`}
      className="shrink-0 rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ice)]"
    >
      <FreezeDial score={score} />
      <span className="mt-0.5 block text-center text-[11px] text-[var(--ice)] underline-offset-2 hover:underline">{open ? "Hide inputs" : "How scored"}</span>
    </button>
  );
}

function ReportCard({ s }: { s: RunState }) {
  const b = s.building!;
  const [freezeOpen, setFreezeOpen] = useState(false);
  const dates = dataDatesLine(b.dataUpdatedAt);
  const shown = scoreShown(b);
  const complaintsDown = b.unavailable?.includes("complaints");
  const units = b.units ? `${b.units.toLocaleString()} apartments${b.lotBuildings && b.lotBuildings > 1 ? ` across ${b.lotBuildings} buildings on this lot` : ""}` : "";
  const complaintLine = complaintsDown
    ? "Complaint data unavailable right now"
    : `${complaintSentence(b.heatComplaints30d, b.heatComplaints30dNonDup, "in the last 30 days")} · ${b.repeatSeasons} of 5 prior winters`;
  return (
    <Card>
      {b.nycha && <NychaNotice />}
      {!b.nycha && b.unavailable?.includes("buildings") && <NychaUnknownNotice />}
      <div className="flex items-start gap-4">
        {shown ? (
          <FreezeScoreButton score={b.freezeScore} open={freezeOpen} onToggle={() => setFreezeOpen((o) => !o)} />
        ) : (
          <div className="flex h-[84px] w-[84px] shrink-0 flex-col items-center justify-center rounded-full border-[8px] border-[#24364f] text-center">
            <span className="font-display text-[20px] leading-none">–</span>
            <span className="text-[10px] text-[var(--mute)]">not scored</span>
          </div>
        )}
        <div className="min-w-0">
          <H>Building report card</H>
          <Lead>This building&apos;s heat record from NYC Open Data, in one place.</Lead>
          <div className="font-display text-[17px] leading-tight">{displayAddress(b.geo.label)}</div>
          {units && <div className="mt-0.5 text-[13px] text-[var(--ink)]">{units}</div>}
          <div className="mt-1 text-[13px] text-[var(--mute)]">{complaintLine}</div>
        </div>
      </div>
      <p className="mt-2 text-[12px] leading-snug text-[var(--mute)]">
        {shown
          ? "Freeze Score: 0 to 100, higher is worse. Based on heat and hot water complaints, open violations, repeat winters and court cases in city data. Not an official city rating."
          : b.nycha
            ? "No Freeze Score: NYCHA heat complaints are not in HPD data, so a score would look falsely low."
            : b.unavailable?.includes("buildings")
              ? "No Freeze Score: we couldn't check whether this is NYCHA public housing."
              : "No Freeze Score: some city data didn't load, and missing data is not zero."}
      </p>
      {shown && freezeOpen && (
        <div id="freeze-detail" className="nh-in mt-2 rounded-lg bg-[var(--bg)] p-3">
          <div className="mb-1 text-[12.5px] text-[var(--mute)]">
            Freeze Score {Math.round(b.freezeScore)}/100, from these five inputs. Each is capped, divided by its cap and multiplied by its weight. Not an official city rating.
          </div>
          <FreezeTable inputs={b.freezeInputs} />
          <AboutLink label="Full method in How this works" className="mt-1" onOpen={() => openAbout("freeze")} />
        </div>
      )}
      <div className="mt-3">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--ice)]">From city records</div>
        <Lead>Counted by code from HPD datasets on NYC Open Data, for this building&apos;s tax lot.</Lead>
        {b.rows.map((r) => <Row key={r.id} r={ownerRow(displayCityRow(r, b))} />)}
        {dates && <p className="pt-1.5 text-[12px] text-[var(--mute)]">{dates}</p>}
      </div>
      <div className="mt-3">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#ffb3ab]">From the live web</div>
        <Lead>Found by Tavily web searches, then checked by Claude against each page.</Lead>
        <div className="mb-1 text-[12px] leading-snug text-[var(--mute)]">Web sources may count different things or dates than the city records above.</div>
        {s.webNotice && <div className="py-2 text-[13px] text-[var(--mute)]">{s.webNotice}</div>}
        {s.webRows.length ? (
          s.webRows.map((r) => <Row key={r.id} r={r} warmUrl={s.warm?.url} />)
        ) : s.webNotice ? null : s.running ? (
          <WebWaiting s={s} />
        ) : s.cutShort || s.webErrors?.length ? null : (
          <div className="py-2 text-[13px] text-[var(--mute)]">No web findings could be verified.</div>
        )}
        {s.webErrors?.map((m, i) => (
          <div key={i} role="status" className="py-1.5 text-[13px] text-[var(--mute)]">{m}</div>
        ))}
        {s.webRows.length > 0 && s.running && dossierRunning(s) && (
          <div className="flex items-center gap-2 py-2 text-[12.5px] text-[var(--mute)]"><Spinner /> Landlord research is still running.</div>
        )}
      </div>
    </Card>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function OwnerCard({ s }: { s: RunState }) {
  const b = s.building!;
  const o = b.owner;
  if (!o && !b.portfolio?.length) return null;
  const pc = portfolioCounts(b.portfolio ?? []);
  const regPeople = o ? registrationPeople(o) : [];
  const regUrl = o?.registrationUrl ?? o?.url;
  const web = o && s.ownerProfile ? matchedWebPeople(o, s.ownerProfile) : [];
  const related = s.ownerProfile?.relatedCompanies?.filter((c) => c.source) ?? [];
  return (
    <Card>
      <H>Owner on record</H>
      <Lead>Who the owner registered with HPD, and names found with it on public web pages.</Lead>
      {o && (
        <>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--ice)]">HPD registration states</div>
          {regPeople.map((p) => (
            <a
              key={p.name + p.role}
              href={regUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 items-center justify-between gap-2 border-t border-[var(--line)] py-1.5 text-[13.5px] hover:underline lg:min-h-0"
            >
              <span className="min-w-0">{displayName(p.name)}</span>
              <span className="shrink-0 text-right text-[12.5px] text-[var(--mute)]">
                {p.role}
                {p.title && p.title.toLowerCase() !== p.role.toLowerCase() ? ` (${p.title})` : ""} ↗
              </span>
            </a>
          ))}
          {o.businessAddress && <div className="border-t border-[var(--line)] py-1.5 text-[12.5px] text-[var(--mute)]">Business address on registration: {displayAddress(o.businessAddress)}</div>}
          {web.length > 0 && (
            <div className="mt-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#ffb3ab]">Also named on public web pages</span>
                <span className="chip chip-t">Tavily · owner identity</span>
              </div>
              {web.map((p) => (
                <a
                  key={p.name + p.source}
                  href={p.source}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-11 items-center justify-between gap-2 border-t border-[var(--line)] py-1.5 text-[13px] hover:underline lg:min-h-0"
                >
                  <span className="min-w-0">{displayName(p.name)} <span className="text-[var(--mute)]">· {p.role}</span></span>
                  <span className="shrink-0 text-[12px] text-[var(--mute)]">{hostOf(p.source)} ↗</span>
                </a>
              ))}
            </div>
          )}
          {related.length > 0 && (
            <div className="mt-2">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--mute)]">Mentioned with this owner on public web pages</div>
              {related.map((c) => (
                <a
                  key={c.name + c.source}
                  href={c.source}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-11 items-center justify-between gap-2 border-t border-[var(--line)] py-1.5 text-[13px] hover:underline lg:min-h-0"
                >
                  <span className="min-w-0">{displayName(c.name)}</span>
                  <span className="shrink-0 text-[12px] text-[var(--mute)]">{hostOf(c.source)} ↗</span>
                </a>
              ))}
            </div>
          )}
          <p className="mb-2 mt-2 text-[11.5px] text-[var(--mute)]">From HPD registration and public web pages. Registration details are self-reported and may be out of date.</p>
        </>
      )}
      {!!b.portfolio?.length && (
        <>
          <div className="mb-1 text-[13px] text-[var(--mute)]">
            {b.portfolioCapped ? `At least ${b.portfolio.length}` : b.portfolio.length} other buildings · <b className="text-[#ffb020]">{pc.total.toLocaleString("en-US")}</b> heat or hot water complaints to HPD in 30 days across {b.portfolioCapped ? `the ${b.portfolio.length} checked` : "them"}, {pc.nonDup ? "not counting ones HPD flagged as duplicates" : "including duplicates"} <span className="text-[11px]">(gold on map)</span>
          </div>
          {b.portfolio.slice(0, 6).map((p) => (
            <div key={p.bbl} className="flex justify-between border-t border-[var(--line)] py-1.5 text-[13.5px]">
              <span>{p.address}</span>
              <span className="text-[#ffb020]">{pc.of(p).toLocaleString("en-US")}</span>
            </div>
          ))}
        </>
      )}
    </Card>
  );
}

// The action pack whose copy was last counted (POST /api/track), by its 311 text and letter (the pack object itself is
// re-created when notices change), so one pack counts at most once however often its parts are copied.
let countedPack = "";

function CopyBtn({ text, selectTarget, pack }: { text: string; selectTarget: React.RefObject<HTMLElement | null>; pack?: { text311?: string; demandLetter?: string } }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replaying = useContext(ReplayContext);
  const show = (st: "ok" | "fail", ms: number) => {
    setState(st);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), ms);
  };
  return (
    <button
      type="button"
      onClick={async () => {
        // A count only, once per action pack however often its parts are copied; the recorded demo isn't counted.
        const key = pack ? `${pack.text311 ?? ""}\u0000${pack.demandLetter ?? ""}` : "";
        if (!replaying && key.length > 1 && key !== countedPack) {
          countedPack = key;
          track("pack.copy");
        }
        try {
          if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
          await navigator.clipboard.writeText(text);
          show("ok", 1500);
        } catch {
          const el = selectTarget.current;
          const sel = window.getSelection();
          if (el && sel) {
            const range = document.createRange();
            range.selectNodeContents(el);
            sel.removeAllRanges();
            sel.addRange(range);
          }
          show("fail", 4000);
        }
      }}
      aria-live="polite"
      className="min-h-11 rounded-md bg-[var(--ink)] px-3 py-1.5 text-[13px] font-semibold text-[var(--bg)] hover:opacity-90 lg:min-h-0"
    >
      {state === "ok" ? "Copied ✓" : state === "fail" ? "Press and hold to copy" : "Copy"}
    </button>
  );
}

// Escalation steps sometimes arrive as "1" and sometimes as a sentence; drop a leading number either way.
function stepTitle(step: string) {
  return step.replace(/^\s*\d+[.)]?\s*/, "").trim();
}

function linkLabel(url: string) {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "Open link";
  }
  if (host === "portal.311.nyc.gov") return "NYC 311 portal";
  if (host === "nyc.gov" && /\/site\/nycha\//.test(url)) return "NYCHA Customer Contact Center";
  if (host === "nyc.gov" && /\/site\/hpd\/services-and-information\/housing-court/.test(url)) return "HPD: Housing Court and HP actions";
  if (host === "nyc.gov" && /\/site\/hpd/.test(url)) return "NYC HPD";
  if (host === "nycourts.gov") return "NY Courts";
  if (host === "metcouncilonhousing.org") return "Met Council on Housing";
  if (host === "council.nyc.gov") return "Find your Council member";
  return host;
}

function ActionCard({ s, unit }: { s: RunState; unit: string }) {
  const p = useMemo(() => (s.pack ? cleanPack(s.pack, unit) : undefined), [s.pack, unit]);
  const contentRef = useRef<HTMLDivElement>(null);
  const nycha = !!s.building?.nycha;
  const tabs = [
    { id: "311", label: nycha ? "NYCHA report" : "311 text" },
    { id: "letter", label: "Demand letter" },
    { id: "esc", label: "Escalation" },
    { id: "warm", label: "Drop-in center" },
  ] as const;
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("311");
  if (!p && !s.warm) return s.running && s.building ? <Shimmer lines={4} /> : null;
  const warm = s.warm ?? p?.warmPlace;
  const escText = p?.escalation.map((e, i) => `${i + 1}. ${stepTitle(e.step) ? `${stepTitle(e.step)}. ` : ""}${e.who}: ${e.how}${e.url ? ` (${e.url})` : ""}`).join("\n") ?? "";
  const miles = typeof warm?.distanceM === "number" ? `${(warm.distanceM / 1609.344).toFixed(1)} mi away` : "";
  const directions = warm?.source === "dataset" ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(warm.address)}` : "";
  const warmText = warm
    ? [warm.name, warm.address, warm.source === "dataset" && warm.hours ? `City data: ${warm.hours}` : "", miles, directions ? `Directions: ${directions}` : ""].filter(Boolean).join("\n")
    : "";
  const text = tab === "311" ? p?.text311 ?? "" : tab === "letter" ? p?.demandLetter ?? "" : tab === "esc" ? escText : warmText;
  return (
    <Card>
      <div className="mb-2 flex items-center justify-between">
        <H>What to do now</H>
        {p?.language && p.language !== "English" && <span className="chip">{p.language}</span>}
      </div>
      <Lead>A 311 text, a letter to the owner and next steps, written from the heat check and the city records.</Lead>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`min-h-11 rounded-lg border px-3 py-1.5 text-[13px] transition-colors lg:min-h-0 ${
              tab === t.id ? "border-[var(--ink)] bg-[var(--ink)] font-semibold text-[var(--bg)]" : "border-[var(--line)] text-[var(--ink)] hover:border-[#3a5272]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {p?.notice && <p className="mb-2 text-[12.5px] text-[#ffd27a]">{p.notice}</p>}
      {p && !p.template && (tab === "311" || tab === "letter") && (
        <p className="mb-1.5 text-[12px] text-[var(--mute)]">AI-drafted from the records above. Read before sending.</p>
      )}
      <div ref={contentRef} className="rounded-lg bg-[var(--bg)] p-3 text-[13.5px] leading-relaxed">
        {tab === "esc" && p ? (
          <ol className="space-y-3">
            {p.escalation.map((e, i) => (
              <li key={i} className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-2.5">
                <span aria-hidden="true" className="mt-px flex h-6 w-6 items-center justify-center rounded-full bg-[var(--red)] text-[12px] font-bold text-white">
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <div className="font-semibold leading-snug">{stepTitle(e.step) || e.who}</div>
                  <div className="mt-0.5 text-[13px] text-[var(--mute)]">
                    {stepTitle(e.step) ? <><span className="text-[var(--ink)]">{e.who}</span>: </> : null}
                    {e.how}
                  </div>
                  {e.url && (
                    <a className="inline-flex min-h-11 items-center text-[13px] text-[var(--ice)] hover:underline lg:mt-0.5 lg:min-h-0" href={e.url} target="_blank" rel="noopener noreferrer">
                      {linkLabel(e.url)} ↗
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ol>
        ) : tab === "warm" ? (
          warm ? (
            <div>
              {warm.source === "dataset" && <div className="text-[12px] font-semibold uppercase tracking-wider text-[var(--mute)]">Nearest city drop-in center</div>}
              <div className="font-semibold">{warm.name}</div>
              <div className="text-[var(--mute)]">{warm.address}</div>
              {warm.source === "dataset" && warm.hours && <div className="text-[var(--mute)]">City data: {warm.hours}</div>}
              {miles && <div className="text-[var(--ice)]">{miles}</div>}
              {warm.source === "dataset" && (
                <p className="mt-1.5 text-[12.5px] text-[var(--mute)]">
                  Run by NYC Homeless Services (DHS) for people experiencing homelessness. The city says all drop-in centers are open 24 hours when Code Blue cold-weather procedures are in effect.{" "}
                  <a className="text-[var(--ice)] hover:underline" href={DHS_DROP_IN_URL} target="_blank" rel="noopener noreferrer">DHS ↗</a>
                </p>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-x-3">
                {directions && (
                  <a className="inline-flex min-h-11 items-center font-semibold text-[var(--ice)] hover:underline lg:min-h-0" href={directions} target="_blank" rel="noopener noreferrer">
                    Directions ↗
                  </a>
                )}
                <a className="inline-flex min-h-11 items-center text-[var(--ice)] hover:underline lg:min-h-0" href={warm.url} target="_blank" rel="noopener noreferrer">
                  Source ↗
                </a>
                <span className={`chip ${warm.source === "tavily" ? "chip-t" : ""}`}>{warm.source === "tavily" ? "Tavily · nyc.gov" : "NYC data"}</span>
              </div>
            </div>
          ) : (
            <span className="text-[var(--mute)]">Still looking…</span>
          )
        ) : text ? (
          <pre className="whitespace-pre-wrap font-sans">{text}</pre>
        ) : (
          <span className="text-[var(--mute)]">Writing…</span>
        )}
      </div>
      {text && (
        <div className="mt-2 flex items-center justify-end gap-2">
          {tab === "letter" && <span className="mr-auto text-[12.5px] text-[var(--mute)]">Add your name and contact details before sending.</span>}
          {tab === "311" && nycha && (
            <a href={NYCHA_CCC_URL} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-md border border-[var(--line)] px-3 py-1.5 text-[13px] hover:border-[#3a5272] lg:min-h-0">
              NYCHA contact ↗
            </a>
          )}
          {tab === "311" && !nycha && (
            <a href="https://portal.311.nyc.gov/article/?kanumber=KA-01036" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-md border border-[var(--line)] px-3 py-1.5 text-[13px] hover:border-[#3a5272] lg:min-h-0">
              Open 311 ↗
            </a>
          )}
          <CopyBtn text={text} selectTarget={contentRef} pack={s.pack} />
        </div>
      )}
    </Card>
  );
}

export default function Panel({ s, unit = "", demo = false, recordedAt }: { s: RunState; unit?: string; demo?: boolean; recordedAt?: number }) {
  return (
    <ReplayContext.Provider value={demo}>
    <div className="space-y-3">
      {demo && <ReplayBanner recordedAt={recordedAt} />}
      {s.error && !s.verdict && !s.running && (
        <div role="alert" className="nh-card nh-in border border-[#5a2a2a] text-[14px]">{s.error}</div>
      )}
      {s.verdict ? <VerdictCard s={s} demo={demo} /> : s.running ? <Shimmer lines={3} /> : null}
      {(s.steps.length > 0 || s.running) && <ProgressCard s={s} />}
      {s.building ? <ReportCard s={s} /> : s.running ? <Shimmer lines={5} /> : null}
      {s.building && <OwnerCard s={s} />}
      <ActionCard s={s} unit={unit} />
      {(s.verdict || s.building) && (
        <p className="px-1 text-[12px] text-[var(--mute)]">
          Information, not legal advice. Not affiliated with the City of New York. Heat rules:{" "}
          <a className="text-[var(--ice)] hover:underline" href="https://www.nyc.gov/site/hpd/services-and-information/heat-and-hot-water-information.page" target="_blank" rel="noopener noreferrer">
            NYC HPD ↗
          </a>
        </p>
      )}
      <div className="px-1 pb-2">
        <AboutLink />
      </div>
    </div>
    </ReplayContext.Provider>
  );
}
