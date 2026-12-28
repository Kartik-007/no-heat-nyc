"use client";

// About / method sheet. Every claim here describes what the code does; the Freeze Score table is rendered from
// lib/freeze-score.ts so it cannot drift.
import { useEffect, useRef } from "react";
import { FREEZE_WEIGHTS } from "@/lib/freeze-score";
import { HEAT_ORDERS, HOT_WATER_ORDERS } from "@/lib/data/building-constants";
import { CODE_URL, SITE_CONTACT } from "@/lib/site-config";
import { rich, useSite } from "./I18n";

const ds = (id: string) => `https://data.cityofnewyork.us/d/${id}`;
const HEAT_RULES_URL = "https://www.nyc.gov/site/hpd/services-and-information/heat-and-hot-water-information.page";

function A({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-[var(--ice)] underline-offset-2 hover:underline">
      {children}
    </a>
  );
}

// The linked words of a message (rich) as a link.
const link = (href: string) => function Link(words: React.ReactNode) { return <A href={href}>{words}</A>; };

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
  const { t, num } = useSite();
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
  return (
    // Contained: if a very narrow screen still can't fit it, the table scrolls inside its box, not the page.
    <div className="max-w-full overflow-x-auto">
    <table className={`w-full border-collapse ${inputs ? "text-[12px] [&_td]:pr-1.5 [&_th]:pr-1.5 [&_td:last-child]:pr-0 [&_th:last-child]:pr-0" : "text-[13px]"}`}>
      <thead>
        <tr className="text-left text-[var(--mute)]">
          <th className="py-1 pr-2 font-semibold">{t("t.input")}</th>
          {inputs && <th className="py-1 pr-2 text-right font-semibold">{t("t.value")}</th>}
          <th className="py-1 pr-2 text-right font-semibold">{t("t.cap")}</th>
          <th className="py-1 pr-2 text-right font-semibold">{t("t.weight")}</th>
          {inputs && <th className="py-1 text-right font-semibold">{t("t.points")}</th>}
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => (
          <tr key={k} className="border-t border-[var(--line)]">
            <td className="py-1 pr-2">{t(inputs ? `t.short.${k}` : `t.long.${k}`)}</td>
            {inputs && <td className="py-1 pr-2 text-right">{num(inputs[k] ?? 0)}</td>}
            <td className="py-1 pr-2 text-right">{FREEZE_WEIGHTS[k].cap}</td>
            <td className={`py-1 ${inputs ? "pr-2" : ""} text-right`}>{FREEZE_WEIGHTS[k].weight}</td>
            {inputs && <td className="py-1 text-right">{pts(k)}</td>}
          </tr>
        ))}
        <tr className="border-t border-[var(--line)] font-semibold">
          <td className="py-1 pr-2">{t("t.total")}</td>
          {inputs && <td className="py-1 pr-2" />}
          <td className="py-1 pr-2" />
          <td className={`py-1 ${inputs ? "pr-2" : ""} text-right`}>{keys.reduce((a, k) => a + FREEZE_WEIGHTS[k].weight, 0)}</td>
          {inputs && <td className="py-1 text-right">{one(sum)}</td>}
        </tr>
      </tbody>
      {inputs && (
        <caption className="caption-bottom pt-1.5 text-left text-[12px] text-[var(--mute)]">
          {t("t.caption", { n: Math.round(sum) })}
        </caption>
      )}
    </table>
    </div>
  );
}

/** A link-style control that opens the About sheet. */
export default function AboutLink({ className = "", label, onOpen }: { className?: string; label?: string; onOpen?: () => void }) {
  const { t } = useSite();
  return (
    <button
      type="button"
      onClick={() => (onOpen ? onOpen() : openAbout())}
      className={`inline-flex min-h-11 items-center text-[13px] text-[var(--ice)] underline-offset-2 hover:underline lg:min-h-0 ${className}`}
    >
      {label ?? t("about.link")}
    </button>
  );
}

export function AboutSheet() {
  const { t } = useSite();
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
              {rich(t("ab.title"))}
            </h2>
            <button
              type="button"
              autoFocus
              onClick={() => ref.current?.close()}
              className="min-h-11 shrink-0 rounded-lg border border-[var(--line)] px-3 text-[14px] hover:border-[#3a5272]"
            >
              {t("ab.close")}
            </button>
          </div>

          <S title={t("ab.what.h")}>
            <p>{t("ab.what.1")}</p>
            <p className="font-semibold">{t("ab.what.2")}</p>
          </S>

          <S title={t("ab.check.h")}>
            <p>{rich(t("ab.check.1"), { a: link(HEAT_RULES_URL) })}</p>
            <p>{t("ab.check.2")}</p>
          </S>

          <S title={t("ab.data.h")}>
            <p>{t("ab.data.0")}</p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>{rich(t("ab.data.1"), { a: link(ds("ygpa-z7cr")) })}</li>
              <li>{rich(t("ab.data.2"))}</li>
              <li>{rich(t("ab.data.3", { heat: HEAT_ORDERS.join(", "), water: HOT_WATER_ORDERS.join(", ") }), { a: link(ds("wvxf-dwi5")) })}</li>
              <li>{rich(t("ab.data.4"), { a: link(ds("59kj-x8nc")) })}</li>
              <li>{rich(t("ab.data.5"), { a: link(ds("tesw-yqqr")), a2: link(ds("feu5-w2e2")) })}</li>
              <li>{rich(t("ab.data.6"), { a: link(ds("kj4p-ruqc")) })}</li>
              <li>{rich(t("ab.data.7"), { a: link(ds("erm2-nwe9")) })}</li>
              <li>{rich(t("ab.data.8"), { a: link(ds("bmxf-3rd4")) })}</li>
            </ul>
          </S>

          <S title={t("ab.freeze.h")} id="about-freeze">
            <p>{t("ab.freeze.1")}</p>
            <FreezeTable />
          </S>

          <S title={t("ab.ai.h")}>
            <p>{t("ab.ai.1")}</p>
            <p>{t("ab.ai.2")}</p>
            <p>{t("ab.ai.3")}</p>
            <p>{t("ab.ai.4")}</p>
          </S>

          <S title={t("ab.limits.h")}>
            <ul className="list-disc space-y-1 pl-5">
              <li>{t("ab.limits.1")}</li>
              <li>{t("ab.limits.2")}</li>
              <li>{t("ab.limits.3")}</li>
              <li>{t("ab.limits.4")}</li>
              <li>{t("ab.limits.5")}</li>
            </ul>
          </S>

          <S title={t("ab.privacy.h")}>
            <p>{rich(t("ab.privacy.1"))}</p>
            <p>{t("ab.privacy.2")}</p>
            <p>{t("ab.privacy.3")}</p>
            <p>{t("ab.privacy.4")}</p>
            <p>{t("ab.privacy.5")}</p>
          </S>

          <S title={t("ab.contact.h")}>
            <p>
              {SITE_CONTACT.name && SITE_CONTACT.url ? (
                <>
                  <A href={SITE_CONTACT.url}>{SITE_CONTACT.name} ↗</A> ·{" "}
                </>
              ) : null}
              <A href={CODE_URL}>{t("ab.contact.code")} ↗</A>
            </p>
          </S>
        </div>
      </dialog>
  );
}
