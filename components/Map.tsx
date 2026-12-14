"use client";

import { useEffect, useRef } from "react";
import type { Complaint, Geo, PortfolioBuilding } from "@/lib/types";
import "mapbox-gl/dist/mapbox-gl.css";
import "maplibre-gl/dist/maplibre-gl.css";

type Props = {
  citywide: [number, number][] | null;
  nearby: Complaint[];
  target?: Geo;
  portfolio?: PortfolioBuilding[];
  onUnavailable?: () => void; // called when the map can't run here (no WebGL); the page shows its own notice
  hideCitywide?: boolean; // a run's nearby complaints failed to load: no red dots around the building at all
};

const TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
const START = { center: [-73.985, 40.79] as [number, number], zoom: 11.1, pitch: 55, bearing: -20 };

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

export default function Map({ citywide, nearby, target, portfolio, onUnavailable, hideCitywide }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<AnyMap>(null);
  const libRef = useRef<AnyMap>(null);
  const readyRef = useRef(false);
  const markerRef = useRef<AnyMap>(null);
  const pending = useRef<(() => void)[]>([]);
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
          ...START,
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
          ...START,
          attributionControl: false,
        });
        map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
      }
      mapRef.current = map;
      setTimeout(() => el.current && (el.current.style.opacity = "1"), 3500);
      map.once("style.load", () => {
        if (!TOKEN) darkenLiberty(map);
        if (el.current) el.current.style.opacity = "1";
      });
      map.on("load", () => {
        if (!TOKEN) darkenLiberty(map);
        // Start the compact attribution collapsed (the "i" button still opens it) so it never covers copy.
        el.current?.querySelectorAll(".maplibregl-compact-show, .mapboxgl-compact-show").forEach((n) => n.classList.remove("maplibregl-compact-show", "mapboxgl-compact-show"));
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
        // Strip default CSS-ish noise in non-mapbox fallback.
        if (el.current) el.current.style.opacity = "1";
        readyRef.current = true;
        const q = pending.current;
        pending.current = [];
        q.forEach((f) => f());
      });
    })();
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      readyRef.current = false;
    };
  }, []);

  // citywide dots
  useEffect(() => {
    if (!citywide) return;
    whenReady(() => {
      mapRef.current.getSource("citywide")?.setData(fc(citywide.map(([lng, lat]) => pt(lng, lat))));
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
      whenReady(() => mapRef.current.flyTo({ ...START, duration: 2500, essential: true }));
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
      const panelW = window.innerWidth >= 1024 ? 460 : 0;
      map.flyTo({
        center: [target.lng, target.lat],
        zoom: 17,
        pitch: 65,
        bearing: 30,
        duration: 4200,
        curve: 1.6,
        essential: true,
        padding: { left: 0, right: panelW, top: 60, bottom: 0 },
      });
    });
  }, [target]);

  return <div ref={el} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, transition: "opacity .8s ease" }} />;
}
