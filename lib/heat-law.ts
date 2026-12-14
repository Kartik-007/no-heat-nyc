import type { HeatVerdict } from "./types";

// NYC HPD heat rules: https://www.nyc.gov/site/hpd/services-and-information/heat-and-hot-water-information.page
// Season Oct 1 - May 31. Day (6am-10pm): if outdoor < 55F, indoor >= 68F. Night (10pm-6am): indoor >= 62F always.

function nycParts(now: Date) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "numeric",
    hour: "numeric",
    hourCycle: "h23",
    weekday: "short",
    minute: "2-digit",
  });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { month: Number(p.month), hour: Number(p.hour) % 24, minute: p.minute, weekday: p.weekday };
}

export function owedHeat(now: Date, outdoorF: number, indoorF?: number): HeatVerdict {
  const { month, hour, minute, weekday } = nycParts(now);
  const inSeason = month >= 10 || month <= 5;
  const period: "day" | "night" = hour >= 6 && hour < 22 ? "day" : "night";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const nowNYC = `${weekday} ${h12}:${minute} ${hour < 12 ? "AM" : "PM"}`;
  const out = Math.round(outdoorF);

  let required = false;
  let minIndoorF: number | null = null;
  let reason: string;

  if (!inSeason) {
    reason = "Heat season runs Oct 1 to May 31, so landlords don't have to provide heat outside it (hot water at 120°F is still required).";
  } else if (period === "night") {
    required = true;
    minIndoorF = 62;
    reason = `At ${nowNYC}, between 10 PM and 6 AM, the apartment must be at least 62°F no matter the outdoor temperature.`;
  } else if (outdoorF < 55) {
    required = true;
    minIndoorF = 68;
    reason = `At ${nowNYC}, with ${out}°F outside (below 55°F), the apartment must be at least 68°F.`;
  } else {
    reason = `At ${nowNYC}, with ${out}°F outside, heat was not required: daytime heat is only required when it's below 55°F outside.`;
  }

  const v: HeatVerdict = { inSeason, period, required, minIndoorF, outdoorF: out, nowNYC, reason };
  if (indoorF !== undefined) {
    v.indoorF = indoorF;
    v.violation = required && minIndoorF !== null && indoorF < minIndoorF;
  }
  return v;
}
