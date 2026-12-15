import type {
  ActionPack,
  AgentEvent,
  BuildingRecord,
  Geo,
  HeatVerdict,
  LaneId,
  OwnerProfile,
  ReportRow,
  WarmPlace,
  Weather,
} from "@/lib/types";
import { mergeNotices } from "@/lib/notices";

/** One notice instead of two: the web notice says the pack is the standard one, and the pack doesn't repeat it. */
function withNotices(s: RunState): RunState {
  const m = mergeNotices(s.webNoticeRaw, s.packNoticeRaw);
  return { ...s, webNotice: m.web, ...(s.pack ? { pack: { ...s.pack, notice: m.pack } } : {}) };
}

export type LaneState = {
  status: "idle" | "start" | "progress" | "done" | "error" | "unfinished"; // unfinished: the run ended while it was running
  message?: string;
  sources?: number;
  doneAt?: number;
};

export type RunState = {
  running: boolean;
  steps: { label: string; tool?: string; at: number }[];
  geo?: Geo;
  weather?: Weather;
  verdict?: HeatVerdict;
  explanation?: string;
  building?: BuildingRecord;
  lanes: Record<LaneId, LaneState>;
  webRows: ReportRow[];
  webNotice?: string; // e.g. live web research paused for today (merged with the pack's notice, see withNotices)
  webNoticeRaw?: string; // the notice as the server sent it
  packNoticeRaw?: string; // the pack's notice as the server sent it
  webRowsSeen?: boolean; // a rows event has arrived (possibly empty)
  webErrors?: string[]; // web fact-check failures, shown in the web section
  cutShort?: boolean; // the stream ended without "done": what is on screen is partial
  image?: { url: string; sourceUrl?: string };
  warm?: WarmPlace;
  ownerProfile?: OwnerProfile;
  pack?: ActionPack;
  doneMs?: number;
  error?: string;
};

export const LANES: { id: LaneId; label: string }[] = [
  { id: "dossier", label: "Landlord research" },
  { id: "news", label: "Recent news" },
  { id: "tenants", label: "Tenant voices" },
  { id: "warm", label: "Nearest drop-in center" },
  { id: "entity", label: "Owner identity" },
];

export const initialRun = (): RunState => ({
  running: false,
  steps: [],
  lanes: {
    dossier: { status: "idle" },
    news: { status: "idle" },
    tenants: { status: "idle" },
    warm: { status: "idle" },
    entity: { status: "idle" },
  },
  webRows: [],
});

/** Lanes still searching when the run ends are shown as "didn't finish", never as a spinner. */
function finishLanes(lanes: Record<LaneId, LaneState>): Record<LaneId, LaneState> {
  const out = { ...lanes };
  for (const id of Object.keys(out) as LaneId[]) if (out[id].status === "start" || out[id].status === "progress") out[id] = { ...out[id], status: "unfinished" };
  return out;
}

export type Action = { type: "reset"; running?: boolean } | { type: "end" } | { type: "event"; event: AgentEvent };

export function reducer(s: RunState, a: Action): RunState {
  if (a.type === "reset") return { ...initialRun(), running: a.running ?? false };
  // The stream ended without "done" (cut or failed): stop every spinner and say the result is partial.
  if (a.type === "end") return s.running ? { ...s, running: false, lanes: finishLanes(s.lanes), cutShort: s.steps.length > 0 } : s;
  const e = a.event;
  const now = Date.now();
  switch (e.type) {
    case "step":
      return { ...s, steps: [...s.steps, { label: e.label, tool: e.tool, at: now }] };
    case "geo":
      return { ...s, geo: e.geo };
    case "weather":
      return { ...s, weather: e.weather };
    case "verdict":
      return { ...s, verdict: e.verdict, explanation: e.explanation ?? s.explanation };
    case "building":
      return { ...s, building: e.building };
    case "lane": {
      const prev = s.lanes[e.lane] ?? { status: "idle" };
      return {
        ...s,
        lanes: {
          ...s.lanes,
          [e.lane]: {
            status: e.status,
            message: e.message ?? prev.message,
            sources: e.sources ?? prev.sources,
            doneAt: e.status === "done" ? (e.foundAt && !Number.isNaN(Date.parse(e.foundAt)) ? Date.parse(e.foundAt) : now) : prev.doneAt,
          },
        },
      };
    }
    case "rows": {
      // Each rows event carries the full list (phase 2 re-sends phase 1's rows with the dossier's appended), and its
      // notice exactly: an event without one clears an earlier notice.
      return withNotices({ ...s, webRows: e.rows, webNoticeRaw: e.notice, webRowsSeen: true });
    }
    case "image":
      return { ...s, image: { url: e.url, sourceUrl: e.sourceUrl } };
    case "owner_profile":
      return { ...s, ownerProfile: e.profile };
    case "warm_place":
      return { ...s, warm: e.place };
    case "action_pack":
      return withNotices({ ...s, pack: e.pack, packNoticeRaw: e.pack.notice, warm: s.warm ?? e.pack.warmPlace });
    case "done":
      return { ...s, running: false, doneMs: e.ms, lanes: finishLanes(s.lanes) };
    case "error":
      // errors can be non-fatal; the stream ends on "done" (or the reader closing)
      if (e.scope === "web") return { ...s, webErrors: [...(s.webErrors ?? []), e.message] };
      return { ...s, error: e.message };
    default:
      return s;
  }
}

export function ago(iso?: string | number): string {
  if (!iso) return "";
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hr ago`;
  return `${Math.round(h / 24)} days ago`;
}
