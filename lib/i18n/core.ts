// Turning message keys, and English text made elsewhere, into the site language. No React here.
import type { Language } from "../languages";
import { en, type MessageKey, type Messages } from "./en";

/** BCP 47 tags for <html lang>, lang attributes and Intl. */
export const HTML_LANG: Record<Language, string> = { English: "en", Español: "es", 中文: "zh-Hans", বাংলা: "bn", Русский: "ru", Kreyòl: "ht" };
// Bengali keeps Western digits, so counts match the numbers inside the sentences and on the city's own pages.
const INTL: Record<Language, string> = { English: "en-US", Español: "es-US", 中文: "zh-CN", বাংলা: "bn-BD-u-nu-latn", Русский: "ru-RU", Kreyòl: "en-US" };

/** Dictionaries are loaded when a language is first chosen, so English visitors don't download them. */
export const loadMessages: Record<Language, () => Promise<Messages>> = {
  English: async () => en,
  Español: async () => (await import("./es")).es,
  中文: async () => (await import("./zh")).zh,
  বাংলা: async () => (await import("./bn")).bn,
  Русский: async () => (await import("./ru")).ru,
  Kreyòl: async () => (await import("./ht")).ht,
};

export type Vars = Record<string, string | number>;
// A value that ends in a full stop ("12:35 p.m.") takes the place of the sentence's own.
const fill = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}(\.?)/g, (m, k: string, dot: string) => (k in vars ? `${vars[k]}${String(vars[k]).endsWith(".") ? "" : dot}` : m)) : s;

// Browsers have no Haitian Creole date names, so they are written here.
const HT_MONTHS = ["janvye", "fevriye", "mas", "avril", "me", "jen", "jiyè", "out", "septanm", "oktòb", "novanm", "desanm"];
const HT_DAYS: Record<string, string> = { Sun: "dimanch", Mon: "lendi", Tue: "madi", Wed: "mèkredi", Thu: "jedi", Fri: "vandredi", Sat: "samdi" };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type Translator = ReturnType<typeof makeTranslator>;

export function makeTranslator(language: Language, messages: Messages) {
  const locale = INTL[language];
  const english = language === "English";

  const t = (key: MessageKey, vars?: Vars) => fill(messages[key], vars);
  const num = (n: number) => n.toLocaleString(locale);

  /** A date in the site language; `o` as for Intl.DateTimeFormat (month, day, year, hour, minute, timeZone). */
  const date = (d: number | Date, o: Intl.DateTimeFormatOptions): string => {
    if (language !== "Kreyòl") return new Intl.DateTimeFormat(locale, o).format(d);
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { ...o, month: "numeric" }).formatToParts(d).map((x) => [x.type, x.value]));
    const day = [p.day, HT_MONTHS[Number(p.month) - 1], p.year].filter(Boolean).join(" ");
    return p.hour ? `${day}, ${p.hour}:${p.minute} ${p.dayPeriod}` : day;
  };

  /** "Mon 12:35 PM" (lib/heat-law.ts) in the site language. */
  const clock = (nowNYC: string): string => {
    const m = nowNYC.match(/^(\w{3}) (\d{1,2}):(\d{2}) (AM|PM)$/);
    if (english || !m || !DAYS.includes(m[1])) return nowNYC;
    if (language === "Kreyòl") return `${HT_DAYS[m[1]]} ${m[2]}:${m[3]} ${m[4]}`;
    // 4 January 1970 was a Sunday.
    const at = Date.UTC(1970, 0, 4 + DAYS.indexOf(m[1]), (Number(m[2]) % 12) + (m[4] === "PM" ? 12 : 0), Number(m[3]));
    return new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", hour: "numeric", minute: "2-digit" }).format(at);
  };

  /** "Sep 1, 2026", "Sep 1" or "Nov 2026", as English code wrote it, in the site language. Anything else is unchanged. */
  const writtenDate = (s: string): string => {
    const m = s.match(/^([A-Z][a-z]{2})[a-z]*\.?(?: (\d{1,2}))?(?:,? (\d{4}))?$/);
    const mo = m ? EN_MONTHS.indexOf(m[1]) : -1;
    if (english || !m || mo < 0 || (!m[2] && !m[3])) return s;
    return date(Date.UTC(Number(m[3] ?? 2024), mo, Number(m[2] ?? 1)), {
      timeZone: "UTC", month: "short", ...(m[2] ? { day: "numeric" } : {}), ...(m[3] ? { year: "numeric" } : {}),
    });
  };

  const value = (name: string, v: string): string => {
    if (name === "now") return clock(v);
    if (name === "date") return writtenDate(v);
    if ((name === "n" || name === "m") && /^\d[\d,]*$/.test(v)) return num(Number(v.replace(/,/g, "")));
    return v;
  };

  const one = (text: string): string | undefined => {
    for (const p of patterns()) {
      const m = p.re.exec(text);
      if (m) return fill(messages[p.key], Object.fromEntries(p.names.map((n, i) => [n, value(n, m[i + 1])])));
    }
    return undefined;
  };

  /**
   * English text made by the server, a recording or a shared helper, in the site language. A text of several parts
   * joined with " · " (or ", ") is translated part by part. What isn't recognised is returned as it is.
   */
  const text = (s: string): string => {
    if (english || !s) return s;
    // Parts first, so a name in one part never takes in the parts after it.
    if (s.includes(" · ")) return s.split(" · ").map(text).join(" · ");
    const whole = one(s);
    if (whole !== undefined) return whole;
    const parts = s.split(", ").map(one);
    return parts.length > 1 && parts.every((x) => x !== undefined) ? parts.join(", ") : s;
  };

  return { language, english, lang: HTML_LANG[language], t, num, date, clock, writtenDate, text };
}

type Pattern = { key: MessageKey; re: RegExp; names: string[] };
let compiled: Pattern[] | undefined;
/** The "s." and "e." messages as patterns. Fixed texts come first, so a placeholder never takes a text that has its own message. */
function patterns(): Pattern[] {
  if (compiled) return compiled;
  const list = (Object.keys(en) as MessageKey[]).filter((k) => /^[se]\./.test(k)).map((key) => {
    const names: string[] = [];
    const src = en[key]
      .replace(/[.*+?^$()|[\]\\/]/g, "\\$&")
      .replace(/\\\(s\\\)/g, "s?")
      .replace(/\{(\w+)\}/g, (_m, n: string) => {
        names.push(n);
        return n === "n" || n === "m" ? "(\\d[\\d,]*)" : "(.+?)";
      });
    return { key, re: new RegExp(`^${src}$`), names };
  });
  return (compiled = list.sort((a, b) => a.names.length - b.names.length));
}
