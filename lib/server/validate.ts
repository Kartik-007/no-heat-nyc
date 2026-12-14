// Request validation for POST /api/agent. Runs before geocoding, so bad bodies never reach any external service.
import type { AgentRequest } from "../types";
import { LANGUAGES, isLanguage } from "../languages";

export const MAX_BODY_BYTES = 4096;

export type Validated = { ok: true; req: AgentRequest } | { ok: false; error: string };

export function validateAgentBody(body: unknown): Validated {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send a JSON object." };
  const b = body as Record<string, unknown>;
  if (typeof b.address !== "string") return { ok: false, error: "address must be a string." };
  const address = b.address.trim();
  if (address.length < 3 || address.length > 200) return { ok: false, error: "address must be 3 to 200 characters." };
  if (b.language !== undefined && !isLanguage(b.language)) return { ok: false, error: `language must be one of: ${LANGUAGES.join(", ")}.` };
  if (b.unit !== undefined && b.unit !== null && typeof b.unit !== "string" && typeof b.unit !== "number") return { ok: false, error: "unit must be a string." };
  let indoorF: number | undefined;
  if (b.indoorF !== undefined && b.indoorF !== null && b.indoorF !== "") {
    const n = typeof b.indoorF === "number" ? b.indoorF : typeof b.indoorF === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(b.indoorF) ? Number(b.indoorF) : NaN;
    if (!Number.isFinite(n)) return { ok: false, error: "indoorF must be a number." };
    indoorF = n;
  }
  if (b.bbl !== undefined && b.bbl !== null && !(typeof b.bbl === "string" && /^\d{10}$/.test(b.bbl))) return { ok: false, error: "bbl must be 10 digits." };
  // unit and indoorF are sanitised again in runAgent (sanitizeUnit / sanitizeIndoorF): bad values are dropped, not echoed.
  return {
    ok: true,
    req: {
      address,
      language: (b.language as string | undefined) ?? "English",
      unit: typeof b.unit === "string" || typeof b.unit === "number" ? String(b.unit) : undefined,
      indoorF,
      bbl: typeof b.bbl === "string" ? b.bbl : undefined,
    },
  };
}
