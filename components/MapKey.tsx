"use client";

import { useSite } from "./I18n";

// The map key: one line per kind of mark that is on the map right now. Bottom left on a desktop (bottom right on
// the landing page, where the headline sits bottom left); top left of the map on a phone, clear of the attribution.
type Props = {
  started: boolean; // a report is on screen
  citywide: boolean; // citywide dots are drawn
  nearby: number; // complaints drawn near the building
  nearbyDown: boolean; // the nearby complaints couldn't be loaded
  portfolio: number; // owner's other buildings drawn
  inline?: boolean; // phone landing: in the page flow under the counter (the map copy is hidden there)
};

function Dot({ className }: { className: string }) {
  return <i aria-hidden="true" className={`inline-block shrink-0 rounded-full ${className}`} />;
}

export default function MapKey({ started, citywide, nearby, nearbyDown, portfolio, inline }: Props) {
  const { t } = useSite();
  const items: { key: string; dot?: React.ReactNode; text: string; short?: string }[] = [];
  if (citywide) items.push({ key: "city", dot: <Dot className="h-1.5 w-1.5 bg-[#ff6b5e]" />, text: t("key.city") });
  if (nearby > 0) items.push({ key: "near", dot: <Dot className="h-2.5 w-2.5 bg-[var(--red)] ring-1 ring-[#ffd2cc]" />, text: t("key.near", { n: nearby }), short: t("key.near.short", { n: nearby }) });
  if (nearbyDown) items.push({ key: "down", text: t("key.down") });
  if (portfolio > 0) items.push({ key: "own", dot: <Dot className="h-2.5 w-2.5 bg-[#ffb020] ring-1 ring-white" />, text: t("key.own"), short: t("key.own.short") });
  if (citywide || nearby > 0) items.push({ key: "glow", dot: <Dot className="h-2.5 w-2.5 bg-[var(--red)] opacity-60 blur-[2px]" />, text: t("key.glow"), short: t("key.glow.short") });
  if (!items.length) return null;
  if (inline)
    return (
      <div role="group" aria-label={t("key.label")} className="mt-3 text-[0.8125rem] leading-snug text-[var(--ink)] lg:hidden">
        <ul className="space-y-0.5">
          {items.map((it) => (
            <li key={it.key} className="flex items-center gap-2">
              <span className="flex w-2.5 justify-center">{it.dot}</span>
              <span>{it.text}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <div
      role="group"
      aria-label={t("key.label")}
      className={`nh-in pointer-events-none absolute left-2 top-2 z-10 max-w-[calc(100%-16px)] rounded-lg bg-[var(--glass)] px-2 py-1 text-[0.75rem] leading-snug text-[var(--ink)] backdrop-blur lg:top-auto lg:max-w-[340px] lg:rounded-xl lg:px-4 lg:py-2.5 lg:text-[0.8125rem] ${
        started ? "lg:bottom-6 lg:left-6" : "max-lg:hidden lg:bottom-12 lg:left-auto lg:right-5"
      }`}
    >
      {/* On a phone the items run on in a row with shorter words, so the key stays small over the short map. */}
      <ul className="flex flex-wrap gap-x-3 gap-y-0.5 lg:block lg:space-y-1">
        {items.map((it) => (
          <li key={it.key} className="flex items-center gap-1.5 lg:gap-2">
            {it.dot && <span className="flex w-2.5 justify-center">{it.dot}</span>}
            {it.short ? (
              <>
                <span className="lg:hidden">{it.short}</span>
                <span className="hidden lg:inline">{it.text}</span>
              </>
            ) : (
              <span>{it.text}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
