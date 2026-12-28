"use client";

import { createContext, useContext, useMemo, useRef, useState } from "react";
import type { ReportRow } from "@/lib/types";
import { LANES, type RunState } from "@/lib/client/state";
import { cleanPack } from "@/lib/client/pack";
import { matchedWebPeople, registrationPeople } from "@/lib/client/owner";
import { NYCHA_CCC_URL, standardEscalation } from "@/lib/pack-template";
import AboutLink, { FreezeTable, openAbout } from "./About";
import { complaintSentence, displayCityRow, leadWithNonDup, portfolioCounts, portfolioDetail } from "@/lib/complaint-count";
import { WEB_RESEARCH_PAUSED_TEXT } from "@/lib/notices";
import { dataDatesLine } from "@/lib/client/data-dates";
import { displayName, sentenceCase } from "@/lib/client/name-style";
import { plainDash } from "@/lib/client/plain-dash";
import { displayAddress } from "@/lib/address";
import { track } from "@/lib/client/track";
import type { MessageKey } from "@/lib/i18n/en";
import type { Translator } from "@/lib/i18n/core";
import { rich, useSite } from "./I18n";

// Plain source names for the grey tags in the progress list (the server sends short tool ids; an older recording too).
const TOOL_NAME: Record<string, MessageKey> = {
  geosearch: "tool.geosearch",
  weather: "tool.weather",
  tavily: "tool.tavily",
  cache: "tool.cache",
};
const TOOL_BRAND: Record<string, string> = { "nyc-open-data": "NYC Open Data", claude: "Claude" };
// Step labels in plain words ("Searching the live web (5 lanes)" in older recordings).
const stepText = (l: string) => l.replace(/\s*\(\d+ lanes?\)/i, "").replace(/\blanes\b/gi, "searches").replace(/\blane\b/gi, "search");

// One short sentence under each report section heading: what it is and where it comes from.
function Lead({ children }: { children: React.ReactNode }) {
  return <p className="-mt-1 mb-2 text-[12.5px] leading-snug text-[var(--mute)]">{children}</p>;
}

// Source dates as the source gave them: a date-only value is a calendar date (no time-zone shift), a month-only value
// stays a month, and a full timestamp is shown in New York time.
// Impossible dates ("2026-13-45", "2026-02-30", "2026-00") and anything that doesn't parse give "" (nothing shown).
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const daysIn = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate(); // mo is 1-12
export function fmtDate(d: string, { date, writtenDate }: Translator): string {
  const s = (d ?? "").trim();
  const ymd = (y: number, mo: number, day: number) =>
    mo >= 1 && mo <= 12 && day >= 1 && day <= daysIn(y, mo)
      ? date(Date.UTC(y, mo - 1, day), { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
      : "";
  // Date-only, midnight UTC, or a floating New York timestamp (city data, no offset): read the calendar date as written.
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?|T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)?$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{4})-(\d{2})$/);
  if (m) return +m[2] >= 1 && +m[2] <= 12 ? date(Date.UTC(+m[1], +m[2] - 1, 1), { month: "short", year: "numeric", timeZone: "UTC" }) : "";
  m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{4})$/); // "Nov 2026", "November 2026"
  if (m) return MONTHS.some((x) => x.toLowerCase().startsWith(m![1].toLowerCase()) && (m![1].length === 3 || x.toLowerCase() === m![1].toLowerCase())) ? writtenDate(s) : "";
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
  return date(t, { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
}

/** "Dec 14, 12:39 AM" in New York time. */
function fmtRecorded(ms: number, { date }: Translator) {
  return date(ms, { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// In a replay, "found 9 hr ago" would be measured against the viewer's clock: show the found time as a date and time.
const ReplayContext = createContext(false);
function useFound() {
  const replay = useContext(ReplayContext);
  const site = useSite();
  return (at?: string | number) => (replay && at != null ? fmtRecorded(typeof at === "number" ? at : Date.parse(at), site) : ago(at, site));
}

function ago(iso: string | number | undefined, { t }: Translator): string {
  if (!iso) return "";
  const at = typeof iso === "number" ? iso : Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const m = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (m < 1) return t("ago.now");
  if (m < 60) return t("ago.min", { n: m });
  const h = Math.round(m / 60);
  if (h < 48) return t("ago.hr", { n: h });
  return t("ago.day", { n: Math.round(h / 24) });
}

function ReplayBanner({ recordedAt }: { recordedAt?: number }) {
  const site = useSite();
  return (
    <div role="status" className="nh-in rounded-xl border border-[#3a5272] bg-[#10233b] px-4 py-3 text-[14px] font-semibold text-[#cfe3ff]">
      {recordedAt ? site.t("replay.dated", { date: fmtRecorded(recordedAt, site) }) : site.t("replay")}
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
function recordedLabel(s: RunState, { t, clock, date }: Translator) {
  const v = s.verdict!;
  const m = (s.weather?.observedAt ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  const day = m ? date(Date.UTC(+m[1], +m[2] - 1, +m[3]), { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
  return t("v.recorded", { date: [day, clock(v.nowNYC)].filter(Boolean).join(", ") });
}

function VerdictCard({ s, demo }: { s: RunState; demo?: boolean }) {
  const v = s.verdict!;
  const yes = v.required;
  const site = useSite();
  const { t, text } = site;
  const min = v.minIndoorF;
  const headline = yes
    ? min ? t(demo ? "v.yesThenMin" : "v.yesNowMin", { min }) : t(demo ? "v.yesThen" : "v.yesNow")
    : t(demo ? "v.noThen" : "v.noNow");
  // The AI's explanation is in the language chosen when the check ran. In any other, the rule's own sentence is shown.
  const explanation = s.explanation && (s.explanationLanguage ?? "English") === site.language ? s.explanation : "";
  return (
    <section className={`nh-in rounded-2xl p-5 ${yes ? "bg-[var(--red)] text-white shadow-[0_10px_40px_-10px_#ff4a3d99]" : "bg-[var(--card)]"}`}>
      <div className="mb-1 text-[12px] font-semibold uppercase tracking-widest opacity-80">{t("v.check")} · {demo ? recordedLabel(s, site) : site.clock(v.nowNYC)}</div>
      <h2 className="font-display text-[26px] leading-[1.05]">
        {headline}
      </h2>
      <p className="mt-2 text-[14px] opacity-90">
        {t("v.outside", { n: Math.round(v.outdoorF) })}{s.weather?.source ? ` (${s.weather.source})` : ""}.{explanation ? "" : ` ${text(v.reason)}`}
      </p>
      {v.indoorF != null && (
        <div className={`mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-[14px] font-semibold ${v.violation ? "bg-white text-[var(--red)]" : "bg-black/20"}`}>
          {t(v.violation ? "v.violation" : "v.within", { n: v.indoorF })}
        </div>
      )}
      {explanation ? (
        <p className="nh-in mt-3 border-t border-white/25 pt-3 text-[14px] leading-relaxed">{leadWithNonDup(explanation)}</p>
      ) : s.running && !s.explanation ? (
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
  const { t, text } = useSite();
  // While web research is paused, the searches that never ran (or were stopped by the pause) are not listed at all:
  // the web section says it once.
  const paused = s.webNoticeRaw === WEB_RESEARCH_PAUSED_TEXT;
  const anyLane = LANES.some((l) => s.lanes[l.id].status !== "idle" && !pausedLane(s.lanes[l.id])) && !(paused && !LANES.some((l) => s.lanes[l.id].status === "done"));
  return (
    <Card>
      <H>{t("p.title")} {s.doneMs ? <span className="normal-case tracking-normal text-[var(--ice)]">· {t("p.done", { n: (s.doneMs / 1000).toFixed(1) })}</span> : null}</H>
      <Lead>{t("p.lead")}</Lead>
      <ol className="space-y-1.5 text-[14px]">
        {s.steps.map((st, i) => {
          const last = i === s.steps.length - 1 && s.running;
          return (
            <li key={i} className="nh-in flex items-center gap-2">
              {last ? <Spinner /> : <Check />}
              <span className={last ? "text-[var(--ink)]" : "text-[var(--mute)]"}>{text(stepText(st.label))}</span>
              {st.tool && <span className="ml-auto shrink-0 pl-2 text-right text-[11px] text-[#5f7896]">{TOOL_NAME[st.tool] ? t(TOOL_NAME[st.tool]) : TOOL_BRAND[st.tool] ?? st.tool}</span>}
            </li>
          );
        })}
      </ol>
      {s.cutShort && (
        <div className="mt-2 text-[13px] text-[var(--mute)]">{t("p.cut")}</div>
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
                  {t(`lane.${l.id}`)}
                  {l.id === "dossier" && (ls.status === "start" || ls.status === "progress") && (
                    <span className="ml-auto text-[10.5px] font-normal uppercase tracking-wider text-[var(--ice)]">{t("p.research")}</span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[11.5px] text-[var(--mute)]">
                  {l.id === "warm" && s.warm && s.warm.source !== "tavily"
                    ? `${t("tag.city")} · ${s.warm.name}`
                    : ls.status === "done"
                    ? `${ls.sources != null ? `${t("p.sources", { n: ls.sources })} · ` : ""}${t("p.found", { when: found(ls.doneAt) })}`
                    : ls.status === "error"
                      ? t("p.unavailable")
                      : ls.status === "unfinished"
                        ? t("p.unfinished")
                        : ls.status === "idle"
                          ? s.running ? t("p.waiting") : t("p.notRun")
                          : ls.message ? text(ls.message) : t("p.searching")}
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
  const { t } = useSite();
  // "Fact-checking" only once the server says the fact-check has started.
  const checking = s.steps.some((st) => /^Claude is fact-checking/.test(st.label));
  const text = s.webErrors?.length && dossierRunning(s)
    ? t("r.web.dossier")
    : s.webRowsSeen && dossierRunning(s)
    ? t("r.web.nothingYet")
    : checking
      ? t("r.web.checking")
      : t("r.web.searching");
  return (
    <div className="space-y-2 py-2">
      <div className="flex items-center gap-2 text-[12.5px] text-[var(--mute)]"><Spinner /> {text}</div>
      {!s.webRowsSeen && <div className="nh-shimmer h-3.5 w-10/12 rounded" />}
      {!s.webRowsSeen && <div className="nh-shimmer h-3.5 w-7/12 rounded" />}
    </div>
  );
}

// A web row from the warm lane that is not the drop-in center itself (legal help, a tenant group) is "local help".
function laneTag(r: ReportRow, warmUrl?: string): MessageKey {
  if (r.lane === "warm" && (!warmUrl || r.url !== warmUrl)) return "tag.help";
  return r.lane ? `tag.${r.lane}` : "tag.web";
}

// Web text can carry en or em dashes ("Dec 8–10"); see lib/client/plain-dash.ts.
const plainDashRow = (r: ReportRow): ReportRow => ({ ...r, label: plainDash(r.label) ?? r.label, value: plainDash(r.value) ?? r.value, detail: plainDash(r.detail), quote: plainDash(r.quote), sourceName: plainDash(r.sourceName) ?? r.sourceName });

function Row({ r: raw, warmUrl }: { r: ReportRow; warmUrl?: string }) {
  const site = useSite();
  const { t, text } = site;
  const plain = plainDashRow(raw);
  // City rows are the site's own words; web rows stay in English, the language of their sources, and are marked so.
  const city = plain.kind === "city";
  const r = city ? { ...plain, label: text(plain.label), value: text(plain.value), detail: plain.detail && text(plain.detail), sourceName: text(plain.sourceName) } : plain;
  const words = city ? undefined : "en";
  const found = useFound();
  const long = (plain.value?.length ?? 0) > 14; // by the English, so the layout is the same in every language
  const chip =
    r.kind === "city" ? (
      <span className="chip">{t("tag.city")}</span>
    ) : (
      <span className="chip chip-t">Tavily · {t(laneTag(r, warmUrl))}</span>
    );
  const meta = (
    <div className="mt-0.5 text-[11.5px] text-[#6f85a1]">
      {r.sourceName}
      {r.date && fmtDate(r.date, site) ? ` · ${fmtDate(r.date, site)}` : r.kind === "web" ? ` · ${t("r.noDate")}` : ""}
      {r.foundAt ? ` · ${t("p.found", { when: found(r.foundAt) })}` : ""} ↗
    </div>
  );
  if (long)
    return (
      <a href={r.url} target="_blank" rel="noopener noreferrer" className="nh-row group nh-in !block">
        <div className="flex items-center justify-between gap-2">
          <span lang={words} className={`text-[11.5px] font-semibold text-[var(--mute)] ${r.kind === "city" ? "uppercase tracking-wide" : "text-[12.5px]"}`}>{r.kind === "city" ? r.label : sentenceCase(r.label)}</span>
          {chip}
        </div>
        <div lang={words} className="mt-0.5 text-[14px] leading-snug text-[var(--ink)] group-hover:underline">{r.value}</div>
        {r.quote && <div lang={words} className="mt-1 border-l-2 border-[#ffb3ab55] pl-2 text-[13px] italic leading-snug text-[#c9d6e5]">“{r.quote}”</div>}
        {r.kind === "city" && r.detail && <div className="mt-0.5 text-[12.5px] text-[var(--mute)]">{r.detail}</div>}
        {meta}
      </a>
    );
  return (
    <a href={r.url} target="_blank" rel="noopener noreferrer" className="nh-row group nh-in">
      <div className="min-w-0 flex-1">
        <div lang={words} className="text-[14px] text-[var(--ink)] group-hover:underline">{r.kind === "city" ? r.label : sentenceCase(r.label)}</div>
        {r.quote && <div lang={words} className="mt-1 border-l-2 border-[#ffb3ab55] pl-2 text-[13px] italic text-[#c9d6e5]">“{r.quote}”</div>}
        {r.detail && !r.quote && <div lang={words} className="mt-0.5 text-[12.5px] text-[var(--mute)]">{r.detail}</div>}
        {meta}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {r.value && <span lang={words} className="font-display text-[16px] leading-none">{r.value}</span>}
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
  const { t } = useSite();
  return (
    <div className="nh-in mb-3 rounded-lg border border-[#ffb02066] bg-[#ffb0201a] p-3 text-[13px] leading-snug">
      <div className="font-semibold text-[#ffd27a]">{t("nycha.unknown.title")}</div>
      <p className="mt-1">
        {rich(t("nycha.unknown.text"), { a: phone })}
      </p>
      <a href={NYCHA_CCC_URL} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center text-[var(--ice)] hover:underline lg:min-h-0">
        {t("nycha.link")} ↗
      </a>
    </div>
  );
}

// NYCHA's phone number inside a message.
const phone = (n: React.ReactNode) => <a href="tel:+17187077771" className="font-semibold text-[var(--ice)] hover:underline">{n}</a>;

function NychaNotice() {
  const { t } = useSite();
  return (
    <div className="nh-in mb-3 rounded-lg border border-[#ffb02066] bg-[#ffb0201a] p-3 text-[13px] leading-snug">
      <div className="font-semibold text-[#ffd27a]">{t("nycha.title")}</div>
      <p className="mt-1">
        {t("nycha.text")}
      </p>
      <p className="mt-1">
        {rich(t("nycha.call"), { a: phone })}
      </p>
      <a href={NYCHA_CCC_URL} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center text-[var(--ice)] hover:underline lg:min-h-0">
        {t("nycha.link")} ↗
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
  const { t } = useSite();
  const action = t(open ? "r.score.hide" : "r.score.show");
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls="freeze-detail"
      aria-label={t("r.score.label", { n: Math.round(score), action })}
      className="shrink-0 rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ice)]"
    >
      <FreezeDial score={score} />
      <span className="mt-0.5 block text-center text-[11px] text-[var(--ice)] underline-offset-2 hover:underline">{action}</span>
    </button>
  );
}

function ReportCard({ s }: { s: RunState }) {
  const b = s.building!;
  const [freezeOpen, setFreezeOpen] = useState(false);
  const site = useSite();
  const { t, text, num, english } = site;
  const dates = dataDatesLine(site, b.dataUpdatedAt);
  const shown = scoreShown(b);
  const complaintsDown = b.unavailable?.includes("complaints");
  const units = b.units ? (b.lotBuildings && b.lotBuildings > 1 ? t("r.unitsLot", { n: num(b.units), m: b.lotBuildings }) : t("r.units", { n: num(b.units) })) : "";
  const complaintLine = complaintsDown
    ? t("r.complaintsDown")
    : `${text(complaintSentence(b.heatComplaints30d, b.heatComplaints30dNonDup, "in the last 30 days"))} · ${t("r.winters", { n: b.repeatSeasons })}`;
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
            <span className="text-[10px] text-[var(--mute)]">{t("r.notScored")}</span>
          </div>
        )}
        <div className="min-w-0">
          <H>{t("r.title")}</H>
          <Lead>{t("r.lead")}</Lead>
          <div className="font-display text-[17px] leading-tight">{displayAddress(b.geo.label)}</div>
          {units && <div className="mt-0.5 text-[13px] text-[var(--ink)]">{units}</div>}
          <div className="mt-1 text-[13px] text-[var(--mute)]">{complaintLine}</div>
        </div>
      </div>
      <p className="mt-2 text-[12px] leading-snug text-[var(--mute)]">
        {shown
          ? t("r.score.about")
          : b.nycha
            ? t("r.score.nycha")
            : b.unavailable?.includes("buildings")
              ? t("r.score.unknown")
              : t("r.score.missing")}
      </p>
      {shown && freezeOpen && (
        <div id="freeze-detail" className="nh-in mt-2 rounded-lg bg-[var(--bg)] p-3">
          <div className="mb-1 text-[12.5px] text-[var(--mute)]">
            {t("r.score.inputs", { n: Math.round(b.freezeScore) })}
          </div>
          <FreezeTable inputs={b.freezeInputs} />
          <AboutLink label={t("r.score.method")} className="mt-1" onOpen={() => openAbout("freeze")} />
        </div>
      )}
      <div className="mt-3">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--ice)]">{t("r.city")}</div>
        <Lead>{t("r.city.lead")}</Lead>
        {b.rows.map((r) => <Row key={r.id} r={ownerRow(displayCityRow(r, b))} />)}
        {dates && <p className="pt-1.5 text-[12px] text-[var(--mute)]">{dates}</p>}
      </div>
      <div className="mt-3">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#ffb3ab]">{t("r.web")}</div>
        <Lead>{t("r.web.lead")}</Lead>
        <div className="mb-1 text-[12px] leading-snug text-[var(--mute)]">{t("r.web.note")}{english ? "" : ` ${t("r.web.english")}`}</div>
        {s.webNotice && <div className="py-2 text-[13px] text-[var(--mute)]">{text(s.webNotice)}</div>}
        {s.webRows.length ? (
          s.webRows.map((r) => <Row key={r.id} r={r} warmUrl={s.warm?.url} />)
        ) : s.webNotice ? null : s.running ? (
          <WebWaiting s={s} />
        ) : s.cutShort || s.webErrors?.length ? null : (
          <div className="py-2 text-[13px] text-[var(--mute)]">{t("r.web.none")}</div>
        )}
        {s.webErrors?.map((m, i) => (
          <div key={i} role="status" className="py-1.5 text-[13px] text-[var(--mute)]">{text(m)}</div>
        ))}
        {s.webRows.length > 0 && s.running && dossierRunning(s) && (
          <div className="flex items-center gap-2 py-2 text-[12.5px] text-[var(--mute)]"><Spinner /> {t("r.web.dossier")}</div>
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
  const { t, text, num } = useSite();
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
      <H>{t("o.title")}</H>
      <Lead>{t("o.lead")}</Lead>
      {o && (
        <>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--ice)]">{t("o.states")}</div>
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
                {text(p.role)}
                {p.title && p.title.toLowerCase() !== p.role.toLowerCase() ? ` (${p.title})` : ""} ↗
              </span>
            </a>
          ))}
          {o.businessAddress && <div className="border-t border-[var(--line)] py-1.5 text-[12.5px] text-[var(--mute)]">{t("o.address", { address: displayAddress(o.businessAddress) })}</div>}
          {web.length > 0 && (
            <div className="mt-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#ffb3ab]">{t("o.web")}</span>
                <span className="chip chip-t">Tavily · {t("tag.entity")}</span>
              </div>
              {web.map((p) => (
                <a
                  key={p.name + p.source}
                  href={p.source}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-11 items-center justify-between gap-2 border-t border-[var(--line)] py-1.5 text-[13px] hover:underline lg:min-h-0"
                >
                  <span className="min-w-0">{displayName(p.name)} <span className="text-[var(--mute)]">· {text(p.role)}</span></span>
                  <span className="shrink-0 text-[12px] text-[var(--mute)]">{hostOf(p.source)} ↗</span>
                </a>
              ))}
            </div>
          )}
          {related.length > 0 && (
            <div className="mt-2">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--mute)]">{t("o.related")}</div>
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
          <p className="mb-2 mt-2 text-[11.5px] text-[var(--mute)]">{t("o.note")}</p>
        </>
      )}
      {!!b.portfolio?.length && (
        <>
          <div className="mb-1 text-[13px] text-[var(--mute)]">
            {t(b.portfolioCapped ? "o.othersCapped" : "o.others", { n: b.portfolio.length })} · {text(portfolioDetail(b.portfolio, !!b.portfolioCapped))} <span className="text-[11px]">{t("o.gold")}</span>
          </div>
          {b.portfolio.slice(0, 6).map((p) => (
            <div key={p.bbl} className="flex justify-between border-t border-[var(--line)] py-1.5 text-[13.5px]">
              <span>{p.address}</span>
              <span className="text-[#ffb020]">{num(pc.of(p))}</span>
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
  const { t } = useSite();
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
      {state === "ok" ? t("a.copied") : state === "fail" ? t("a.copyFail") : t("a.copy")}
    </button>
  );
}

// Escalation steps sometimes arrive as "1" and sometimes as a sentence; drop a leading number either way.
function stepTitle(step: string) {
  return step.replace(/^\s*\d{1,2}(?:[.)]\s*|\s+|$)/, "").trim(); // "1. ", not the 311 of "311-…"
}

function linkLabel(url: string, { t }: Translator) {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return t("a.openLink");
  }
  if (host === "portal.311.nyc.gov") return t("a.link.311");
  if (host === "nyc.gov" && /\/site\/nycha\//.test(url)) return t("nycha.link");
  if (host === "nyc.gov" && /\/site\/hpd\/services-and-information\/housing-court/.test(url)) return t("a.link.court");
  if (host === "nyc.gov" && /\/site\/hpd/.test(url)) return "NYC HPD";
  if (host === "nycourts.gov") return t("a.link.courts");
  if (host === "metcouncilonhousing.org") return "Met Council on Housing";
  if (host === "council.nyc.gov") return t("a.link.council");
  return host;
}

function ActionCard({ s, unit }: { s: RunState; unit: string }) {
  const site = useSite();
  const { t, text: tr, english } = site;
  const p = useMemo(() => (s.pack ? cleanPack(s.pack, unit) : undefined), [s.pack, unit]);
  const contentRef = useRef<HTMLDivElement>(null);
  const nycha = !!s.building?.nycha;
  const tabs = [
    { id: "311", label: t(nycha ? "a.tab.nycha" : "a.tab.311") },
    { id: "letter", label: t("a.tab.letter") },
    { id: "esc", label: t("a.tab.esc") },
    { id: "warm", label: t("a.tab.warm") },
  ] as const;
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("311");
  if (!p && !s.warm) return s.running && s.building ? <Shimmer lines={4} /> : null;
  const warm = s.warm ?? p?.warmPlace;
  // The AI's next steps are in the language chosen when the check ran. In any other, the standard steps are shown.
  const steps = !p ? [] : p.template || (p.guideLanguage ?? p.language) !== site.language
    ? standardEscalation(s.building).map((e) => ({ ...e, step: tr(e.step), who: tr(e.who), how: tr(e.how) }))
    : p.escalation;
  const escText = steps.map((e, i) => `${i + 1}. ${stepTitle(e.step) ? `${stepTitle(e.step)}. ` : ""}${e.who}: ${e.how}${e.url ? ` (${e.url})` : ""}`).join("\n");
  const miles = typeof warm?.distanceM === "number" ? t("w.miles", { n: (warm.distanceM / 1609.344).toFixed(1) }) : "";
  const directions = warm?.source === "dataset" ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(warm.address)}` : "";
  const warmText = warm
    ? [warm.name, warm.address, warm.source === "dataset" && warm.hours ? t("w.hours", { hours: tr(warm.hours) }) : "", miles, directions ? `${t("w.directions")}: ${directions}` : ""].filter(Boolean).join("\n")
    : "";
  const text = tab === "311" ? p?.text311 ?? "" : tab === "letter" ? p?.demandLetter ?? "" : tab === "esc" ? escText : warmText;
  return (
    <Card>
      <div className="mb-2 flex items-center justify-between">
        <H>{t("a.title")}</H>
      </div>
      <Lead>{t("a.lead")}</Lead>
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
      {p?.notice && <p className="mb-2 text-[12.5px] text-[#ffd27a]">{tr(p.notice)}</p>}
      {p && !english && (tab === "311" || tab === "letter") && <p className="mb-1.5 text-[12.5px] text-[#cfe3ff]">{t("a.english")}</p>}
      {p && !p.template && (tab === "311" || tab === "letter") && (
        <p className="mb-1.5 text-[12px] text-[var(--mute)]">{t("a.ai")}</p>
      )}
      <div ref={contentRef} className="rounded-lg bg-[var(--bg)] p-3 text-[13.5px] leading-relaxed">
        {tab === "esc" && p ? (
          <ol className="space-y-3">
            {steps.map((e, i) => (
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
                      {linkLabel(e.url, site)} ↗
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ol>
        ) : tab === "warm" ? (
          warm ? (
            <div>
              {warm.source === "dataset" && <div className="text-[12px] font-semibold uppercase tracking-wider text-[var(--mute)]">{t("w.title")}</div>}
              <div className="font-semibold">{warm.name}</div>
              <div className="text-[var(--mute)]">{warm.address}</div>
              {warm.source === "dataset" && warm.hours && <div className="text-[var(--mute)]">{t("w.hours", { hours: tr(warm.hours) })}</div>}
              {miles && <div className="text-[var(--ice)]">{miles}</div>}
              {warm.source === "dataset" && (
                <p className="mt-1.5 text-[12.5px] text-[var(--mute)]">
                  {t("w.about")}{" "}
                  <a className="text-[var(--ice)] hover:underline" href={DHS_DROP_IN_URL} target="_blank" rel="noopener noreferrer">DHS ↗</a>
                </p>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-x-3">
                {directions && (
                  <a className="inline-flex min-h-11 items-center font-semibold text-[var(--ice)] hover:underline lg:min-h-0" href={directions} target="_blank" rel="noopener noreferrer">
                    {t("w.directions")} ↗
                  </a>
                )}
                <a className="inline-flex min-h-11 items-center text-[var(--ice)] hover:underline lg:min-h-0" href={warm.url} target="_blank" rel="noopener noreferrer">
                  {t("w.source")} ↗
                </a>
                <span className={`chip ${warm.source === "tavily" ? "chip-t" : ""}`}>{warm.source === "tavily" ? "Tavily · nyc.gov" : t("tag.city")}</span>
              </div>
            </div>
          ) : (
            <span className="text-[var(--mute)]">{t("a.looking")}</span>
          )
        ) : text ? (
          <pre lang="en" className="whitespace-pre-wrap font-sans">{text}</pre>
        ) : (
          <span className="text-[var(--mute)]">{t("a.writing")}</span>
        )}
      </div>
      {text && (
        <div className="mt-2 flex items-center justify-end gap-2">
          {tab === "letter" && <span className="mr-auto text-[12.5px] text-[var(--mute)]">{t("a.sign")}</span>}
          {tab === "311" && nycha && (
            <a href={NYCHA_CCC_URL} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-md border border-[var(--line)] px-3 py-1.5 text-[13px] hover:border-[#3a5272] lg:min-h-0">
              {t("a.nychaContact")} ↗
            </a>
          )}
          {tab === "311" && !nycha && (
            <a href="https://portal.311.nyc.gov/article/?kanumber=KA-01036" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-md border border-[var(--line)] px-3 py-1.5 text-[13px] hover:border-[#3a5272] lg:min-h-0">
              {t("a.open311")} ↗
            </a>
          )}
          <CopyBtn text={text} selectTarget={contentRef} pack={s.pack} />
        </div>
      )}
    </Card>
  );
}

export default function Panel({ s, unit = "", demo = false, recordedAt }: { s: RunState; unit?: string; demo?: boolean; recordedAt?: number }) {
  const { t, text } = useSite();
  return (
    <ReplayContext.Provider value={demo}>
    <div className="space-y-3">
      {demo && <ReplayBanner recordedAt={recordedAt} />}
      {s.error && !s.verdict && !s.running && (
        <div role="alert" className="nh-card nh-in border border-[#5a2a2a] text-[14px]">{text(s.error)}</div>
      )}
      {s.verdict ? <VerdictCard s={s} demo={demo} /> : s.running ? <Shimmer lines={3} /> : null}
      {(s.steps.length > 0 || s.running) && <ProgressCard s={s} />}
      {s.building ? <ReportCard s={s} /> : s.running ? <Shimmer lines={5} /> : null}
      {s.building && <OwnerCard s={s} />}
      <ActionCard s={s} unit={unit} />
      {(s.verdict || s.building) && (
        <p className="px-1 text-[12px] text-[var(--mute)]">
          {t("foot")}{" "}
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
