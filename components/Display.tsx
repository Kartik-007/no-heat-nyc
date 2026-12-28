"use client";

// The Settings menu: site language, larger text, high contrast, reduced motion, map buttons and hiding the map. The page is accessible without it;
// these go further for people who want more. Contrast and motion follow the device until the person chooses here. The
// choices are kept in the browser and put on <html> as data attributes, which app/globals.css reads.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { LanguageSelect, useSite } from "./I18n";

export type Display = { text: boolean; contrast: boolean; motion: boolean; buttons: boolean; map: boolean }; // buttons: move and zoom the map without dragging; map: true hides it
type Saved = Partial<Display>;

const STORE_KEY = "nh-display";
const DEFAULTS: Display = { text: false, contrast: false, motion: false, buttons: false, map: false };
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
    buttons: saved.buttons ?? false,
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

const icon = { "aria-hidden": true, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;

function Gear() {
  return (
    <svg {...icon} className="h-5 w-5 shrink-0">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function Globe() {
  return (
    <svg {...icon} className="h-4 w-4 shrink-0">
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

const OPTIONS = ["text", "contrast", "motion", "buttons", "map"] as const;

// The same condition as the full-screen rule for .nh-sheet in app/globals.css.
const PHONE = "(max-width: 639px), (max-height: 480px) and (max-width: 1023px)";

/** The Settings button and its menu: a full screen of its own on a phone, a panel under the button elsewhere. */
export function DisplayMenu({ className = "" }: { className?: string }) {
  const { t } = useSite();
  const display = useDisplay();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDialogElement>(null);
  const close = () => menu.current?.close();

  useEffect(() => {
    const d = document.documentElement.dataset;
    d.text = display.text ? "large" : "normal";
    d.contrast = display.contrast ? "high" : "normal";
    d.motion = display.motion ? "reduce" : "full";
  }, [display]);

  // The panel closes on a press outside it or Escape. (Full screen, the browser handles Escape itself.)
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || menu.current?.matches(":modal")) return;
      close();
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const toggle = () => {
    const d = menu.current;
    if (!d) return;
    if (d.open) return d.close();
    if (window.matchMedia(PHONE).matches) d.showModal();
    else d.show();
    setOpen(true);
  };

  return (
    <div
      ref={box}
      className={`relative ${className}`}
      onBlur={(e) => {
        // Tabbing out of the panel closes it, so it never covers what has focus. After the focus has moved, so that
        // closing doesn't bring it back. (No relatedTarget: a press, handled above.)
        const to = e.relatedTarget;
        if (to && !box.current?.contains(to)) setTimeout(close);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="display-menu"
        onClick={toggle}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--edge)] bg-[var(--glass)] px-2.5 text-[0.8125rem] text-[var(--ice)] hover:border-[var(--ice)] lg:min-h-10"
      >
        <Gear />
        <span className="nh-word max-xl:sr-only">{t("disp.title")}</span>
      </button>
      <dialog
        ref={menu}
        id="display-menu"
        aria-labelledby="display-title"
        onClose={() => setOpen(false)}
        className="nh-sheet absolute left-auto right-0 top-full z-30 mt-2 w-[18rem] rounded-xl border border-[var(--edge)] bg-[var(--card)] p-4 text-[var(--ink)] shadow-xl lg:left-0 lg:right-auto"
      >
        <div className="nh-sheet-head flex items-center justify-between gap-3 pb-2">
          <h2 id="display-title" className="nh-sheet-title text-[0.9375rem] font-semibold">{t("disp.title")}</h2>
          <button type="button" onClick={close} className="nh-sheet-close min-h-11 shrink-0 rounded-lg border border-[var(--edge)] px-3 text-[0.875rem] hover:border-[var(--ice)]">
            {t("ab.close")}
          </button>
        </div>
        <label className="flex min-h-11 items-center justify-between gap-3 border-t border-[var(--line)] py-1.5 text-[0.875rem]">
          {/* The globe is for people who can't read the language the site is in now. */}
          <span className="flex items-center gap-2"><Globe /> {t("lang.label")}</span>
          <LanguageSelect className="shrink-0" />
        </label>
        {OPTIONS.map((k) => (
          <label key={k} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-t border-[var(--line)] py-1.5 text-[0.875rem]">
            {t(`disp.${k}`)}
            <input type="checkbox" role="switch" checked={display[k]} onChange={(e) => save({ [k]: e.target.checked })} className="nh-switch" />
          </label>
        ))}
      </dialog>
    </div>
  );
}
