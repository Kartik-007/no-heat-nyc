"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { AgentEvent, Complaint, Geo } from "@/lib/types";
import { initialRun, reducer } from "@/lib/client/state";
import { HttpError, geocodeAddress, loadJSON, postNearby, recordingStart, replay, runAgent, type Recorded } from "@/lib/client/stream";
import { LANGUAGES } from "@/lib/languages";
import type { Candidate } from "@/lib/data/geomatch";
import Panel from "./Panel";
import AboutLink, { AboutSheet, openAbout } from "./About";
import MapKey from "./MapKey";
import { displayAddress } from "@/lib/address";

const Map = dynamic(() => import("./Map"), { ssr: false });

const LANGS = LANGUAGES;

export default function App() {
  const [s, dispatch] = useReducer(reducer, undefined, initialRun);
  const [address, setAddress] = useState("");
  const [unit, setUnit] = useState("");
  const [language, setLanguage] = useState("English");
  const [indoor, setIndoor] = useState("");
  const [citywide, setCitywide] = useState<[number, number][] | null>(null);
  const [cityCount, setCityCount] = useState<number | null>(null);
  const [cityMeta, setCityMeta] = useState<{ count: number; windowDays: number; asOf: string; dataUpdatedAt?: string } | null>(null);
  // Public "address checks" count (lib/server/usage.ts). Shown only from 100 up; nothing while loading or on error.
  const [checked, setChecked] = useState<number | null>(null);
  const [nearby, setNearby] = useState<Complaint[]>([]);
  const [nearbyDown, setNearbyDown] = useState(false); // live run: the nearby complaints couldn't be loaded
  const [demo, setDemo] = useState(false);
  // True while a recorded run is on screen (demo link, wordmark double-click): labelled as recorded, never as live.
  const [replaying, setReplaying] = useState(false);
  const [recordedAt, setRecordedAt] = useState<number | undefined>(undefined);
  const [runUnit, setRunUnit] = useState("");
  const [needAddress, setNeedAddress] = useState(false);
  const [mapDown, setMapDown] = useState(false);
  const [lookup, setLookup] = useState<
    { state: "idle" | "checking" } | { state: "choose"; typed: string; candidates: Candidate[] } | { state: "message"; message: string }
  >({ state: "idle" });
  const addressRef = useRef<HTMLInputElement>(null);
  // The recorded demo: undefined while loading, null if it couldn't be loaded (no invented fallback is shown).
  const heroRef = useRef<Recorded | null | undefined>(undefined);
  const heroLoad = useRef<Promise<Recorded | null> | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const runId = useRef(0);

  // boot: citywide dots + hero events
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setDemo(q.get("demo") === "1");
    // Citywide dots: the committed file is drawn at once (it is a static file, so it arrives fast), then replaced by the
    // fresh copy from /api/citywide, which is refreshed every few hours. The counter waits for the fresh copy, and uses
    // the committed meta file only if the route fails.
    type CityMeta = { count?: number; windowDays?: number; asOf?: string; dataUpdatedAt?: string };
    const applyMeta = (m: CityMeta | null) => {
      if (m && typeof m.count === "number" && typeof m.windowDays === "number" && m.asOf && !Number.isNaN(Date.parse(m.asOf)))
        setCityMeta({ count: m.count, windowDays: m.windowDays, asOf: m.asOf, dataUpdatedAt: m.dataUpdatedAt && !Number.isNaN(Date.parse(m.dataUpdatedAt)) ? m.dataUpdatedAt : undefined });
    };
    let fresh = false;
    const applyPoints = (pts: [number, number][] | null | undefined) => {
      if (pts?.length) {
        setCitywide(pts);
        setCityCount(pts.length);
      } else setCitywide((cur) => cur ?? []);
    };
    loadJSON<[number, number][]>("/data/citywide.json").then((pts) => {
      if (!fresh && pts?.length) applyPoints(pts);
    });
    loadJSON<CityMeta & { points?: [number, number][] }>("/api/citywide").then((c) => {
      if (c && Array.isArray(c.points) && c.points.length) {
        fresh = true;
        applyMeta(c);
        applyPoints(c.points);
        return;
      }
      loadJSON<CityMeta>("/data/citywide-meta.json").then(applyMeta);
    });
    heroLoad.current = loadJSON<Recorded>("/data/hero-events.json").then((ev) => {
      heroRef.current = ev?.length ? ev : null;
      const g = heroRef.current?.find((e) => e.event.type === "geo")?.event as { geo: Geo } | undefined;
      if (g && q.get("demo") === "1") setAddress((a) => a || displayAddress(g.geo.label));
      return heroRef.current;
    });
  }, []);

  // The "address checks" count, fetched once when the browser is idle after the first paint, so it never competes
  // with the map or a search. It sits on the About link's line and never wraps, so it can't move anything when it appears.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      loadJSON<{ addressChecks?: unknown }>("/api/count").then((r) => {
        const n = r?.addressChecks;
        if (!cancelled && typeof n === "number" && Number.isFinite(n) && n >= 100) setChecked(n);
      }).catch(() => undefined);
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(load, { timeout: 4000 });
      return () => { cancelled = true; w.cancelIdleCallback?.(id); };
    }
    const t = setTimeout(load, 1500);
    return () => { cancelled = true; clearTimeout(t); };
  }, []);

  // Live runs use only live data: if /api/nearby fails, no dots and the legend says so. The recorded dots are for the replay.
  const fetchNearby = useCallback(async (geo: Geo, id: number, replay: boolean) => {
    let list: Complaint[] | null = null;
    if (replay) {
      const h = await loadJSON<{ complaints: Complaint[] } | Complaint[]>("/data/hero-nearby.json");
      list = h ? (Array.isArray(h) ? h : h.complaints) : null;
    } else {
      list = await postNearby(geo.lat, geo.lng, 7);
    }
    if (runId.current !== id) return;
    setNearby(list ?? []);
    setNearbyDown(!list);
  }, []);

  // Clear any report on screen (used when the chooser or a not-found message is shown instead of a run).
  const clearReport = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    runId.current++;
    dispatch({ type: "reset", running: false });
    setNearby([]);
    setNearbyDown(false);
    setReplaying(false);
  }, []);

  const start = useCallback(
    (forceDemo = false, addr?: string, bbl?: string) => {
      stopRef.current?.();
      const id = ++runId.current;
      dispatch({ type: "reset", running: true });
      setNearby([]);
      setNearbyDown(false);
      setRunUnit(unit.trim());
      const useReplay = forceDemo || demo;
      setReplaying(useReplay);
      const handle = (ev: AgentEvent) => {
        if (runId.current !== id) return;
        dispatch({ type: "event", event: ev });
        if (ev.type === "geo") fetchNearby(ev.geo, id, useReplay);
      };
      const playHero = async () => {
        if (runId.current !== id) return;
        dispatch({ type: "reset", running: true });
        const speed = Number(new URLSearchParams(window.location.search).get("speed")) || 1;
        const events = heroRef.current !== undefined ? heroRef.current : await heroLoad.current;
        if (runId.current !== id) return;
        if (!events) {
          dispatch({ type: "event", event: { type: "error", message: "The demo recording couldn't be loaded." } });
          dispatch({ type: "end" });
          return;
        }
        setRecordedAt(recordingStart(events));
        stopRef.current = replay(events, handle, speed);
      };
      if (useReplay) return playHero();
      const ctrl = new AbortController();
      stopRef.current = () => ctrl.abort();
      const typed = (addr ?? address).trim();
      runAgent(
        {
          address: typed,
          unit: unit.trim() || undefined,
          language,
          indoorF: indoor && Number.isFinite(Number(indoor)) ? Number(indoor) : undefined,
          bbl,
        },
        handle,
        ctrl.signal,
      ).then(() => {
        if (runId.current === id) dispatch({ type: "end" });
      }).catch((err) => {
        if (ctrl.signal.aborted || runId.current !== id) return;
        // The server wants the person to pick the building: show the chooser instead of a report.
        const body = err instanceof HttpError ? (err.body as { candidates?: Candidate[] } | undefined) : undefined;
        if (err instanceof HttpError && err.status === 409 && body?.candidates?.length) {
          clearReport();
          setLookup({ state: "choose", typed, candidates: body.candidates });
          return;
        }
        // Any failure is shown as an error; a recording is never shown in place of a live result.
        dispatch({ type: "event", event: { type: "error", message: err instanceof HttpError ? err.message : "We couldn't reach the server. Check your connection and try again." } });
        dispatch({ type: "end" });
      });
    },
    [address, unit, language, indoor, demo, fetchNearby, clearReport],
  );

  // Geocode first: an exact match starts the run; anything else asks which building, or explains.
  const submit = useCallback(async () => {
    if (demo) return start();
    const a = address.trim();
    setLookup({ state: "checking" });
    const r = await geocodeAddress(a);
    if (!r.ok) {
      clearReport();
      return setLookup({ state: "message", message: r.error });
    }
    const m = r.match;
    if (m.exact) {
      setLookup({ state: "idle" });
      return start(false, a);
    }
    clearReport();
    if (m.candidates.length && m.status === "ambiguous") return setLookup({ state: "choose", typed: a, candidates: m.candidates });
    setLookup({ state: "message", message: m.message ?? "We couldn't find that address in NYC. Check the spelling, and include the borough." });
  }, [address, demo, start, clearReport]);

  // The server re-checks the same typed address and runs only if this BBL is among its candidates.
  const choose = (typed: string, c: Candidate) => {
    setAddress(c.label);
    setLookup({ state: "idle" });
    start(false, typed, c.bbl);
  };

  const started = s.running || s.steps.length > 0 || !!s.verdict || !!s.error;
  const box = "rounded-xl border border-[var(--line)] bg-[#0b1320e6] focus-within:border-[#3a5272] lg:rounded-none lg:border-0 lg:bg-transparent";

  return (
    <div
      className={`relative flex min-h-dvh w-full flex-col bg-[var(--bg)] text-[var(--ink)] lg:block lg:h-dvh lg:overflow-hidden ${started ? "nh-results" : ""}`}
    >
      {/* top bar */}
      <header className="z-20 bg-[var(--bg)] px-4 pb-3 pt-3 lg:absolute lg:inset-x-0 lg:top-0 lg:bg-transparent lg:bg-gradient-to-b lg:from-[#0b1320f2] lg:via-[#0b1320b0] lg:to-transparent lg:px-5 lg:pb-8 lg:pt-4">
        <form
          className="flex flex-wrap items-center gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (address.trim() || demo) {
              setNeedAddress(false);
              submit();
            } else {
              setNeedAddress(true);
              addressRef.current?.focus();
            }
          }}
        >
          <button
            type="button"
            onDoubleClick={() => start(true)}
            className="font-display mr-1 cursor-default select-none max-lg:order-[-2] text-[21px] leading-none min-[360px]:mr-2 min-[360px]:text-[24px]"
            title=""
          >
            No Heat <span className="text-[var(--red)]">NYC</span>
          </button>
          <div className="flex w-full flex-col gap-2 lg:w-auto lg:min-w-[320px] lg:flex-1 lg:flex-row lg:gap-0 lg:overflow-hidden lg:rounded-xl lg:border lg:border-[var(--line)] lg:bg-[#0b1320e6] lg:shadow-lg lg:backdrop-blur lg:focus-within:border-[#3a5272]">
            <div className={`flex min-w-0 flex-1 ${box}`}>
              <svg viewBox="0 0 20 20" className="ml-3 h-5 w-5 shrink-0 self-center text-[var(--mute)]" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="9" cy="9" r="6" />
                <path d="M14 14l4 4" />
              </svg>
              <input
                ref={addressRef}
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  if (needAddress) setNeedAddress(false);
                  if (lookup.state === "message" || lookup.state === "choose") setLookup({ state: "idle" });
                }}
                placeholder="Your NYC address, e.g. 2265 Olinville Ave, Bronx"
                aria-label="Your NYC street address"
                aria-invalid={needAddress || undefined}
                aria-describedby={needAddress ? "need-address" : undefined}
                autoComplete="street-address"
                enterKeyHint="search"
                className="min-h-11 min-w-0 flex-1 bg-transparent px-3 py-3 text-[16px] outline-none placeholder:text-[#5f7896] lg:min-h-0 lg:text-[15px]"
              />
            </div>
            <div className={`flex min-h-12 lg:contents ${box}`}>
              <input
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="Apt"
                aria-label="Apartment number (optional)"
                autoComplete="address-line2"
                className="min-w-0 flex-1 bg-transparent px-3 text-[16px] outline-none placeholder:text-[#5f7896] lg:w-16 lg:flex-none lg:border-l lg:border-[var(--line)] lg:text-[14px]"
              />
              <input
                value={indoor}
                onChange={(e) => setIndoor(e.target.value.replace(/[^\d.]/g, ""))}
                placeholder="Inside °F"
                inputMode="decimal"
                aria-label="Temperature inside your apartment, °F (optional)"
                className="min-w-0 flex-1 border-l border-[var(--line)] bg-transparent px-3 text-[16px] outline-none placeholder:text-[#5f7896] lg:w-24 lg:flex-none lg:text-[14px]"
              />
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                aria-label="Language for your complaint and letter"
                className="min-w-0 flex-1 border-l border-[var(--line)] bg-transparent px-2 text-[16px] text-[var(--ink)] outline-none lg:flex-none lg:text-[14px]"
              >
                {LANGS.map((l) => (
                  <option key={l} value={l} className="bg-[#0b1320]">
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={s.running || lookup.state === "checking"}
              className="min-h-12 w-full whitespace-nowrap rounded-xl bg-[var(--red)] px-5 text-[16px] font-semibold text-white transition hover:brightness-110 disabled:opacity-70 lg:min-h-0 lg:w-auto lg:rounded-none lg:text-[15px]"
            >
              {s.running || lookup.state === "checking" ? "Checking…" : "Am I owed heat?"}
            </button>
          </div>
          {/* After the form fields in the document (and in tab order); on a phone it is drawn next to the wordmark. */}
          <button
            type="button"
            onClick={() => openAbout()}
            className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[#0b1320e6] px-2.5 text-[13px] min-[360px]:px-3 text-[var(--ice)] hover:border-[#3a5272] max-lg:order-[-1] lg:ml-0 lg:min-h-10"
          >
            <span aria-hidden="true" className="hidden h-4 w-4 items-center justify-center rounded-full border border-current text-[10px] font-bold leading-none min-[360px]:flex">?</span>
            How this works
          </button>
          {needAddress && (
            <p id="need-address" role="alert" className="nh-in w-full text-[14px] font-semibold text-[#ffb3ab] lg:-mt-1">
              Enter your NYC address
            </p>
          )}
          {lookup.state === "message" && (
            <p role="alert" className="nh-in w-full text-[14px] font-semibold text-[#ffb3ab] lg:-mt-1">
              {lookup.message}
            </p>
          )}
        </form>
        {lookup.state === "choose" && (
          <div role="group" aria-labelledby="choose-title" className="nh-in mt-3 rounded-xl border border-[var(--line)] bg-[#0b1320f2] p-3 shadow-lg backdrop-blur lg:ml-[150px] lg:max-w-[560px]">
            <h2 id="choose-title" className="mb-2 text-[15px] font-semibold">Which building is yours?</h2>
            <div className="flex flex-col gap-2">
              {lookup.candidates.map((c) => (
                <button
                  key={c.bbl}
                  type="button"
                  onClick={() => choose(lookup.typed, c)}
                  className="min-h-12 rounded-lg border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-left text-[15px] hover:border-[#3a5272]"
                >
                  {c.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setLookup({ state: "idle" });
                  addressRef.current?.focus();
                  addressRef.current?.select();
                }}
                className="min-h-12 rounded-lg px-3 py-2 text-left text-[14px] text-[var(--ice)] hover:underline"
              >
                None of these, edit the address
              </button>
            </div>
          </div>
        )}
      </header>

      {mapDown && (
        <p
          role="status"
          className="z-20 mx-4 mb-2 rounded-lg border border-[var(--line)] bg-[#0b1320e6] px-3 py-2 text-[13px] text-[var(--mute)] lg:absolute lg:left-6 lg:top-[104px] lg:mx-0 lg:max-w-sm"
        >
          The map can&apos;t load on this device. Your results still work below.
        </p>
      )}

      <div
        className={`relative lg:absolute lg:inset-0 ${
          started ? "h-[38dvh] shrink-0 lg:h-auto" : "flex flex-1 flex-col justify-end lg:block"
        }`}
      >
        <Map citywide={citywide} nearby={nearby} target={s.geo} portfolio={s.building?.portfolio} hideCitywide={nearbyDown} onUnavailable={() => setMapDown(true)} />
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_55%,#0b1320cc_100%)]" />
        {!mapDown && (
          <MapKey
            started={started}
            citywide={!nearbyDown && !!citywide?.length}
            nearby={started && !!s.geo && !nearbyDown ? nearby.length : 0}
            nearbyDown={started && !!s.geo && nearbyDown}
            portfolio={started ? (s.building?.portfolio ?? []).filter((p) => p.lat != null && p.lng != null).length : 0}
          />
        )}


        {/* citywide counter / intro */}
        {!started && (
          <div className="nh-in relative z-10 bg-[radial-gradient(ellipse_at_bottom_left,#0b1320f0_30%,transparent_70%)] px-5 pb-4 pt-8 lg:absolute lg:bottom-0 lg:left-0 lg:max-w-[640px] lg:pb-8 lg:pl-6 lg:pr-24 lg:pt-24">
            <h1 className="font-display text-[30px] leading-[1.02] drop-shadow-lg min-[370px]:text-[34px] lg:text-[44px]">
              Is your landlord breaking the <span className="text-[var(--red)]">heat law</span> right now?
            </h1>
            <p className="mt-3 text-[15px] text-[#c9d6e5] lg:text-[16px]">
              Type your address. Get a verdict in about a second, then your building&apos;s record with sources and a ready-to-send complaint in under a minute.
            </p>
            {(cityMeta || cityCount != null) && (
              <div className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[#0b1320d9] px-4 py-2.5 text-[15px] backdrop-blur">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--red)] opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--red)]" />
                </span>
                {cityMeta ? (
                  <span>
                    <b className="font-display text-[var(--red)]">{cityMeta.count.toLocaleString()}</b> heat or hot water complaints to 311 in the {cityMeta.windowDays} days to{" "}
                    {new Date(cityMeta.asOf).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })}
                    {cityMeta.dataUpdatedAt && (
                      <span className="text-[13px] text-[var(--mute)]">
                        {" "}· city data updated{" "}
                        {new Date(cityMeta.dataUpdatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })}
                      </span>
                    )}
                  </span>
                ) : (
                  <span>
                    <b className="font-display text-[var(--red)]">{cityCount!.toLocaleString()}</b> recent heat or hot water complaints to 311
                  </span>
                )}
              </div>
            )}
            {/* On a phone the landing key sits here, under the counter, instead of over the map behind the headline. */}
            {!mapDown && !nearbyDown && !!citywide?.length && <MapKey inline started={false} citywide nearby={0} nearbyDown={false} portfolio={0} />}
            <div className="mt-1 lg:mt-3">
              <AboutLink />
              {/* Inline in the same line box at a smaller size, so the row keeps its height; never wraps, and left out
                  on the narrowest phones where it might. */}
              {checked != null && (
                <span className="nh-in ml-2 hidden whitespace-nowrap text-[13px] text-[var(--mute)] min-[360px]:inline">
                  · {checked.toLocaleString("en-US")} address checks
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* side panel */}
      {started && (
        <aside className="nh-scroll relative z-10 px-4 pb-6 pt-4 lg:absolute lg:bottom-4 lg:right-4 lg:top-[84px] lg:w-[440px] lg:overflow-y-auto lg:px-0 lg:pb-0 lg:pt-0">
          <Panel s={s} unit={runUnit} demo={replaying} recordedAt={recordedAt} />
        </aside>
      )}

      <AboutSheet />
    </div>
  );
}
