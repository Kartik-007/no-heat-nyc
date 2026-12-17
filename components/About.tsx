"use client";

// About / method sheet. Every claim here describes what the code does; the Freeze Score table is rendered from
// lib/freeze-score.ts so it cannot drift.
import { useEffect, useRef } from "react";
import { FREEZE_WEIGHTS } from "@/lib/freeze-score";
import { HEAT_ORDERS, HOT_WATER_ORDERS } from "@/lib/data/building-constants";
import { CODE_URL, SITE_CONTACT } from "@/lib/site-config";

const ds = (id: string) => `https://data.cityofnewyork.us/d/${id}`;
const HEAT_RULES_URL = "https://www.nyc.gov/site/hpd/services-and-information/heat-and-hot-water-information.page";

// Shorter labels for the table inside the report card (narrow on a phone); the caption says the counts are non-duplicate.
const SHORT_LABEL: Record<keyof typeof FREEZE_WEIGHTS, string> = {
  heatComplaints30d: "Complaints, last 30 days",
  heatComplaintsSeason: "Complaints since Oct 1",
  openHeatViolations: "Open heat or hot water violations",
  repeatSeasons: "Prior winters with complaints",
  litigations: "Housing court cases",
};

const INPUT_LABEL: Record<keyof typeof FREEZE_WEIGHTS, string> = {
  heatComplaints30d: "Heat or hot water complaints to HPD, last 30 days (non-duplicate)",
  heatComplaintsSeason: "Heat or hot water complaints to HPD since Oct 1 (non-duplicate)",
  openHeatViolations: "Open violations for failing to supply heat or hot water",
  repeatSeasons: "Prior winters with complaints (of the last 5)",
  litigations: "HPD housing court cases",
};

function A({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-[var(--ice)] underline-offset-2 hover:underline">
      {children}
    </a>
  );
}

function S({ title, children, id }: { title: string; children: React.ReactNode; id?: string }) {
  return (
    <section className="mt-5" id={id}>
      <h3 className="mb-1.5 text-[13px] font-semibold uppercase tracking-wider text-[var(--mute)]">{title}</h3>
      <div className="space-y-2 text-[14px] leading-relaxed text-[#d5e0ec]">{children}</div>
    </section>
  );
}

// One About sheet per page (AboutSheet, mounted by App); every "About" or "How this works" control opens it.
const OPEN_EVENT = "nh:about";
export function openAbout(section?: "freeze") {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: section }));
}

/** The Freeze Score method table, from lib/freeze-score.ts. With `inputs`, adds this building's numbers and points. */
export function FreezeTable({ inputs }: { inputs?: Record<string, number> }) {
  const keys = Object.keys(FREEZE_WEIGHTS) as (keyof typeof FREEZE_WEIGHTS)[];
  const exact = (k: keyof typeof FREEZE_WEIGHTS) => {
    const v = inputs?.[k] ?? 0;
    const { cap, weight } = FREEZE_WEIGHTS[k];
    return (Math.min(v, cap) / cap) * weight;
  };
  // Always one decimal place (35.0, 27.2), so the caption is true for every row.
  const one = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
  const pts = (k: keyof typeof FREEZE_WEIGHTS) => one(exact(k));
  const sum = keys.reduce((a, k) => a + exact(k), 0);
  const label = inputs ? SHORT_LABEL : INPUT_LABEL;
  return (
    // Contained: if a very narrow screen still can't fit it, the table scrolls inside its box, not the page.
    <div className="max-w-full overflow-x-auto">
    <table className={`w-full border-collapse ${inputs ? "text-[12px] [&_td]:pr-1.5 [&_th]:pr-1.5 [&_td:last-child]:pr-0 [&_th:last-child]:pr-0" : "text-[13px]"}`}>
      <thead>
        <tr className="text-left text-[var(--mute)]">
          <th className="py-1 pr-2 font-semibold">Input</th>
          {inputs && <th className="py-1 pr-2 text-right font-semibold">Value</th>}
          <th className="py-1 pr-2 text-right font-semibold">Cap</th>
          <th className="py-1 pr-2 text-right font-semibold">Weight</th>
          {inputs && <th className="py-1 text-right font-semibold">Points</th>}
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => (
          <tr key={k} className="border-t border-[var(--line)]">
            <td className="py-1 pr-2">{label[k]}</td>
            {inputs && <td className="py-1 pr-2 text-right">{(inputs[k] ?? 0).toLocaleString()}</td>}
            <td className="py-1 pr-2 text-right">{FREEZE_WEIGHTS[k].cap}</td>
            <td className={`py-1 ${inputs ? "pr-2" : ""} text-right`}>{FREEZE_WEIGHTS[k].weight}</td>
            {inputs && <td className="py-1 text-right">{pts(k)}</td>}
          </tr>
        ))}
        <tr className="border-t border-[var(--line)] font-semibold">
          <td className="py-1 pr-2">Total</td>
          {inputs && <td className="py-1 pr-2" />}
          <td className="py-1 pr-2" />
          <td className={`py-1 ${inputs ? "pr-2" : ""} text-right`}>{keys.reduce((a, k) => a + FREEZE_WEIGHTS[k].weight, 0)}</td>
          {inputs && <td className="py-1 text-right">{one(sum)}</td>}
        </tr>
      </tbody>
      {inputs && (
        <caption className="caption-bottom pt-1.5 text-left text-[12px] text-[var(--mute)]">
          Complaint counts leave out ones HPD flagged as duplicates. Points are shown to one decimal place; the Freeze
          Score is their total rounded to a whole number: {Math.round(sum)}.
        </caption>
      )}
    </table>
    </div>
  );
}

/** A link-style control that opens the About sheet. */
export default function AboutLink({ className = "", label = "About and method", onOpen }: { className?: string; label?: string; onOpen?: () => void }) {
  return (
    <button
      type="button"
      onClick={() => (onOpen ? onOpen() : openAbout())}
      className={`inline-flex min-h-11 items-center text-[13px] text-[var(--ice)] underline-offset-2 hover:underline lg:min-h-0 ${className}`}
    >
      {label}
    </button>
  );
}

export function AboutSheet() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const open = (e: Event) => {
      const d = ref.current;
      if (!d) return;
      if (!d.open) d.showModal();
      if ((e as CustomEvent).detail === "freeze") d.querySelector("#about-freeze")?.scrollIntoView({ block: "start" });
    };
    window.addEventListener(OPEN_EVENT, open);
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, []);
  return (
      <dialog
        ref={ref}
        aria-labelledby="about-title"
        onClick={(e) => {
          if (e.target === ref.current) ref.current?.close(); // click on the backdrop
        }}
        onKeyDown={(e) => {
          // Keep Tab inside the sheet (a modal dialog alone lets focus leave to the browser's own controls).
          if (e.key !== "Tab" || !ref.current) return;
          const f = [...ref.current.querySelectorAll<HTMLElement>("a[href], button")];
          if (!f.length) return;
          const first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }}
        className="m-auto max-h-[88dvh] w-[calc(100%-24px)] max-w-[640px] overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--card)] p-0 text-[var(--ink)] backdrop:bg-black/60"
      >
        <div className="p-5">
          <div className="flex items-start justify-between gap-3">
            <h2 id="about-title" className="font-display text-[22px] leading-tight">
              About No Heat <span className="text-[var(--red)]">NYC</span>
            </h2>
            <button
              type="button"
              autoFocus
              onClick={() => ref.current?.close()}
              className="min-h-11 shrink-0 rounded-lg border border-[var(--line)] px-3 text-[14px] hover:border-[#3a5272]"
            >
              Close
            </button>
          </div>

          <S title="What this is">
            <p>A free tool that tells a New York City tenant whether the heat law applies at their address right now, shows the building&apos;s heat record from city data and the live web, and drafts a complaint and a letter.</p>
            <p className="font-semibold">Not affiliated with the City of New York. Information, not legal advice.</p>
          </S>

          <S title="How the heat check works">
            <p>
              Code decides the verdict, not AI. Heat season runs October 1 to May 31. From 6 AM to 10 PM, when it is below 55°F outside, it must be at least 68°F inside. From 10 PM to 6 AM, it must be at least 62°F inside, whatever the weather. The outdoor temperature is the current reading from Open-Meteo for the building&apos;s location, and the time is New York time. <A href={HEAT_RULES_URL}>HPD heat and hot water rules ↗</A>
            </p>
            <p>If you enter the temperature inside your apartment, the check also says whether that reading is below the legal minimum.</p>
          </S>

          <S title="Where the numbers come from">
            <p>All from NYC Open Data, for the building&apos;s tax lot (borough, block and lot). A section that doesn&apos;t load shows &quot;Unavailable&quot;, never zero.</p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <b>Heat / hot water complaints to HPD</b>: <A href={ds("ygpa-z7cr")}>HPD Complaints and Problems ↗</A>. Complaints in HPD&apos;s HEAT/HOT WATER category. &quot;Last 30 days&quot; counts from midnight New York time 30 days ago; &quot;since Oct 1&quot; counts from the start of this heat season. A complaint with several problems counts once. The number shown first leaves out complaints HPD flagged as duplicates: it counts complaints where at least one problem has HPD&apos;s duplicate flag set to no. The total including duplicates is shown with it. The Freeze Score uses the first number. &quot;Apartments&quot; counts distinct apartment entries; complaints filed for the whole building are shown as &quot;building-wide&quot;.
              </li>
              <li>
                <b>Prior winters with complaints</b>: of the five heat seasons before this one, how many had at least one of those complaints.
              </li>
              <li>
                <b>Open heat / hot water violations</b>: <A href={ds("wvxf-dwi5")}>HPD Housing Maintenance Code Violations ↗</A>. Open violations ordering the owner to provide an adequate supply of heat (orders {HEAT_ORDERS.join(", ")}; §27-2028, 2029, 2032) or hot water at all fixtures (orders {HOT_WATER_ORDERS.join(", ")}; §27-2031). Other open heating and hot water violations (boiler access, notices, heat sensors, hot water at a single fixture) are listed separately and never added in.
              </li>
              <li>
                <b>HPD housing court cases</b>: <A href={ds("59kj-x8nc")}>HPD Litigations ↗</A>. All cases for the lot; &quot;heat/hot water cases&quot; are those whose case type mentions heat.
              </li>
              <li>
                <b>Owner on HPD registration</b>: <A href={ds("tesw-yqqr")}>Multiple Dwelling Registrations ↗</A> and <A href={ds("feu5-w2e2")}>Registration Contacts ↗</A>. Owners fill these in themselves, so they can be out of date. &quot;Other buildings, same owner name&quot; lists other registrations with exactly the same corporate owner name; it checks at most 15 buildings and says &quot;at least&quot; when there are more.
              </li>
              <li>
                <b>Apartments and NYCHA</b>: <A href={ds("kj4p-ruqc")}>HPD Buildings ↗</A>. Legal apartments summed across the lot; a building managed by NYCHA marks the lot as public housing.
              </li>
              <li>
                <b>Map dots and the citywide counter</b>: <A href={ds("erm2-nwe9")}>311 Service Requests ↗</A> of type HEAT/HOT WATER. They are refreshed from NYC Open Data every few hours; the counter shows the date it covers and when the city last updated the dataset.
              </li>
              <li>
                <b>Nearest drop-in center</b>: <A href={ds("bmxf-3rd4")}>DHS Drop-in Centers ↗</A>, the closest one in a straight line.
              </li>
            </ul>
          </S>

          <S title="How the Freeze Score is calculated" id="about-freeze">
            <p>Each input is capped, divided by its cap, and multiplied by its weight; the weights add up to 100. Higher is worse. It is our own summary, not an official city rating, and it is not shown for NYCHA buildings or when any input failed to load.</p>
            <FreezeTable />
          </S>

          <S title="What AI writes, and what it doesn't">
            <p>
              Claude, an AI model, writes the explanation under the verdict, the 311 text, the demand letter, the escalation steps and their translations. They are AI-drafted from the heat check, the city records and what you entered, plus the nearest drop-in center from city data (when the city dataset has none nearby, a web search of nyc.gov finds a general city page about drop-in sites, which is shown instead of a particular center); the other web findings don&apos;t go into them. Read before sending. The explanation states the time of the check rather than &quot;right now&quot;; when heat wasn&apos;t required at that time, the 311 text and letter state the legal rule instead of the time. When the daily AI limit is reached or the AI fails, a fixed English template is shown instead.
            </p>
            <p>
              The &quot;From the live web&quot; rows come from web searches run by Tavily. Claude is told to keep only claims the page text supports; code does not compare the claims with the pages. Code then keeps only rows whose link is one of the pages found, compared after normalising (letter case of the site name, a leading &quot;www.&quot;, tracking parameters, the #fragment and a trailing slash are ignored).
            </p>
            <p>
              Names: Claude must list every person named in each row and in the letter and 311 text. Code drops a row (or just its quote) that names anyone other than an owner or officer on the HPD registration or a public official, and replaces a letter or 311 text that does. A second check catches names after words like &quot;Ms.&quot; or &quot;his son&quot;. A surname alone is never accepted for a private person, because it can&apos;t say which family member is meant; a public official named by office and surname (&quot;Mayor Smith&quot;) is accepted. Both depend on recognising the name, so a name can still slip through.
            </p>
            <p>Not AI: the heat verdict and every number from city records, which are computed by code.</p>
          </S>

          <S title="Known limits">
            <ul className="list-disc space-y-1 pl-5">
              <li>NYCHA public housing: heat complaints go to NYCHA, not HPD, so the HPD record can look clean when it isn&apos;t.</li>
              <li>Co-ops and condos: the registration may name the board or managing agent rather than the person who owns your unit.</li>
              <li>Small homes: one- and two-family homes where the owner lives don&apos;t have to register, and have fewer records.</li>
              <li>Lot-level data: counts cover every building on the tax lot, which can be several buildings.</li>
              <li>Data delays: city datasets update on their own schedules, so the newest complaints can take a day or more to appear. Web findings are saved for up to 24 hours per building, and a search that failed is retried after an hour.</li>
            </ul>
          </S>

          <S title="Privacy">
            <p><b>We do not keep your address or track where you live.</b> There are no accounts, no cookies and no database of searches. Nothing you type is shown to anyone else, and the site never puts your address in its web address.</p>
            <p>To build your report, your address is sent to NYC&apos;s geocoder; the matched building address, tax lot or location is sent to NYC Open Data, a weather service (Open-Meteo), a web search service (Tavily) and an AI model (Claude). If you enter an apartment number or indoor temperature, they are sent to the AI model to write your complaint and letter. None of it is saved by this site.</p>
            <p>The map provider (OpenFreeMap, or Mapbox where configured) receives map-tile requests for the area around the building. The building&apos;s coordinates are sent to this site in the body of a request, not in a web address.</p>
            <p>Public web findings about a building are saved for up to 24 hours so the next person checking it gets them faster; they record the building, never who asked. The demo building&apos;s are a saved recording. To limit abuse, a count of requests is kept for up to a day under a scrambled code made from your network address (not the address itself). The hosting provider&apos;s logs may record requests.</p>
            <p>To see whether the site is helping, it keeps plain totals per day: address checks and checks per borough, action packs delivered and copy clicks, and running counts such as web searches and AI calls made, errors, addresses not found and requests turned away by the limits. They are numbers only, with no address, building or anything about who asked. The &ldquo;address checks&rdquo; figure on the front page is one of those totals. Page-view statistics (Vercel Web Analytics, no cookies) record that the site was opened, the page that linked here as your browser reports it (usually just that site&apos;s name), and the browser, device type and country Vercel derives from the request; never the page address.</p>
          </S>

          <S title="Contact">
            <p>
              {SITE_CONTACT.name && SITE_CONTACT.url ? (
                <>
                  <A href={SITE_CONTACT.url}>{SITE_CONTACT.name} ↗</A> ·{" "}
                </>
              ) : null}
              <A href={CODE_URL}>Code and issue tracker ↗</A>
            </p>
          </S>
        </div>
      </dialog>
  );
}
