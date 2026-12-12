// Freeze Score: simple weighted sum of heat signals, normalized to 0-100.
// Each input is capped at `cap`, scaled to 0-1, then weighted. Weights sum to 100.
export const FREEZE_WEIGHTS = {
  heatComplaints30d: { weight: 35, cap: 30 },
  heatComplaintsSeason: { weight: 20, cap: 100 },
  openHeatViolations: { weight: 25, cap: 10 },
  repeatSeasons: { weight: 15, cap: 5 },
  litigations: { weight: 5, cap: 3 },
} as const;

export type FreezeInputs = { [K in keyof typeof FREEZE_WEIGHTS]: number };

export function freezeScore(inputs: FreezeInputs): { score: number; inputs: Record<string, number> } {
  let s = 0;
  for (const [k, { weight, cap }] of Object.entries(FREEZE_WEIGHTS)) {
    const v = inputs[k as keyof FreezeInputs] ?? 0;
    s += (Math.min(v, cap) / cap) * weight;
  }
  return { score: Math.round(s), inputs: { ...inputs } };
}
