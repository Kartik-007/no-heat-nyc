// Notice texts shared by the server (lib/agent/run.ts) and the client (components/Panel.tsx). No server imports here.

/** The pause switch is on: a provider refused us (credits, billing, key, rate limit). Does not blame demand. */
export const WEB_RESEARCH_PAUSED_TEXT = "Live web research is paused right now. City records and your action pack still work.";

const STILL_WORK = "City records and your action pack still work.";
const TEMPLATE_RE = /^Showing the standard action pack( in English)?\.$/;

/**
 * One notice instead of two: when the web section says research is paused (or down) and the pack is the standard one,
 * the web notice says both and the pack's own notice is not shown. Works on recorded text too (render time).
 */
export function mergeNotices(web?: string, pack?: string): { web?: string; pack?: string } {
  const m = pack ? TEMPLATE_RE.exec(pack) : null;
  if (!web || !m || !web.endsWith(STILL_WORK)) return { web, pack };
  const tail = `City records still work, and the action pack below is the standard one${m[1] ? ", in English" : ""}.`;
  return { web: web.slice(0, -STILL_WORK.length) + tail, pack: undefined };
}
