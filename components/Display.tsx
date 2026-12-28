"use client";

// The Accessibility menu: larger text, high contrast, reduced motion and hiding the map. The page is accessible without it;
// these go further for people who want more. Contrast and motion follow the device until the person chooses here. The
// choices are kept in the browser and put on <html> as data attributes, which app/globals.css reads.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSite } from "./I18n";

export type Display = { text: boolean; contrast: boolean; motion: boolean; map: boolean }; // map: true hides it
type Saved = Partial<Display>;

const STORE_KEY = "nh-display";
const DEFAULTS: Display = { text: false, contrast: false, motion: false, map: false };
const DEVICE = { contrast: "(prefers-contrast: more)", motion: "(prefers-reduced-motion: reduce)" } as const;

let saved: Saved | undefined;
let current = DEFAULTS;
const listeners = new Set<() => void>();

function read(): Display {
  if (!saved) {
    try {
      const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, unknown>;
      saved = Object.fromEntries(Object.keys(DEFAULTS).filter((k) => typeof v?.[k] === "boolean").map((k) => [k, v[k]]));
    } catch {
      saved = {}; // storage is off or unreadable
    }
  }
  const next: Display = {
    text: saved.text ?? false,
    contrast: saved.contrast ?? matchMedia(DEVICE.contrast).matches,
    motion: saved.motion ?? matchMedia(DEVICE.motion).matches,
    map: saved.map ?? false,
  };
  // The same object while nothing changed, as useSyncExternalStore needs.
  if ((Object.keys(next) as (keyof Display)[]).some((k) => next[k] !== current[k])) current = next;
  return current;
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  const device = Object.values(DEVICE).map((q) => matchMedia(q));
  device.forEach((m) => m.addEventListener("change", changed));
  return () => {
    listeners.delete(changed);
    device.forEach((m) => m.removeEventListener("change", changed));
  };
}

function save(change: Saved) {
  saved = { ...saved, ...change };
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(saved));
  } catch {
    /* storage is off: the choice lasts for this visit */
  }
  listeners.forEach((l) => l());
}

export const useDisplay = () => useSyncExternalStore(subscribe, read, () => DEFAULTS);

const OPTIONS = ["text", "contrast", "motion", "map"] as const;

export function DisplayMenu({ className = "" }: { className?: string }) {
  const { t } = useSite();
  const display = useDisplay();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const d = document.documentElement.dataset;
    d.text = display.text ? "large" : "normal";
    d.contrast = display.contrast ? "high" : "normal";
    d.motion = display.motion ? "reduce" : "full";
  }, [display]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div
      ref={box}
      className={`relative ${className}`}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        setOpen(false);
        button.current?.focus();
      }}
      onBlur={(e) => {
        // Tabbing out closes it, so it never covers what has focus. (No relatedTarget: a click, handled above.)
        if (e.relatedTarget && !box.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls="display-menu"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--edge)] bg-[var(--glass)] px-2.5 text-[0.8125rem] text-[var(--ice)] hover:border-[var(--ice)] lg:min-h-10"
      >
        <span aria-hidden="true" className="text-[0.9375rem] font-bold leading-none">Aa</span>
        <span className="nh-word max-xl:sr-only">{t("disp.title")}</span>
      </button>
      <div
        id="display-menu"
        hidden={!open}
        className="absolute right-0 top-full z-30 mt-2 w-[15rem] max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--edge)] bg-[var(--card)] p-4 text-[var(--ink)] shadow-xl lg:left-0 lg:right-auto"
      >
        <fieldset>
          <legend className="mb-1 text-[0.9375rem] font-semibold">{t("disp.title")}</legend>
          {OPTIONS.map((k) => (
            <label key={k} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-t border-[var(--line)] py-1.5 text-[0.875rem]">
              {t(`disp.${k}`)}
              <input type="checkbox" role="switch" checked={display[k]} onChange={(e) => save({ [k]: e.target.checked })} className="nh-switch" />
            </label>
          ))}
        </fieldset>
      </div>
    </div>
  );
}
