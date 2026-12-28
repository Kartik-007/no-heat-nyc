"use client";

// The site language: which one is chosen, and the functions that put text into it. The choice changes the site's own
// words only; the 311 text and the letter are always in English (lib/agent/claude.ts).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { LANGUAGES, isLanguage, type Language } from "@/lib/languages";
import { HTML_LANG, loadMessages, makeTranslator, type Translator } from "@/lib/i18n/core";
import { en, type Messages } from "@/lib/i18n/en";

const STORE_KEY = "nh-language";
const ENGLISH = makeTranslator("English", en);

// The language part of a browser's tag ("es-MX", "zh-Hant-TW") for each site language.
const BY_TAG: Record<string, Language> = { en: "English", es: "Español", zh: "中文", bn: "বাংলা", ru: "Русский", ht: "Kreyòl" };

/** The first of the browser's languages, in the person's own order, that the site has; otherwise English. */
function browserLanguage(): Language {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const found = BY_TAG[tag.toLowerCase().split("-")[0]];
    if (found) return found;
  }
  return "English";
}

type Site = Translator & { choose: (l: Language) => void };
const SiteLanguage = createContext<Site>({ ...ENGLISH, choose: () => undefined });
export const useSite = () => useContext(SiteLanguage);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [current, setCurrent] = useState<{ language: Language; messages: Messages }>({ language: "English", messages: en });
  const wanted = useRef<Language>("English");

  const show = useCallback((language: Language, save: boolean) => {
    wanted.current = language;
    loadMessages[language]().then((messages) => {
      if (wanted.current !== language) return; // another language was chosen meanwhile
      setCurrent({ language, messages });
      if (!save) return;
      try {
        localStorage.setItem(STORE_KEY, language);
      } catch {
        /* storage is off: the choice lasts for this visit */
      }
    }).catch(() => undefined); // couldn't load: the selector stays on the language shown
  }, []);

  const choose = useCallback((language: Language) => show(language, true), [show]);

  // On arrival: the language chosen here before, or else the browser's. The browser's isn't saved, so it is followed
  // until the person chooses.
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORE_KEY);
    } catch {
      /* storage is off */
    }
    const language = isLanguage(saved) ? saved : browserLanguage();
    if (language !== "English") show(language, false);
  }, [show]);

  const site = useMemo(() => ({ ...makeTranslator(current.language, current.messages), choose }), [current, choose]);

  useEffect(() => {
    document.documentElement.lang = site.lang;
    document.title = site.t("page.title");
  }, [site]);

  return <SiteLanguage.Provider value={site}>{children}</SiteLanguage.Provider>;
}

/** The language list, each in its own language. Its label is around it (components/Display.tsx). */
export function LanguageSelect({ className = "" }: { className?: string }) {
  const { language, choose } = useSite();
  return (
    <select
      value={language}
      onChange={(e) => choose(e.target.value as Language)}
      className={`min-h-11 min-w-0 rounded-lg border border-[var(--edge)] bg-[var(--glass)] px-1.5 text-[1rem] text-[var(--ink)] hover:border-[var(--ice)] lg:min-h-10 lg:text-[0.875rem] ${className}`}
    >
      {LANGUAGES.map((l) => (
        <option key={l} value={l} lang={HTML_LANG[l]} className="bg-[#0b1320]">
          {l}
        </option>
      ))}
    </select>
  );
}

type Tags = Record<string, (words: React.ReactNode) => React.ReactNode>;
const TAGS: Tags = { b: (w) => <b>{w}</b>, r: (w) => <span className="text-[var(--red)]">{w}</span> };

/** A message with marked words ("<b>…</b>", "<a>…</a>") as React nodes. Tags are never nested. */
export function rich(message: string, tags: Tags = {}): React.ReactNode[] {
  const all = { ...TAGS, ...tags };
  return (message.split(/(<(\w+)>.*?<\/\2>)/g) as string[]).flatMap<React.ReactNode>((part, i): React.ReactNode[] => {
    if (i % 3 === 2) return []; // the captured tag name
    const m = i % 3 === 1 ? part.match(/^<(\w+)>(.*)<\/\1>$/) : null;
    if (!m) return part ? [part] : [];
    const words = all[m[1]]?.(m[2]) ?? m[2];
    return [<span key={i}>{words}</span>];
  });
}
