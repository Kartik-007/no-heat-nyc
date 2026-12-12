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

export type LaneState = {
  status: "idle" | "start" | "progress" | "done" | "error";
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
  image?: { url: string; sourceUrl?: string };
  warm?: WarmPlace;
  ownerProfile?: OwnerProfile;
  pack?: ActionPack;
  doneMs?: number;
  error?: string;
};

export const LANES: { id: LaneId; label: string }[] = [
  { id: "dossier", label: "Landlord dossier" },
  { id: "news", label: "Recent news" },
  { id: "tenants", label: "Tenant voices" },
  { id: "warm", label: "Warm place tonight" },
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

export type Action = { type: "reset"; running?: boolean } | { type: "end" } | { type: "event"; event: AgentEvent };

export function reducer(s: RunState, a: Action): RunState {
  if (a.type === "reset") return { ...initialRun(), running: a.running ?? false };
  if (a.type === "end") return s.running ? { ...s, running: false } : s;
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
            doneAt: e.status === "done" ? now : prev.doneAt,
          },
        },
      };
    }
    case "rows": {
      const ids = new Set(e.rows.map((r) => r.id));
      return { ...s, webRows: [...s.webRows.filter((r) => !ids.has(r.id)), ...e.rows] };
    }
    case "image":
      return { ...s, image: { url: e.url, sourceUrl: e.sourceUrl } };
    case "owner_profile":
      return { ...s, ownerProfile: e.profile };
    case "warm_place":
      return { ...s, warm: e.place };
    case "action_pack":
      return { ...s, pack: e.pack, warm: s.warm ?? e.pack.warmPlace };
    case "done":
      return { ...s, running: false, doneMs: e.ms };
    case "error":
      // errors can be non-fatal; the stream ends on "done" (or the reader closing)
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
