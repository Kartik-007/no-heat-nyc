// One formatter for the whole process: nyDayKey runs on hot paths (every counter, including refused requests), and
// building an Intl.DateTimeFormat costs far more than using one.
const NY_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });

/** The New York calendar date (YYYY-MM-DD) of `now`: the day every daily cap and counter is keyed by. */
export function nyDayKey(now = new Date()) {
  return NY_DAY.format(now); // YYYY-MM-DD
}
