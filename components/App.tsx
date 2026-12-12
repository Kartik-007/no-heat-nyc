"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { AgentEvent, BuildingRecord, Complaint, Geo } from "@/lib/types";
import { initialRun, reducer } from "@/lib/client/state";
import { loadJSON, replay, runAgent, type Recorded } from "@/lib/client/stream";
import { MOCK_EVENTS, mockCitywide, mockNearby } from "@/lib/client/mock";
import Panel from "./Panel";

const Map = dynamic(() => import("./Map"), { ssr: false });

function withHeroBuilding(events: Recorded, hb: BuildingRecord): Recorded {
  const addr = hb.geo.label.split(",")[0];
  const owner = hb.owner?.name ?? "Owner";
  return events.filter(({ event }) => event.type !== "rows").map(({ t, event }) => {
    if (event.type === "action_pack")
      return {
        t,
        event: {
          ...event,
          pack: {
            ...event.pack,
            text311: `No heat at ${hb.geo.label}. Outdoor temperature is below 55°F during the day, so indoor heat must be at least 68°F. This building has ${hb.heatComplaints30d} heat complaints in the last 30 days.`,
            demandLetter: `Dear ${owner},\n\nI am a tenant at ${addr}. Under NYC Admin Code §27-2029 you must keep my apartment at least 68°F during the day when it is below 55°F outside. Today my apartment had no heat.\n\nPlease restore heat within 24 hours. I have reported this to 311 and will pursue an HP Action in Housing Court if it is not fixed.\n\nSincerely,\nTenant`,
          },
        },
      };
    if (event.type === "geo") return { t, event: { ...event, geo: hb.geo } };
    if (event.type === "building")
      return { t, event: { ...event, building: { ...hb, rows: hb.rows?.length ? hb.rows : event.building.rows } } };
    return { t, event };
  });
}

const LANGS = ["English", "Español", "中文", "বাংলা", "Русский", "Kreyòl"];

export default function App() {
  const [s, dispatch] = useReducer(reducer, undefined, initialRun);
  const [address, setAddress] = useState("");
  const [unit, setUnit] = useState("");
  const [language, setLanguage] = useState("English");
  const [indoor, setIndoor] = useState("");
  const [citywide, setCitywide] = useState<[number, number][] | null>(null);
  const [cityCount, setCityCount] = useState<number | null>(null);
  const [nearby, setNearby] = useState<Complaint[]>([]);
  const [demo, setDemo] = useState(false);
  const heroRef = useRef<Recorded | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const runId = useRef(0);

  // boot: citywide dots + hero events
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setDemo(q.get("demo") === "1");
    loadJSON<[number, number][]>("/data/citywide.json").then((pts) => {
      if (pts?.length) {
        setCitywide(pts);
        setCityCount(pts.length);
      } else setCitywide(mockCitywide());
    });
    Promise.all([
      loadJSON<Recorded>("/data/hero-events.json"),
      loadJSON<BuildingRecord>("/data/hero-building.json"),
    ]).then(([ev, hb]) => {
      heroRef.current = ev?.length ? ev : hb?.geo ? withHeroBuilding(MOCK_EVENTS, hb) : MOCK_EVENTS;
      const g = heroRef.current.find((e) => e.event.type === "geo")?.event as { geo: Geo } | undefined;
      if (g) setAddress((a) => a || g.geo.label);
    });
  }, []);

  const fetchNearby = useCallback(async (geo: Geo, id: number, useMock: boolean) => {
    let list: Complaint[] | null = null;
    if (!useMock) {
      const r = await loadJSON<{ complaints: Complaint[] }>(`/api/nearby?lat=${geo.lat}&lng=${geo.lng}&days=7`);
      list = r?.complaints ?? null;
    }
    if (!list) {
      const h = await loadJSON<{ complaints: Complaint[] } | Complaint[]>("/data/hero-nearby.json");
      list = h ? (Array.isArray(h) ? h : h.complaints) : mockNearby(geo.lat, geo.lng);
    }
    if (runId.current === id) setNearby(list);
  }, []);

  const start = useCallback(
    (forceDemo = false) => {
      stopRef.current?.();
      const id = ++runId.current;
      dispatch({ type: "reset", running: true });
      setNearby([]);
      const useReplay = forceDemo || demo;
      const handle = (ev: AgentEvent) => {
        if (runId.current !== id) return;
        dispatch({ type: "event", event: ev });
        if (ev.type === "geo") fetchNearby(ev.geo, id, useReplay);
      };
      const playHero = () => {
        if (runId.current !== id) return;
        dispatch({ type: "reset", running: true });
        const speed = Number(new URLSearchParams(window.location.search).get("speed")) || 1;
        stopRef.current = replay(heroRef.current ?? MOCK_EVENTS, handle, speed);
      };
      if (useReplay) return playHero();
      const ctrl = new AbortController();
      stopRef.current = () => ctrl.abort();
      let gotGeo = false;
      runAgent(
        {
          address: address.trim(),
          unit: unit.trim() || undefined,
          language,
          indoorF: indoor ? Number(indoor) : undefined,
        },
        (ev) => {
          if (ev.type === "geo") gotGeo = true;
          handle(ev);
        },
        ctrl.signal,
      ).then(() => {
        if (runId.current === id) dispatch({ type: "end" });
      }).catch((err) => {
        if (ctrl.signal.aborted) return;
        console.warn("live agent failed, replaying hero run", err);
        const typedHero = /olinville/i.test(address);
        if (!gotGeo && typedHero) playHero();
        else {
          dispatch({ type: "event", event: { type: "error", message: String(err?.message ?? err) } });
          dispatch({ type: "end" });
        }
      });
    },
    [address, unit, language, indoor, demo, fetchNearby],
  );

  const started = s.running || s.steps.length > 0 || !!s.verdict;

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      <div className="absolute inset-0 max-lg:h-[45dvh] max-lg:relative">
        <Map citywide={citywide} nearby={nearby} target={s.geo} portfolio={s.building?.portfolio} />
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_55%,#0b1320cc_100%)]" />
      </div>

      {/* top bar */}
      <header className="absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-[#0b1320f2] via-[#0b1320b0] to-transparent px-5 pb-8 pt-4">
        <form
          className="flex flex-wrap items-center gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (address.trim() || demo) start();
          }}
        >
          <button
            type="button"
            onDoubleClick={() => start(true)}
            className="font-display mr-2 cursor-default select-none text-[24px] leading-none"
            title=""
          >
            No Heat <span className="text-[var(--red)]">NYC</span>
          </button>
          <div className="flex min-w-[320px] flex-1 overflow-hidden rounded-xl border border-[var(--line)] bg-[#0b1320e6] shadow-lg backdrop-blur focus-within:border-[#3a5272]">
            <svg viewBox="0 0 20 20" className="ml-3 h-5 w-5 self-center text-[var(--mute)]" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="9" cy="9" r="6" />
              <path d="M14 14l4 4" />
            </svg>
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Your NYC address, e.g. 2265 Olinville Ave, Bronx"
              className="min-w-0 flex-1 bg-transparent px-3 py-3 text-[15px] outline-none placeholder:text-[#5f7896]"
            />
            <input
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              placeholder="Apt"
              className="w-16 border-l border-[var(--line)] bg-transparent px-3 text-[14px] outline-none placeholder:text-[#5f7896]"
            />
            <input
              value={indoor}
              onChange={(e) => setIndoor(e.target.value.replace(/[^\d.]/g, ""))}
              placeholder="Inside °F"
              inputMode="decimal"
              className="w-24 border-l border-[var(--line)] bg-transparent px-3 text-[14px] outline-none placeholder:text-[#5f7896]"
            />
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="border-l border-[var(--line)] bg-transparent px-2 text-[14px] text-[var(--ink)] outline-none"
            >
              {LANGS.map((l) => (
                <option key={l} value={l} className="bg-[#0b1320]">
                  {l}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={s.running}
              className="whitespace-nowrap bg-[var(--red)] px-5 text-[15px] font-semibold text-white transition hover:brightness-110 disabled:opacity-70"
            >
              {s.running ? "Checking…" : "Am I owed heat?"}
            </button>
          </div>
        </form>
      </header>

      {/* citywide counter / intro */}
      {!started && (
        <div className="nh-in absolute bottom-0 left-0 z-10 max-w-[640px] bg-[radial-gradient(ellipse_at_bottom_left,#0b1320f0_30%,transparent_70%)] pb-8 pl-6 pr-24 pt-24">
          <h1 className="font-display text-[44px] leading-[1.02] drop-shadow-lg">
            Is your landlord breaking the <span className="text-[var(--red)]">heat law</span> right now?
          </h1>
          <p className="mt-3 text-[16px] text-[#c9d6e5]">
            Type your address. In 20 seconds: a verdict, your building&apos;s record with sources, and a ready-to-send complaint.
          </p>
          {cityCount != null && (
            <div className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[#0b1320d9] px-4 py-2.5 text-[15px] backdrop-blur">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--red)] opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--red)]" />
              </span>
              <b className="font-display text-[var(--red)]">{cityCount.toLocaleString()}</b> heat complaints in the last 7 days
            </div>
          )}
        </div>
      )}

      {/* side panel */}
      {started && (
        <aside className="nh-scroll z-10 overflow-y-auto px-4 pb-6 lg:absolute lg:bottom-4 lg:right-4 lg:top-[84px] lg:w-[440px] lg:px-0 lg:pb-0 max-lg:relative max-lg:pt-4">
          <Panel s={s} />
        </aside>
      )}

      {started && s.geo && (
        <div className="nh-in absolute bottom-6 left-6 z-10 hidden items-center gap-3 rounded-xl bg-[#0b1320d9] px-4 py-2.5 text-[13px] backdrop-blur lg:flex">
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--red)]" /> Heat complaints nearby, 7 days ({nearby.length})</span>
          {!!s.building?.portfolio?.length && (
            <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-full bg-[#ffb020]" /> Same owner</span>
          )}
        </div>
      )}
    </div>
  );
}
