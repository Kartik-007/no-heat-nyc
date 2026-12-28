"use client";

import { useEffect, useRef, useState } from "react";
import type { Complaint, Geo, PortfolioBuilding } from "@/lib/types";
import type { MessageKey } from "@/lib/i18n/en";
import { useSite } from "./I18n";
import "mapbox-gl/dist/mapbox-gl.css";
import "maplibre-gl/dist/maplibre-gl.css";

type Props = {
  name: string; // what the map shows, for screen readers
  describedBy: string; // id of the text that sums up its marks
  reduceMotion: boolean; // jump to a place instead of flying there
  buttons: boolean; // show buttons that move and zoom the map, for people who can't drag or pinch
  started: boolean; // a report is on screen
  citywide: [number, number][] | null;
  nearby: Complaint[];
  target?: Geo;
  portfolio?: PortfolioBuilding[];
  onUnavailable?: () => void; // called when the map can't run here (no WebGL); the page shows its own notice
  hideCitywide?: boolean; // a run's nearby complaints failed to load: no red dots around the building at all
};

const TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
// Opening view, by viewport. Desktop keeps the original view. On phones and tablets the headline covers the lower
// part of the map, so the five boroughs are framed in the part above it: a bottom padding moves the map's visual
// center up, and a lower zoom and tilt keep the whole city in view.
const START_DESKTOP = { center: [-73.985, 40.79] as [number, number], zoom: 11.1, pitch: 55, bearing: -20, padding: { top: 0, bottom: 0, left: 0, right: 0 } };
// The view without padding (the map constructors don't take padding; it is set right after).
function startCamera(h = 0) {
  const { padding: _padding, ...v } = startView(h);
  void _padding;
  return v;
}
function startView(h = 0) {
  if (typeof window === "undefined") return START_DESKTOP;
  const w = window.innerWidth;
  if (w >= 1024) return START_DESKTOP;
  const pad = { top: 0, bottom: Math.round(h * 0.42), left: 0, right: 0 };
  const zoom = w >= 640 ? 9.9 : w < 360 ? 8.75 : 9.0;
  return { center: [-73.93, 40.69] as [number, number], zoom, pitch: w >= 640 ? 40 : 25, bearing: -12, padding: pad };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMap = any;
const E: Record<string, number> = TOKEN ? { "circle-emissive-strength": 1 } : {};

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });
const pt = (lng: number, lat: number, props: Record<string, unknown> = {}): GeoJSON.Feature => ({
  type: "Feature",
  properties: props,
  geometry: { type: "Point", coordinates: [lng, lat] },
});

function darkenLiberty(map: AnyMap) {
  const layers = map.getStyle()?.layers ?? [];
  for (const l of layers) {
    try {
      const id: string = l.id;
      if (l.type === "background") map.setPaintProperty(id, "background-color", "#0b1320");
      else if (l.type === "fill") {
        if (/water/.test(id)) map.setPaintProperty(id, "fill-color", "#060c16");
        else if (/park|grass|wood|landcover|landuse/.test(id)) map.setPaintProperty(id, "fill-color", "#0f1a2b");
        else if (/building/.test(id)) map.setPaintProperty(id, "fill-color", "#1b2a42");
        else map.setPaintProperty(id, "fill-color", "#0e1828");
        map.setPaintProperty(id, "fill-outline-color", "rgba(0,0,0,0)");
      } else if (l.type === "fill-extrusion") {
        map.setPaintProperty(id, "fill-extrusion-color", "#22324b");
        map.setPaintProperty(id, "fill-extrusion-opacity", 0.9);
      } else if (l.type === "line") {
        if (/water|river/.test(id)) map.setPaintProperty(id, "line-color", "#0a1424");
        else map.setPaintProperty(id, "line-color", "#1f3048");
      } else if (l.type === "symbol") {
        map.setPaintProperty(id, "text-color", "#7f93ad");
        map.setPaintProperty(id, "text-halo-color", "#0b1320");
        if (/poi|shield|highway-name|road_shield/.test(id)) map.setLayoutProperty(id, "visibility", "none");
        else map.setPaintProperty(id, "icon-opacity", 0.25);
      }
    } catch {
      /* layer may not support the property */
    }
  }
}

export default function Map({ name, describedBy, reduceMotion, buttons, started, citywide, nearby, target, portfolio, onUnavailable, hideCitywide }: Props) {
  const { t } = useSite();
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<AnyMap>(null);
  const libRef = useRef<AnyMap>(null);
  const readyRef = useRef(false);
  const markerRef = useRef<AnyMap>(null);
  const pending = useRef<(() => void)[]>([]);
  const [loading, setLoading] = useState(true);
  const unavailableRef = useRef(onUnavailable);
  useEffect(() => {
    unavailableRef.current = onUnavailable;
  }, [onUnavailable]);

  const whenReady = (fn: () => void) => {
    if (readyRef.current && mapRef.current) fn();
    else pending.current.push(fn);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const probe = document.createElement("canvas");
      if (!(probe.getContext("webgl2") || probe.getContext("webgl"))) {
        if (!cancelled) unavailableRef.current?.();
        return;
      }
      let map: AnyMap;
      if (TOKEN) {
        const mapboxgl = (await import("mapbox-gl")).default;
        if (cancelled || !el.current) return;
        mapboxgl.accessToken = TOKEN;
        libRef.current = mapboxgl;
        map = new mapboxgl.Map({
          container: el.current,
          style: "mapbox://styles/mapbox/standard",
          config: { basemap: { lightPreset: "night", showPointOfInterestLabels: false, showTransitLabels: false } },
          ...startCamera(el.current.clientHeight),
          antialias: true,
          attributionControl: false,
        });
        map.addControl(new mapboxgl.AttributionControl({ compact: true }), "bottom-right");
      } else {
        const mod: AnyMap = await import("maplibre-gl");
        const maplibregl = mod.default ?? mod;
        try {
          maplibregl.setWorkerUrl?.(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href);
        } catch {
          /* default worker resolution */
        }
        if (cancelled || !el.current) return;
        libRef.current = maplibregl;
        map = new maplibregl.Map({
          container: el.current,
          style: "https://tiles.openfreemap.org/styles/liberty",
          ...startCamera(el.current.clientHeight),
          attributionControl: false,
        });
        map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
      }
      mapRef.current = map;
      map.setPadding?.(startView(el.current?.clientHeight ?? 0).padding);
      setTimeout(() => {
        if (el.current) el.current.style.opacity = "1";
        if (!cancelled) setLoading(false);
      }, 3500);
      map.once("style.load", () => {
        performance.mark?.("nh-map-style");
        if (!TOKEN) darkenLiberty(map);
        if (el.current) el.current.style.opacity = "1";
        if (!cancelled) setLoading(false);
        addLayers();
      });
      // Dots are added as soon as the style is in (not after every tile has loaded), so they show with the first frame.
      const addLayers = () => {
          const slot = TOKEN ? { slot: "top" } : {};
          map.addSource("citywide", { type: "geojson", data: fc([]) });
          map.addSource("nearby", { type: "geojson", data: fc([]) });
          map.addSource("portfolio", { type: "geojson", data: fc([]) });
          map.addLayer({
            id: "citywide-glow", type: "circle", source: "citywide", ...slot,
            paint: {
              "circle-color": "#ff4a3d",
              "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 5, 14, 12, 17, 18],
              "circle-blur": 1,
              "circle-opacity": ["interpolate", ["linear"], ["zoom"], 10, 0.35, 15, 0.15],
              ...E,
            },
          });
          map.addLayer({
            id: "citywide-dot", type: "circle", source: "citywide", ...slot,
            paint: {
              "circle-color": "#ff6b5e",
              "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 1.4, 14, 3, 17, 5],
              "circle-opacity": 0.85,
              ...E,
            },
          });
          map.addLayer({
            id: "nearby-glow", type: "circle", source: "nearby", ...slot,
            paint: { "circle-color": "#ff4a3d", "circle-radius": 22, "circle-blur": 1, "circle-opacity": 0.5, ...E },
          });
          map.addLayer({
            id: "nearby-dot", type: "circle", source: "nearby", ...slot,
            paint: {
              "circle-color": "#ff4a3d", "circle-radius": 5, "circle-stroke-color": "#ffd2cc",
              "circle-stroke-width": 1, "circle-opacity": 0.95, ...E,
            },
          });
          map.addLayer({
            id: "portfolio-glow", type: "circle", source: "portfolio", ...slot,
            paint: { "circle-color": "#ffb020", "circle-radius": 30, "circle-blur": 1, "circle-opacity": 0.55, ...E },
          });
          map.addLayer({
            id: "portfolio-dot", type: "circle", source: "portfolio", ...slot,
            paint: {
              "circle-color": "#ffb020", "circle-radius": 7, "circle-stroke-color": "#fff",
              "circle-stroke-width": 2, ...E,
            },
          });
          readyRef.current = true;
          const q = pending.current;
          pending.current = [];
          q.forEach((f) => f());
      };
      map.on("load", () => {
        performance.mark?.("nh-map-load");
        if (!TOKEN) darkenLiberty(map);
        // Start the compact attribution collapsed (the "i" button still opens it) so it never covers copy.
        el.current?.querySelectorAll(".maplibregl-compact-show, .mapboxgl-compact-show").forEach((n) => n.classList.remove("maplibregl-compact-show", "mapboxgl-compact-show"));
      });
    })();
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      readyRef.current = false;
    };
  }, []);

  // The map's accessible name and description, in the site language.
  useEffect(() => {
    whenReady(() => {
      const canvas = mapRef.current.getCanvas();
      canvas?.setAttribute("aria-label", name);
      canvas?.setAttribute("aria-describedby", describedBy);
    });
  }, [name, describedBy]);

  const reduceRef = useRef(reduceMotion);
  useEffect(() => {
    reduceRef.current = reduceMotion;
  }, [reduceMotion]);
  // "essential": the map library doesn't check the device's motion setting itself; the Settings menu already has.
  const goTo = (camera: AnyMap) => {
    if (reduceRef.current) mapRef.current.jumpTo(camera);
    else mapRef.current.flyTo({ ...camera, essential: true });
  };

  const PAN = 140; // pixels per press
  const press: { key: MessageKey; d: string; go: (m: AnyMap, o: { duration: number }) => void }[] = [
    { key: "map.in", d: "M12 5v14M5 12h14", go: (m, o) => m.zoomIn(o) },
    { key: "map.move.up", d: "M12 19V5M6 11l6-6 6 6", go: (m, o) => m.panBy([0, -PAN], o) },
    { key: "map.out", d: "M5 12h14", go: (m, o) => m.zoomOut(o) },
    { key: "map.move.left", d: "M19 12H5M11 6l-6 6 6 6", go: (m, o) => m.panBy([-PAN, 0], o) },
    { key: "map.move.down", d: "M12 5v14M6 13l6 6 6-6", go: (m, o) => m.panBy([0, PAN], o) },
    { key: "map.move.right", d: "M5 12h14M13 6l6 6-6 6", go: (m, o) => m.panBy([PAN, 0], o) },
  ];

  // citywide dots
  useEffect(() => {
    if (!citywide) return;
    whenReady(() => {
      mapRef.current.getSource("citywide")?.setData(fc(citywide.map(([lng, lat]) => pt(lng, lat))));
      if (citywide.length) performance.mark?.("nh-dots");
    });
  }, [citywide]);

  // nearby
  useEffect(() => {
    whenReady(() => {
      mapRef.current.getSource("nearby")?.setData(fc(nearby.map((c) => pt(c.lng, c.lat, { id: c.id }))));
    });
  }, [nearby]);

  // portfolio
  useEffect(() => {
    whenReady(() => {
      const feats = (portfolio ?? [])
        .filter((p) => p.lat != null && p.lng != null)
        .map((p) => pt(p.lng!, p.lat!, { address: p.address }));
      mapRef.current.getSource("portfolio")?.setData(fc(feats));
    });
  }, [portfolio]);

  // Hide the citywide dots while the legend says nearby complaints couldn't be loaded.
  useEffect(() => {
    whenReady(() => {
      for (const id of ["citywide-glow", "citywide-dot"]) mapRef.current.setLayoutProperty(id, "visibility", hideCitywide ? "none" : "visible");
    });
  }, [hideCitywide]);

  // target fly-to + marker
  useEffect(() => {
    if (!target) {
      markerRef.current?.remove();
      markerRef.current = null;
      whenReady(() => goTo({ ...startView(el.current?.clientHeight ?? 0), duration: 2500 }));
      return;
    }
    whenReady(() => {
      const map = mapRef.current;
      const lib = libRef.current;
      map.setPaintProperty("citywide-dot", "circle-opacity", 0.35);
      markerRef.current?.remove();
      const node = document.createElement("div");
      node.className = "nh-marker";
      node.innerHTML = "<span></span><span></span><i></i>";
      markerRef.current = new lib.Marker({ element: node }).setLngLat([target.lng, target.lat]).addTo(map);
      // offset center so the building sits left of the side panel
      const panelW = window.innerWidth >= 1024 ? (document.querySelector("section.nh-scroll")?.clientWidth ?? 440) + 20 : 0;
      goTo({
        center: [target.lng, target.lat],
        zoom: 17,
        pitch: 65,
        bearing: 30,
        duration: 4200,
        curve: 1.6,
        padding: { left: 0, right: panelW, top: 60, bottom: 0 },
      });
    });
  }, [target]);

  return (
    <>
      <div ref={el} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, transition: "opacity .8s ease" }} />
      {/* Laid out like the arrow keys, with zoom on either side of "up". On a phone's landing page the map is only a
          backdrop behind the text, so they come with the report. */}
      {buttons && !loading && (
        <div
          role="group"
          aria-label={t("disp.buttons")}
          className={`absolute z-10 grid-cols-3 gap-1 rounded-xl border border-[var(--edge)] bg-[var(--glass)] p-1 max-lg:bottom-2 max-lg:left-2 lg:top-[var(--head)] ${started ? "grid lg:left-5" : "hidden lg:right-5 lg:grid"}`}
        >
          {press.map((b) => (
            <button
              key={b.key}
              type="button"
              aria-label={t(b.key)}
              title={t(b.key)}
              onClick={() => mapRef.current && b.go(mapRef.current, { duration: reduceMotion ? 0 : 300 })}
              className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--ice)] hover:bg-[var(--card)]"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d={b.d} />
              </svg>
            </button>
          ))}
        </div>
      )}
      {loading && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-[38%] flex justify-center lg:top-1/3">
          <span className="animate-pulse text-[0.8125rem] text-[var(--mute)]">{t("map.loading")}</span>
        </div>
      )}
    </>
  );
}
