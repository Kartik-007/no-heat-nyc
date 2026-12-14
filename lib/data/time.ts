// New York calendar helpers. NYC Open Data timestamps are New York local time without an offset ("floating"),
// so windows are expressed as floating New York strings and compared as strings (ISO order = time order).

export function nyDate(now: Date = new Date()): { y: number; m: number; d: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric" })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Midnight New York time `daysAgo` calendar days before today, as a floating timestamp ("2026-11-14T00:00:00").
 * Calendar arithmetic on the date alone, so daylight-saving changes never shift the boundary, and the value
 * only changes at New York midnight (a "last 30 days" count is stable through the day).
 */
export function nyMidnightDaysAgo(daysAgo: number, now: Date = new Date()): string {
  const { y, m, d } = nyDate(now);
  const t = new Date(Date.UTC(y, m - 1, d - daysAgo));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T00:00:00`;
}

/** Heat season containing today (New York date) starts Oct 1 of this year if month >= 10, else last year. */
export function nySeasonStartYear(now: Date = new Date()): number {
  const { y, m } = nyDate(now);
  return m >= 10 ? y : y - 1;
}

/** Month (1-12) and year of a floating New York timestamp, read from the string itself. */
export function floatingYM(ts: string): { y: number; m: number } {
  return { y: Number(ts.slice(0, 4)), m: Number(ts.slice(5, 7)) };
}

/** New York local time of an instant, as a floating timestamp ("2026-12-07T14:05:00"), for comparing with city data. */
export function nyFloating(at: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

/** The New York local time `ms` milliseconds before now, as a floating timestamp. */
export const nyFloatingAgo = (ms: number, now: Date = new Date()) => nyFloating(new Date(now.getTime() - ms));
