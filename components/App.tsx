"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { AgentEvent, Complaint, Geo } from "@/lib/types";
import { initialRun, reducer } from "@/lib/client/state";
import { HttpError, geocodeAddress, loadJSON, postNearby, recordingStart, replay, runAgent, type Recorded } from "@/lib/client/stream";
import type { Candidate } from "@/lib/data/geomatch";
import Panel, { verdictWords } from "./Panel";
import AboutLink, { AboutSheet, openAbout } from "./About";
import MapKey from "./MapKey";
import { DisplayMenu, useDisplay } from "./Display";
import { LanguageProvider, rich, useSite } from "./I18n";
import { displayAddress } from "@/lib/address";

const Map = dynamic(() => import("./Map"), { ssr: false });

export default function App() {
  return (
    <LanguageProvider>
      <Site />
    </LanguageProvider>
  );
}

// For a heading that appears with a question: focus goes to it once, when it is added.
const focusHere = (el: HTMLElement | null) => el?.focus();

function Site() {
  const site = useSite();
  const { t, text, num, date, language } = site;
  const display = useDisplay();
  const [s, dispatch] = useReducer(reducer, undefined, initialRun);
  const [address, setAddress] = useState("");
  const [unit, setUnit] = useState("");
  const [indoor, setIndoor] = useState("");
  const [citywide, setCitywide] = useState<[number, number][] | null>(null);
  const [cityCount, setCityCount] = useState<number | null>(null);
  const [cityMeta, setCityMeta] = useState<{ count: number; windowDays: number; asOf: string; dataUpdatedAt?: string } | null>(null);
  // Public "address checks" count (lib/server/usage.ts). Shown only from 100 up; nothing while loading or on error.
  const [checked, setChecked] = useState<number | null>(null);
  const [nearby, setNearby] = useState<Complaint[]>([]);
  const [nearbyDown, setNearbyDown] = useState(false); // live run: the nearby complaints couldn't be loaded
  const [nearbyLoaded, setNearbyLoaded] = useState(false); // false until the answer is in, so "none yet" is never said as "0"
  const [demo, setDemo] = useState(false);
  // True while a recorded run is on screen (the demo link): labelled as recorded, never as live.
  const [replaying, setReplaying] = useState(false);
  const [recordedAt, setRecordedAt] = useState<number | undefined>(undefined);
  const [runUnit, setRunUnit] = useState("");
  const [needAddress, setNeedAddress] = useState(false);
  const [mapDown, setMapDown] = useState(false);
  const [lookup, setLookup] = useState<
    { state: "idle" | "checking" } | { state: "choose"; typed: string; candidates: Candidate[] } | { state: "message"; message: string; badAddress: boolean } // badAddress: the address is the problem, not the lookup
  >({ state: "idle" });
  const addressRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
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
    setNearbyLoaded(true);
  }, []);

  // Clear any report on screen (used when the chooser or a not-found message is shown instead of a run).
  const clearReport = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    runId.current++;
    dispatch({ type: "reset", running: false });
    setNearby([]);
    setNearbyDown(false);
    setNearbyLoaded(false);
    setReplaying(false);
  }, []);

  const start = useCallback(
    (addr?: string, bbl?: string) => {
      stopRef.current?.();
      const id = ++runId.current;
      dispatch({ type: "reset", running: true });
      setNearby([]);
      setNearbyDown(false);
      setNearbyLoaded(false);
      setRunUnit(unit.trim());
      const useReplay = demo;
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
      return setLookup({ state: "message", message: r.error, badAddress: r.badAddress });
    }
    const m = r.match;
    if (m.exact) {
      setLookup({ state: "idle" });
      return start(a);
    }
    clearReport();
    if (m.candidates.length && m.status === "ambiguous") return setLookup({ state: "choose", typed: a, candidates: m.candidates });
    setLookup({ state: "message", message: m.message ?? "We couldn't find that address in NYC. Check the spelling, and include the borough.", badAddress: true });
  }, [address, demo, start, clearReport]);

  // An address that needs correcting: back to its field. After the message is on the page, so it is read with the field.
  useEffect(() => {
    if (lookup.state === "message" && lookup.badAddress) addressRef.current?.focus();
  }, [lookup]);

  // The server re-checks the same typed address and runs only if this BBL is among its candidates.
  const choose = (typed: string, c: Candidate) => {
    submitRef.current?.focus(); // the chooser is about to go, and focus with it
    setAddress(c.label);
    setLookup({ state: "idle" });
    start(typed, c.bbl);
  };

  const day = (iso: string) => date(new Date(iso), { month: "short", day: "numeric", timeZone: "America/New_York" });
  const count = (n: React.ReactNode) => <b className="font-display text-[var(--red)]">{n}</b>;
  const started = s.running || s.steps.length > 0 || !!s.verdict || !!s.error;
  const busy = s.running || lookup.state === "checking";
  const box = "rounded-xl border border-[var(--edge)] bg-[var(--glass)] lg:rounded-none lg:border-0 lg:bg-transparent";

  // What a screen reader hears as a check goes on: that it started, the verdict, and that the report is complete.
  // Errors and "address not found" are alerts of their own.
  const said = lookup.state === "checking" || (s.running && !s.verdict)
    ? t("form.checking")
    : s.running && s.verdict
      ? verdictWords(s, replaying, recordedAt, site)
      : s.cutShort
        ? t("p.cut")
        : s.doneMs
          ? t("live.done")
          : "";

  // The map in words: its name, and what the marks on it add up to.
  const owned = started ? (s.building?.portfolio ?? []).filter((p) => p.lat != null && p.lng != null).length : 0;
  const mapName = s.geo ? t("map.near", { address: displayAddress(s.geo.label) }) : t("map.city");
  const mapSummary = started && s.geo
    ? [nearbyDown ? t("key.down") : nearbyLoaded ? t("key.near", { n: nearby.length }) : "", owned ? `${t("key.own")}: ${num(owned)}` : ""].filter(Boolean).join(". ")
    : cityCount != null ? `${t("key.city")}: ${num(cityCount)}` : "";

  return (
    <div
      className={`relative flex min-h-dvh w-full flex-col bg-[var(--bg)] text-[var(--ink)] lg:block lg:h-dvh lg:overflow-hidden ${started ? "nh-results" : ""}`}
    >
      <div role="status" className="sr-only">{said}</div>

      {/* top bar */}
      <header className="z-20 bg-[var(--bg)] px-4 pb-3 pt-3 lg:absolute lg:inset-x-0 lg:top-0 lg:bg-transparent lg:bg-gradient-to-b lg:from-[#0b1320f2] lg:via-[#0b1320b0] lg:to-transparent lg:px-5 lg:pb-8 lg:pt-4">
        <div className="relative flex flex-wrap items-center gap-2 min-[360px]:gap-3">
          {/* A plain link on purpose: loading the page again clears the report. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/" className="font-display mr-auto max-lg:order-[-3] text-[1.1875rem] leading-none min-[360px]:text-[1.5rem] lg:mr-2">
            No Heat <span className="text-[var(--red)]">NYC</span>
          </a>
          {/* Site language and display settings. Outside the address form, and before it: they change the site, not the check. */}
          <DisplayMenu className="max-lg:order-[-2]" />
          <form
            className="w-full lg:w-auto lg:min-w-[320px] lg:flex-1"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (busy) return;
              if (address.trim() || demo) {
                setNeedAddress(false);
                submit();
              } else {
                setNeedAddress(true);
                addressRef.current?.focus();
              }
            }}
          >
            <div className="flex w-full flex-col gap-2 lg:flex-row lg:gap-0 lg:overflow-hidden lg:rounded-xl lg:border lg:border-[var(--edge)] lg:bg-[var(--glass)] lg:shadow-lg lg:backdrop-blur">
              <div className={`flex min-w-0 flex-1 ${box}`}>
                <svg viewBox="0 0 20 20" className="ml-3 h-5 w-5 shrink-0 self-center text-[var(--mute)]" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <circle cx="9" cy="9" r="6" />
                  <path d="M14 14l4 4" />
                </svg>
                <label className="nh-field min-w-0 flex-1">
                  <span className="nh-label">{t("form.address.label")}</span>
                  <input
                    ref={addressRef}
                    value={address}
                    onChange={(e) => {
                      setAddress(e.target.value);
                      if (needAddress) setNeedAddress(false);
                      if (lookup.state === "message" || lookup.state === "choose") setLookup({ state: "idle" });
                    }}
                    placeholder="2265 Olinville Ave, Bronx"
                    aria-invalid={needAddress || (lookup.state === "message" && lookup.badAddress) || undefined}
                    aria-describedby={needAddress ? "need-address" : lookup.state === "message" ? "address-message" : undefined}
                    autoComplete="street-address"
                    enterKeyHint="search"
                    className="nh-inset text-[1rem] lg:text-[0.9375rem]"
                  />
                </label>
              </div>
              <div className={`flex min-h-12 lg:contents ${box}`}>
                {/* The short words are drawn; the full ones are for screen readers. */}
                <label className="nh-field min-w-0 flex-1 text-[1rem] lg:w-[5rem] lg:flex-none lg:border-l lg:border-[var(--edge)] lg:text-[0.875rem]">
                  <span className="nh-label">{t("form.unit.placeholder")}</span>
                  <span className="sr-only"> {t("form.unit.label")}</span>
                  <input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder=" " autoComplete="address-line2" className="nh-inset" />
                </label>
                <label className="nh-field min-w-0 flex-1 border-l border-[var(--edge)] text-[1rem] lg:w-[6.5rem] lg:flex-none lg:text-[0.875rem]">
                  <span className="nh-label">{t("form.indoor.placeholder")}</span>
                  <span className="sr-only"> {t("form.indoor.label")}</span>
                  <input value={indoor} onChange={(e) => setIndoor(e.target.value.replace(/[^\d.]/g, ""))} placeholder=" " inputMode="decimal" className="nh-inset" />
                </label>
              </div>
              <button
                type="submit"
                ref={submitRef}
                aria-disabled={busy}
                className="min-h-12 w-full whitespace-nowrap rounded-xl nh-on-red bg-[var(--red-solid)] px-5 text-[1rem] font-semibold text-white transition hover:brightness-110 aria-disabled:cursor-default aria-disabled:bg-[#24364f] lg:min-h-0 lg:w-auto lg:rounded-none lg:text-[0.9375rem]"
              >
                {busy ? t("form.checking") : t("form.submit")}
              </button>
            </div>
          </form>
          {/* After the form fields in the document (and in tab order); on a phone it is drawn next to the wordmark. */}
          <button
            type="button"
            onClick={() => openAbout()}
            className="nh-how inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--edge)] bg-[var(--glass)] px-3 text-[0.8125rem] text-[var(--ice)] hover:border-[var(--ice)] max-lg:order-[-1] lg:min-h-10"
          >
            <span aria-hidden="true" className="flex h-4 w-4 items-center justify-center rounded-full border border-current text-[0.75rem] font-bold leading-none">?</span>
            <span className="max-sm:sr-only lg:max-xl:sr-only">{t("how")}</span>
          </button>
          {needAddress && (
            <p id="need-address" role="alert" className="nh-in w-full text-[0.875rem] font-semibold text-[#ffb3ab] lg:-mt-1">
              {t("form.needAddress")}
            </p>
          )}
          {lookup.state === "message" && (
            <p id="address-message" role="alert" className="nh-in w-full text-[0.875rem] font-semibold text-[#ffb3ab] lg:-mt-1">
              {text(lookup.message)}
            </p>
          )}
        </div>
        {lookup.state === "choose" && (
          <div role="group" aria-labelledby="choose-title" className="nh-in mt-3 rounded-xl border border-[var(--line)] bg-[var(--glass)] p-3 shadow-lg backdrop-blur lg:ml-[150px] lg:max-w-[560px]">
            <h2 id="choose-title" ref={focusHere} tabIndex={-1} className="mb-2 text-[0.9375rem] font-semibold">{t("choose.title")}</h2>
            <div className="flex flex-col gap-2">
              {lookup.candidates.map((c) => (
                <button
                  key={c.bbl}
                  type="button"
                  onClick={() => choose(lookup.typed, c)}
                  className="min-h-12 rounded-lg border border-[var(--edge)] bg-[var(--card)] px-3 py-2 text-left text-[0.9375rem] hover:border-[var(--ice)]"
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
                className="min-h-12 rounded-lg px-3 py-2 text-left text-[0.875rem] text-[var(--ice)] underline underline-offset-2"
              >
                {t("choose.none")}
              </button>
            </div>
          </div>
        )}
      </header>

      <main className={`flex flex-col lg:block ${started && !display.map ? "" : "flex-1"}`}>
      {started && <h1 className="sr-only">No Heat NYC</h1>}
      {mapDown && !display.map && (
        <p
          role="status"
          className="z-20 mx-4 mb-2 rounded-lg border border-[var(--line)] bg-[var(--glass)] px-3 py-2 text-[0.8125rem] text-[var(--mute)] lg:absolute lg:left-6 lg:top-[calc(var(--head)+1rem)] lg:mx-0 lg:max-w-sm"
        >
          {t("map.down")}
        </p>
      )}

      <div
        className={`relative lg:absolute lg:inset-0 ${
          started ? (display.map ? "hidden" : "h-[38dvh] shrink-0 lg:h-auto") : "flex flex-1 flex-col justify-end lg:block"
        }`}
      >
        {!display.map && <>
        <Map name={mapName} describedBy="map-summary" reduceMotion={display.motion} buttons={display.buttons} started={started} citywide={citywide} nearby={nearby} target={s.geo} portfolio={s.building?.portfolio} hideCitywide={nearbyDown} onUnavailable={() => setMapDown(true)} />
        <p id="map-summary" className="sr-only">{mapSummary}</p>
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_55%,#0b1320cc_100%)]" />
        {!mapDown && (
          <MapKey
            started={started}
            citywide={!nearbyDown && !!citywide?.length}
            nearby={started && !!s.geo && !nearbyDown ? nearby.length : 0}
            nearbyDown={started && !!s.geo && nearbyDown}
            portfolio={owned}
          />
        )}
        </>}

        {/* citywide counter / intro */}
        {!started && (
          <div className="nh-hero nh-in relative z-10 bg-[radial-gradient(ellipse_at_bottom_left,#0b1320f0_30%,transparent_70%)] px-5 pb-4 pt-8 lg:absolute lg:bottom-0 lg:left-0 lg:max-w-[640px] lg:pb-8 lg:pl-6 lg:pr-24 lg:pt-24">
            <h1 className="font-display text-[1.875rem] leading-[1.02] drop-shadow-lg min-[370px]:text-[2.125rem] lg:text-[2.75rem]">
              {rich(t("hero.title"))}
            </h1>
            <p className="mt-3 text-[0.9375rem] text-[var(--ink)] lg:text-[1rem]">
              {t("hero.text")}
            </p>
            {(cityMeta || cityCount != null) && (
              <div className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[var(--glass)] px-4 py-2.5 text-[0.9375rem] backdrop-blur">
                <span aria-hidden="true" className="relative flex h-2.5 w-2.5 shrink-0">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full [animation-iteration-count:4] bg-[var(--red)] opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--red)]" />
                </span>
                {cityMeta ? (
                  <span>
                    {rich(t("count.dated", { n: num(cityMeta.count), days: cityMeta.windowDays, date: day(cityMeta.asOf) }), { b: count })}
                    {cityMeta.dataUpdatedAt && (
                      <span className="text-[0.8125rem] text-[var(--mute)]"> · {t("count.updated", { date: day(cityMeta.dataUpdatedAt) })}</span>
                    )}
                  </span>
                ) : (
                  <span>
                    {rich(t("count.recent", { n: num(cityCount!) }), { b: count })}
                  </span>
                )}
              </div>
            )}
            {/* On a phone the landing key sits here, under the counter, instead of over the map behind the headline. */}
            {!mapDown && !display.map && !nearbyDown && !!citywide?.length && <MapKey inline started={false} citywide nearby={0} nearbyDown={false} portfolio={0} />}
            <div className="mt-1 lg:mt-3">
              <AboutLink />
              {/* Inline in the same line box at a smaller size, so the row keeps its height; never wraps, and left out
                  on the narrowest phones where it might. */}
              {checked != null && (
                <span className="nh-in ml-2 hidden whitespace-nowrap text-[0.8125rem] text-[var(--mute)] min-[360px]:inline">
                  · {t("count.checks", { n: num(checked) })}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* side panel */}
      {started && (
        <section
          aria-label={t("live.report")}
          className={`nh-scroll relative z-10 px-4 pb-6 pt-4 lg:absolute lg:bottom-4 lg:right-4 lg:top-[var(--head)] lg:overflow-y-auto lg:px-0 lg:pb-0 lg:pt-0 ${display.map ? "lg:left-4 lg:mx-auto lg:max-w-[46rem]" : "lg:w-[27.5rem]"}`}
        >
          <Panel s={s} unit={runUnit} demo={replaying} recordedAt={recordedAt} />
        </section>
      )}
      </main>

      <AboutSheet />
    </div>
  );
}
