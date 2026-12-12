"use client";

import { useState } from "react";
import type { ReportRow } from "@/lib/types";
import { LANES, ago, type RunState } from "@/lib/client/state";

const LANE_NAME: Record<string, string> = { dossier: "dossier", news: "news", tenants: "tenants", warm: "warm place", entity: "entity" };

function fmtDate(d: string) {
  const t = Date.parse(d);
  return Number.isNaN(t) ? d : new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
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

function VerdictCard({ s }: { s: RunState }) {
  const v = s.verdict!;
  const yes = v.required;
  return (
    <section className={`nh-in rounded-2xl p-5 ${yes ? "bg-[var(--red)] text-white shadow-[0_10px_40px_-10px_#ff4a3d99]" : "bg-[var(--card)]"}`}>
      <div className="mb-1 text-[12px] font-semibold uppercase tracking-widest opacity-80">Heat check · {v.nowNYC}</div>
      <h2 className="font-display text-[26px] leading-[1.05]">
        {yes ? (
          <>YES, heat is owed right now{v.minIndoorF ? <>: at least {v.minIndoorF}°F</> : null}</>
        ) : (
          <>Not required right now</>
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
        <p className="nh-in mt-3 border-t border-white/25 pt-3 text-[14px] leading-relaxed">{s.explanation}</p>
      ) : s.running ? (
        <div className="mt-3 space-y-1.5 border-t border-white/25 pt-3">
          <div className="nh-shimmer-light h-3 w-11/12 rounded" />
          <div className="nh-shimmer-light h-3 w-8/12 rounded" />
        </div>
      ) : null}
    </section>
  );
}

function ProgressCard({ s }: { s: RunState }) {
  const anyLane = LANES.some((l) => s.lanes[l.id].status !== "idle");
  return (
    <Card>
      <H>Agent at work {s.doneMs ? <span className="normal-case tracking-normal text-[var(--ice)]">· done in {(s.doneMs / 1000).toFixed(1)}s</span> : null}</H>
      <ol className="space-y-1.5 text-[14px]">
        {s.steps.map((st, i) => {
          const last = i === s.steps.length - 1 && s.running;
          return (
            <li key={i} className="nh-in flex items-center gap-2">
              {last ? <Spinner /> : <Check />}
              <span className={last ? "text-[var(--ink)]" : "text-[var(--mute)]"}>{st.label}</span>
              {st.tool && <span className="ml-auto text-[11px] text-[#5f7896]">{st.tool}</span>}
            </li>
          );
        })}
      </ol>
      {anyLane && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {LANES.map((l) => {
            const ls = s.lanes[l.id];
            return (
              <div
                key={l.id}
                className={`rounded-lg border px-2.5 py-2 text-[13px] transition-colors ${l.id === "dossier" ? "col-span-2" : ""} ${
                  ls.status === "done" ? "border-[#2b4a6b] bg-[#13263f]" : ls.status === "error" ? "border-[#5a2a2a]" : "border-[var(--line)]"
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {ls.status === "done" ? <Check /> : ls.status === "idle" ? <span className="h-3.5 w-3.5 rounded-full border border-[var(--line)]" /> : ls.status === "error" ? <span className="text-[var(--red)]">!</span> : <Spinner />}
                  {l.id === "warm" && s.warm && s.warm.source !== "tavily" ? "Nearest drop-in center" : l.label}
                  {l.id === "dossier" && ls.status !== "done" && ls.status !== "idle" && (
                    <span className="ml-auto text-[10.5px] font-normal uppercase tracking-wider text-[var(--ice)]">Tavily research</span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[11.5px] text-[var(--mute)]">
                  {l.id === "warm" && s.warm && s.warm.source !== "tavily"
                    ? `NYC data · ${s.warm.name}`
                    : ls.status === "done"
                    ? `${ls.sources != null ? `${ls.sources} sources · ` : ""}found ${ago(ls.doneAt)}`
                    : ls.status === "error"
                      ? "unavailable"
                      : ls.message ?? (ls.status === "idle" ? "waiting" : "Tavily searching…")}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function Row({ r }: { r: ReportRow }) {
  const long = (r.value?.length ?? 0) > 14;
  const chip =
    r.kind === "city" ? (
      <span className="chip">NYC data</span>
    ) : (
      <span className="chip chip-t">Tavily · {LANE_NAME[r.lane ?? ""] ?? r.lane ?? "web"}</span>
    );
  const meta = (
    <div className="mt-0.5 text-[11.5px] text-[#6f85a1]">
      {r.sourceName}
      {r.date ? ` · ${fmtDate(r.date)}` : ""}
      {r.foundAt ? ` · found ${ago(r.foundAt)}` : ""} ↗
    </div>
  );
  if (long)
    return (
      <a href={r.url} target="_blank" rel="noopener noreferrer" className="nh-row group nh-in !block">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--mute)]">{r.label}</span>
          {chip}
        </div>
        <div className="mt-0.5 text-[14px] leading-snug text-[var(--ink)] group-hover:underline">{r.value}</div>
        {r.quote && <div className="mt-1 border-l-2 border-[#ffb3ab55] pl-2 text-[13px] italic leading-snug text-[#c9d6e5]">“{r.quote}”</div>}
        {meta}
      </a>
    );
  return (
    <a href={r.url} target="_blank" rel="noopener noreferrer" className="nh-row group nh-in">
      <div className="min-w-0 flex-1">
        <div className="text-[14px] text-[var(--ink)] group-hover:underline">{r.label}</div>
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

function ReportCard({ s }: { s: RunState }) {
  const b = s.building!;
  return (
    <Card>
      <div className="flex items-start gap-4">
        <FreezeDial score={b.freezeScore} />
        <div className="min-w-0">
          <H>Building report card</H>
          <div className="font-display text-[17px] leading-tight">{b.geo.label}</div>
          <div className="mt-1 text-[13px] text-[var(--mute)]">
            Freeze Score · {b.heatComplaints30d} heat complaints in 30 days · {b.repeatSeasons} repeat seasons
          </div>
        </div>
      </div>
      {s.image && (
        <a href={s.image.sourceUrl ?? s.image.url} target="_blank" rel="noopener noreferrer" className="nh-in mt-3 block overflow-hidden rounded-lg">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={s.image.url} alt="Building" className="h-36 w-full object-cover" onError={(e) => ((e.target as HTMLElement).style.display = "none")} />
        </a>
      )}
      <div className="mt-3">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--ice)]">From city records</div>
        {b.rows.map((r) => <Row key={r.id} r={r} />)}
      </div>
      <div className="mt-3">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#ffb3ab]">From the live web</div>
        {s.webRows.length ? (
          s.webRows.map((r) => <Row key={r.id} r={r} />)
        ) : s.running ? (
          <div className="space-y-2 py-2">
            <div className="flex items-center gap-2 text-[12.5px] text-[var(--mute)]"><Spinner /> Claude is fact-checking what Tavily found against each page…</div>
            <div className="nh-shimmer h-3.5 w-10/12 rounded" />
            <div className="nh-shimmer h-3.5 w-7/12 rounded" />
          </div>
        ) : (
          <div className="py-2 text-[13px] text-[var(--mute)]">No web findings could be verified.</div>
        )}
      </div>
    </Card>
  );
}

function OwnerCard({ s }: { s: RunState }) {
  const b = s.building!;
  if (!b.owner && !b.portfolio?.length) return null;
  const total = (b.portfolio ?? []).reduce((a, p) => a + p.heatComplaints30d, 0);
  return (
    <Card>
      <H>Owner &amp; portfolio</H>
      {b.owner && (
        <div className="mb-2">
          {b.owner.url ? (
            <a href={b.owner.url} target="_blank" rel="noopener noreferrer" className="font-display text-[16px] hover:underline">{b.owner.name} ↗</a>
          ) : (
            <div className="font-display text-[16px]">{b.owner.name}</div>
          )}
          {b.owner.businessAddress && <div className="text-[12.5px] text-[var(--mute)]">{b.owner.businessAddress}</div>}
        </div>
      )}
      {s.ownerProfile && (s.ownerProfile.people.length > 0 || s.ownerProfile.summary) && (
        <div className="mb-2 rounded-lg border border-[var(--line)] p-2.5">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold uppercase tracking-wider text-[var(--mute)]">Who&apos;s behind it</span>
            <span className="chip chip-t">Tavily · entity{s.ownerProfile.confirmed ? " · confirmed" : ""}</span>
          </div>
          {s.ownerProfile.summary && <div className="mb-1 text-[13px]">{s.ownerProfile.summary}</div>}
          {s.ownerProfile.people.map((p) => (
            <a key={p.name + p.role} href={p.source} target="_blank" rel="noopener noreferrer" className="flex justify-between gap-2 border-t border-[var(--line)] py-1 text-[13px] hover:underline">
              <span>{p.name}</span>
              <span className="text-[var(--mute)]">{p.role} ↗</span>
            </a>
          ))}
          {s.ownerProfile.relatedCompanies.length > 0 && (
            <div className="mt-1 text-[12px] text-[var(--mute)]">
              Related: {s.ownerProfile.relatedCompanies.map((c) => c.name).join(", ")}
            </div>
          )}
          {s.ownerProfile.matchedOn && <div className="mt-1 text-[11px] text-[var(--mute)]">Matched on {s.ownerProfile.matchedOn}</div>}
        </div>
      )}
      {!!b.portfolio?.length && (
        <>
          <div className="mb-1 text-[13px] text-[var(--mute)]">
            {b.portfolio.length} other buildings · <b className="text-[#ffb020]">{total}</b> heat complaints in 30 days <span className="text-[11px]">(gold on map)</span>
          </div>
          {b.portfolio.slice(0, 6).map((p) => (
            <div key={p.bbl} className="flex justify-between border-t border-[var(--line)] py-1.5 text-[13.5px]">
              <span>{p.address}</span>
              <span className="text-[#ffb020]">{p.heatComplaints30d}</span>
            </div>
          ))}
        </>
      )}
    </Card>
  );
}

function CopyBtn({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {});
        setOk(true);
        setTimeout(() => setOk(false), 1500);
      }}
      className="rounded-md bg-[var(--ink)] px-3 py-1.5 text-[13px] font-semibold text-[var(--bg)] hover:opacity-90"
    >
      {ok ? "Copied ✓" : "Copy"}
    </button>
  );
}

function ActionCard({ s }: { s: RunState }) {
  const p = s.pack;
  const tabs = [
    { id: "311", label: "311 text" },
    { id: "letter", label: "Demand letter" },
    { id: "esc", label: "Escalation" },
    { id: "warm", label: "Warm place tonight" },
  ] as const;
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("311");
  if (!p && !s.warm) return s.running && s.building ? <Shimmer lines={4} /> : null;
  const warm = s.warm ?? p?.warmPlace;
  const escText = p?.escalation.map((e) => `${e.step}. ${e.who}: ${e.how}${e.url ? ` (${e.url})` : ""}`).join("\n") ?? "";
  const warmText = warm ? `${warm.name}, ${warm.address}${warm.hours ? `, ${warm.hours}` : ""} (${warm.url})` : "";
  const text = tab === "311" ? p?.text311 ?? "" : tab === "letter" ? p?.demandLetter ?? "" : tab === "esc" ? escText : warmText;
  return (
    <Card>
      <div className="mb-2 flex items-center justify-between">
        <H>What to do now</H>
        {p?.language && p.language !== "English" && <span className="chip">{p.language}</span>}
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`rounded-lg border px-3 py-1.5 text-[13px] transition-colors ${
              tab === t.id ? "border-[var(--ink)] bg-[var(--ink)] font-semibold text-[var(--bg)]" : "border-[var(--line)] text-[var(--ink)] hover:border-[#3a5272]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="rounded-lg bg-[var(--bg)] p-3 text-[13.5px] leading-relaxed">
        {tab === "esc" && p ? (
          <ol className="space-y-2">
            {p.escalation.map((e, i) => (
              <li key={i} className="flex gap-2">
                <span className="font-display text-[var(--red)]">{e.step}</span>
                <span>
                  <b>{e.who}</b>: {e.how}{" "}
                  {e.url && <a className="text-[var(--ice)] hover:underline" href={e.url} target="_blank" rel="noopener noreferrer">link ↗</a>}
                </span>
              </li>
            ))}
          </ol>
        ) : tab === "warm" ? (
          warm ? (
            <div>
              <div className="font-semibold">{warm.name}</div>
              <div className="text-[var(--mute)]">{warm.address}</div>
              {warm.hours && <div className="text-[var(--mute)]">{warm.hours}</div>}
              {typeof (warm as { distanceM?: number }).distanceM === "number" && (
                <div className="text-[var(--ice)]">{(((warm as { distanceM?: number }).distanceM ?? 0) / 1000).toFixed(1)} km away</div>
              )}
              <a className="mt-1 inline-block text-[var(--ice)] hover:underline" href={warm.url} target="_blank" rel="noopener noreferrer">
                Source ↗
              </a>{" "}
              <span className={`chip ${warm.source === "tavily" ? "chip-t" : ""}`}>{warm.source === "tavily" ? "Tavily · warm place" : "NYC data"}</span>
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
          {tab === "311" && (
            <a href="https://portal.311.nyc.gov/article/?kanumber=KA-01069" target="_blank" rel="noopener noreferrer" className="rounded-md border border-[var(--line)] px-3 py-1.5 text-[13px] hover:border-[#3a5272]">
              Open 311 ↗
            </a>
          )}
          <CopyBtn text={text} />
        </div>
      )}
    </Card>
  );
}

export default function Panel({ s }: { s: RunState }) {
  return (
    <div className="space-y-3">
      {s.error && !s.verdict && !s.running && (
        <div className="nh-card nh-in border border-[#5a2a2a] text-[14px]">Something went wrong: {s.error}</div>
      )}
      {s.verdict ? <VerdictCard s={s} /> : s.running ? <Shimmer lines={3} /> : null}
      {(s.steps.length > 0 || s.running) && <ProgressCard s={s} />}
      {s.building ? <ReportCard s={s} /> : s.running ? <Shimmer lines={5} /> : null}
      {s.building && <OwnerCard s={s} />}
      <ActionCard s={s} />
      {(s.verdict || s.building) && (
        <p className="px-1 pb-2 text-[12px] text-[var(--mute)]">
          Information, not legal advice. Heat rules:{" "}
          <a className="text-[var(--ice)] hover:underline" href="https://www.nyc.gov/site/hpd/services-and-information/heat-and-hot-water-information.page" target="_blank" rel="noopener noreferrer">
            NYC HPD ↗
          </a>
        </p>
      )}
    </div>
  );
}
