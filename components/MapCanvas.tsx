"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import maplibregl from "maplibre-gl";
import StreetPhoto from "./StreetPhoto";
import "maplibre-gl/dist/maplibre-gl.css";
import { bearingToCompass, formatCoord, offsetPoint } from "@/lib/geo";
import type { EnvironmentSnapshot, SiteListItem } from "@/lib/types";
import { EVIDENCE, EVIDENCE_META } from "@/lib/evidence";
import { liveStateLabel, type CameraLiveness, type LiveCamera } from "@/lib/live-cameras";
import { useOccurrenceLayer } from "./useOccurrenceLayer";

export type MapMode = "explore" | "find" | "person" | "add";

/** A dated, keyless Sentinel-2 true-colour crop pinned to a searched box. */
export interface ImageryOverlay {
  url: string;
  /** [west, south, east, north] the image is stretched across. */
  bounds: [number, number, number, number];
  date: string;
  attribution: string;
}

export interface FocusTarget {
  lat: number;
  lon: number;
  zoom?: number;
  pitch?: number;
  bearing?: number;
  /** When present, fit the bounds (search results) instead of a fixed zoom. */
  bbox?: [number, number, number, number];
}

interface Props {
  sites: SiteListItem[];
  selectedSlug: string | null;
  mode: MapMode;
  focus: FocusTarget | null;
  person: { lat: number; lon: number } | null;
  /** The pin a place search dropped: the point the panel below is reading. */
  searchPin?: { lat: number; lon: number; label: string } | null;
  firstPerson: boolean;
  projection: "globe" | "mercator";
  imagery: ImageryOverlay | null;
  personEnvironment: EnvironmentSnapshot | null;
  personEnvLoading: boolean;
  personEnvError: string | null;
  onSelectSite: (slug: string) => void;
  onPickPoint: (lat: number, lon: number, elevation: number | null) => void;
  onAddPoint: (lat: number, lon: number) => void;
  onPersonMove: (lat: number, lon: number, elevation: number | null) => void;
  onDropPerson: () => void;
  onExitFirstPerson: () => void;
  onCamera?: (c: { lat: number; lon: number; zoom: number; pitch: number; bearing: number }) => void;
  cameras: LiveCamera[];
  liveness: Record<string, CameraLiveness>;
  camerasVisible: boolean;
  liveOnly: boolean;
  selectedCameraId: string | null;
  evidenceVisible: boolean;
  evidenceGenus: string;
  areaClusterIndices: number[];
  selectedClusterIndex: number | null;
  colorByGenus: boolean;
  bloom: { dataUrl: string; bbox: [number, number, number, number]; visible: boolean } | null;
  onSelectCamera: (id: string) => void;
  onSelectCluster: (index: number) => void;
  /** An empty-map click: fly to the point and stand there, in person. */
  onTravel: (lat: number, lon: number) => void;
  /** Open the water-body panel for the point he is standing on. */
  onWaterHere: (lat: number, lon: number) => void;
  onBloomError?: (message: string | null) => void;
}

const IMAGERY_TILES = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
// Proxied through /api/dem so the tiles arrive same-origin with CORS headers.
const DEM_TILES = "/api/dem/{z}/{x}/{y}";
const VECTOR_TILES = "https://tiles.openfreemap.org/planet";

// 1 × 1 transparent PNG. The bloom ImageSource is replaced with the computed
// NDCI raster at runtime; shipping a placeholder keeps the style valid first.
const TRANSPARENT_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const STATE_COLOR = [
  "match",
  ["get", "state"],
  "live",
  "#35e0c4",
  "snapshot",
  "#f4b740",
  "unavailable",
  "#fb7185",
  "#9dbac4",
] as any;

const AREA_COLOR = "#3ef08a";

// A live feed is materially bigger and brighter than a still. The labels are
// still present for every state, but snapshots and failures recede.
const CAMERA_RADIUS = ["match", ["get", "state"], "live", 7.5, "snapshot", 3.2, "unavailable", 3, 3.4] as any;
const CAMERA_OPACITY = ["match", ["get", "state"], "live", 1, "snapshot", 0.48, "unavailable", 0.38, 0.55] as any;
const CAMERA_STROKE = ["match", ["get", "state"], "live", 2, "snapshot", 0.8, "unavailable", 0.8, 0.8] as any;
const CAMERA_BADGE_SIZE = ["match", ["get", "state"], "live", 9, "snapshot", 7, "unavailable", 7, 7] as any;
const CAMERA_BADGE_OPACITY = ["match", ["get", "state"], "live", 1, "snapshot", 0.55, "unavailable", 0.5, 0.7] as any;

const KIND_COLOR = [
  "match",
  ["get", "kind"],
  "data",
  "#f4b740",
  "editorial",
  "#a78bfa",
  "community",
  "#7dd3fc",
  "#35e0c4",
] as any;

// Ten distinguishable colours for the target genera. These are a reading aid,
// not a biological classification.
const GENUS_COLOR = [
  "match",
  ["get", "genus"],
  "arthrospira",
  "#f4b740",
  "chlorella",
  "#35e0c4",
  "nannochloropsis",
  "#7dd3fc",
  "dunaliella",
  "#fb7185",
  "haematococcus",
  "#f97316",
  "porphyridium",
  "#e879f9",
  "tetraselmis",
  "#a3e635",
  "tisochrysis",
  "#a78bfa",
  "botryococcus",
  "#facc15",
  "scenedesmus",
  "#2dd4bf",
  "#9dbac4",
] as any;

const STYLE: any = {
  version: 8,
  glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
  projection: { type: "globe" },
  sources: {
    imagery: {
      type: "raster",
      tiles: [IMAGERY_TILES],
      tileSize: 256,
      // Esri has no World_Imagery past z17 in many arid regions; letting
      // MapLibre overzoom z17 avoids "Map data not yet available" tiles.
      maxzoom: 17,
      attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
    },
    "terrain-dem": {
      type: "raster-dem",
      tiles: [DEM_TILES],
      encoding: "terrarium",
      tileSize: 256,
      // Capped at z10 so a ground-level view needs a handful of cached tiles
      // rather than dozens of proxied ones; relief stays smooth either way.
      maxzoom: 10,
      attribution: "Elevation: AWS Terrain Tiles (Mapzen)",
    },
    openmaptiles: {
      type: "vector",
      url: VECTOR_TILES,
      attribution: "Water: © OpenStreetMap contributors · OpenFreeMap · ODbL",
    },
  },
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#04070c" } },
    {
      id: "imagery",
      type: "raster",
      source: "imagery",
      paint: {
        "raster-opacity": 1,
        "raster-saturation": -0.28,
        "raster-contrast": 0.06,
        "raster-brightness-min": 0.03,
        "raster-brightness-max": 0.86,
      },
    },
    {
      id: "shade",
      type: "background",
      paint: { "background-color": "#04202a", "background-opacity": 0.22 },
    },
    // A faint global water tint from planet-wide OSM vector tiles. It is a
    // static tile build, not a live water extent, and the click panel asks
    // Nominatim for the actual polygon rather than trusting the tile.
    {
      id: "water-tiles",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "water",
      paint: { "fill-color": "#0d4650", "fill-opacity": 0.26 },
    },
  ],
};

function elevAt(map: maplibregl.Map, lat: number, lon: number): number | null {
  try {
    const e = map.queryTerrainElevation([lon, lat]);
    return typeof e === "number" && Number.isFinite(e) ? Math.round(e) : null;
  } catch {
    return null;
  }
}

export default function MapCanvas(props: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const searchPinRef = useRef<maplibregl.Marker | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const loadedRef = useRef(false);
  const prevFirstPerson = useRef(false);
  const [ready, setReady] = useState(false);
  // The style is usable well before every first tile arrives, so the veil clears
  // on style load instead of holding a dimmed map for seconds.
  const [styleReady, setStyleReady] = useState(false);
  const [cam, setCam] = useState({ zoom: 1.4, pitch: 0, bearing: 0, elevation: null as number | null, lat: 0, lon: 0 });

  // 0.5° GBIF cells for the current view, and the country totals at the centre.
  const occ = useOccurrenceLayer(cam);

  const cb = useRef(props);
  cb.current = props;
  const modeRef = useRef<MapMode>(props.mode);
  modeRef.current = props.mode;

  // --- create the map once -------------------------------------------------
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE,
      center: [16, 16],
      zoom: 1.9,
      pitch: 0,
      bearing: 0,
      minZoom: 0.4,
      maxZoom: 20.4,
      maxPitch: 85,
      attributionControl: false,
      canvasContextAttributes: { antialias: true },
      dragRotate: true,
      touchPitch: true,
    });
    mapRef.current = map;
    (window as any).__phycoMap = map;

    // The panel/iframe surface can change size without a window resize event, so
    // keep the canvas in step with its container.
    const observer = new ResizeObserver(() => {
      try {
        map.resize();
      } catch {
        /* map already removed */
      }
    });
    observer.observe(containerRef.current);

    map.on("error", (e) => {
      // Keep renderer errors visible in the console instead of failing silently.
      console.error("[maplibre]", (e as any)?.error?.message ?? e);
    });

    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true, showCompass: true }), "top-right");

    map.on("style.load", () => setStyleReady(true));

    map.on("load", () => {
      loadedRef.current = true;
      try {
        (map as any).setSky?.({
          "sky-color": "#04121b",
          "horizon-color": "#0c2a36",
          "fog-color": "#04121b",
          "sky-horizon-blend": 0.7,
          "horizon-fog-blend": 0.7,
          "fog-ground-blend": 0.85,
          "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 7, 0],
        });
      } catch {
        /* sky is cosmetic */
      }

      // Bloom raster placeholder, above imagery and water, below pins.
      map.addSource("bloom", {
        type: "image",
        url: TRANSPARENT_PNG,
        // MapLibre image coordinates: top-left, top-right, bottom-right, bottom-left.
        coordinates: [
          [-83.4, 41.84],
          [-83.25, 41.84],
          [-83.25, 41.72],
          [-83.4, 41.72],
        ],
      });
      map.addLayer({
        id: "bloom-layer",
        type: "raster",
        source: "bloom",
        paint: { "raster-opacity": 0, "raster-fade-duration": 0 },
      });

      // All 476 occurrence clusters, shown only in evidence view. They are a
      // separate layer from the 266 data-derived sites on purpose: this is the
      // fuller evidence index, including clusters too small to be a site.
      map.addSource("evidence", {
        type: "geojson",
        attribution: "Occurrence evidence: GBIF + OBIS",
        data: {
          type: "FeatureCollection",
          features: EVIDENCE.map((cluster, index) => ({
            type: "Feature" as const,
            geometry: { type: "Point" as const, coordinates: [cluster.lon, cluster.lat] },
            properties: {
              ei: index,
              genus: cluster.primaryGenus,
              records: cluster.records,
              name: [cluster.region, cluster.country].filter(Boolean).join(", ") || "open-water cluster",
              r: 3 + Math.min(13, Math.log10(1 + cluster.records) * 7),
            },
          })),
        },
      });
      map.addLayer({
        id: "evidence-halo",
        type: "circle",
        source: "evidence",
        layout: { visibility: "none" },
        paint: {
          "circle-radius": ["+", ["get", "r"], 5],
          "circle-color": GENUS_COLOR,
          "circle-opacity": 0.12,
          "circle-blur": 1,
        },
      });
      map.addLayer({
        id: "evidence-points",
        type: "circle",
        source: "evidence",
        layout: { visibility: "none" },
        paint: {
          "circle-radius": ["get", "r"],
          "circle-color": GENUS_COLOR,
          "circle-stroke-color": "#04070c",
          "circle-stroke-width": 0.8,
          "circle-opacity": 0.85,
        },
      });
      map.addLayer({
        id: "evidence-selected",
        type: "circle",
        source: "evidence",
        layout: { visibility: "none" },
        filter: ["==", ["get", "ei"], -1],
        paint: {
          "circle-radius": ["+", ["get", "r"], 4],
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": "#e8f5f7",
          "circle-stroke-width": 1.8,
        },
      });

      // The curated live layer. Pins are coloured by evidence, not by provider,
      // and the badge text is the state itself.
      map.addSource("live-cameras", {
        type: "geojson",
        attribution: "Cameras: TfL JamCams · Caltrans CCTV",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "live-camera-halo",
        type: "circle",
        source: "live-cameras",
        paint: {
          "circle-radius": ["match", ["get", "state"], "live", 18, "snapshot", 7, "unavailable", 6, 8],
          "circle-color": STATE_COLOR,
          "circle-opacity": ["match", ["get", "state"], "live", 0.24, "snapshot", 0.07, "unavailable", 0.05, 0.07],
          "circle-blur": 1,
        },
      });
      map.addLayer({
        id: "live-camera-points",
        type: "circle",
        source: "live-cameras",
        paint: {
          "circle-radius": CAMERA_RADIUS,
          "circle-color": STATE_COLOR,
          "circle-stroke-color": ["match", ["get", "state"], "live", "#eafff9", "#04070c"],
          "circle-stroke-width": CAMERA_STROKE,
          "circle-opacity": CAMERA_OPACITY,
        },
      });
      map.addLayer({
        id: "live-camera-live-ring",
        type: "circle",
        source: "live-cameras",
        filter: ["==", ["get", "state"], "live"],
        paint: {
          "circle-radius": 11,
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": "#7dffe7",
          "circle-stroke-width": 2,
          "circle-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "live-camera-selected",
        type: "circle",
        source: "live-cameras",
        filter: ["==", ["get", "id"], ""],
        paint: {
          "circle-radius": 9,
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": "#e8f5f7",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "live-camera-badges",
        type: "symbol",
        source: "live-cameras",
        minzoom: 1.1,
        layout: {
          "text-field": ["get", "badge"],
          "text-size": CAMERA_BADGE_SIZE,
          "text-offset": [0, 1.15],
          "text-anchor": "top",
          "text-font": ["Noto Sans Regular"],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": STATE_COLOR,
          "text-opacity": CAMERA_BADGE_OPACITY,
          "text-halo-color": "#04070c",
          "text-halo-width": 1.8,
        },
      });
      map.addLayer({
        id: "live-camera-labels",
        type: "symbol",
        source: "live-cameras",
        minzoom: 5.5,
        filter: ["==", ["get", "state"], "live"],
        layout: {
          "text-field": ["get", "name"],
          "text-size": 10,
          "text-offset": [0, -1.35],
          "text-anchor": "bottom",
          "text-font": ["Noto Sans Regular"],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#7dffe7",
          "text-halo-color": "#04070c",
          "text-halo-width": 1.5,
        },
      });

      map.addSource("occ-grid", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "occ-cells",
        type: "circle",
        source: "occ-grid",
        paint: {
          // A dot is one 0.5° cell, not one record. It grows with the count but
          // stops at a readable size so dense coasts do not become a carpet.
          "circle-radius": ["interpolate", ["linear"], ["get", "n"], 1, 2.4, 10, 4.2, 100, 6.5, 1000, 9.5],
          "circle-color": "#2dd4bf",
          "circle-opacity": 0.82,
          "circle-stroke-color": "#04121b",
          "circle-stroke-width": 0.5,
        },
      });
      map.addLayer({
        id: "occ-counts",
        type: "symbol",
        source: "occ-grid",
        minzoom: 5.2,
        layout: {
          "text-field": ["to-string", ["get", "n"]],
          "text-size": 9,
          "text-offset": [0, 0.95],
          "text-anchor": "top",
          "text-font": ["Noto Sans Regular"],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#bff7ee",
          "text-halo-color": "#04121b",
          "text-halo-width": 1.2,
        },
      });

      map.addSource("sites", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "sites-halo",
        type: "circle",
        source: "sites",
        paint: {
          "circle-radius": ["+", ["get", "r"], 7],
          "circle-color": KIND_COLOR,
          "circle-opacity": 0.1,
          "circle-blur": 1,
        },
      });
      map.addLayer({
        id: "sites-circle",
        type: "circle",
        source: "sites",
        paint: {
          "circle-radius": ["get", "r"],
          "circle-color": "rgba(4,7,12,0.55)",
          "circle-stroke-color": KIND_COLOR,
          "circle-stroke-width": 1.6,
          "circle-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "sites-selected",
        type: "circle",
        source: "sites",
        filter: ["==", ["get", "slug"], ""],
        paint: {
          "circle-radius": ["+", ["get", "r"], 4],
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": "#35e0c4",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "sites-labels",
        type: "symbol",
        source: "sites",
        minzoom: 4.6,
        layout: {
          "text-field": ["get", "name"],
          "text-size": 10,
          "text-offset": [0, 1.15],
          "text-anchor": "top",
          "text-font": ["Noto Sans Regular"],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#dff2f5",
          "text-halo-color": "#04070c",
          "text-halo-width": 1.5,
        },
      });

      // Green evidence for the area the reader searched. This is a separate
      // source from the global genus-coloured evidence view, so the search
      // result can stay green while genus colours remain available elsewhere.
      map.addSource("area-evidence", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "area-evidence-halo",
        type: "circle",
        source: "area-evidence",
        layout: { visibility: "none" },
        paint: {
          "circle-radius": ["+", ["get", "r"], 7],
          "circle-color": AREA_COLOR,
          "circle-opacity": 0.16,
          "circle-blur": 1,
        },
      });
      map.addLayer({
        id: "area-evidence-points",
        type: "circle",
        source: "area-evidence",
        layout: { visibility: "none" },
        paint: {
          "circle-radius": ["+", ["get", "r"], 1.5],
          "circle-color": AREA_COLOR,
          "circle-stroke-color": "#04140a",
          "circle-stroke-width": 1.2,
          "circle-opacity": 0.96,
        },
      });
      map.addLayer({
        id: "area-evidence-selected",
        type: "circle",
        source: "area-evidence",
        layout: { visibility: "none" },
        filter: ["==", ["get", "ei"], -1],
        paint: {
          "circle-radius": ["+", ["get", "r"], 5],
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": "#eafff9",
          "circle-stroke-width": 2,
        },
      });

      // Keep the live cameras on top of every habitat layer. The live ring is
      // the at-a-glance signal; snapshots and failures are deliberately small.
      for (const id of [
        "live-camera-halo",
        "live-camera-points",
        "live-camera-live-ring",
        "live-camera-selected",
        "live-camera-badges",
        "live-camera-labels",
      ]) {
        if (map.getLayer(id)) map.moveLayer(id);
      }

      setReady(true);
      const c = map.getCenter();
      setCam({ zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), elevation: elevAt(map, c.lat, c.lng), lat: c.lat, lon: c.lng });
      cb.current.onCamera?.({ lat: c.lat, lon: c.lng, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() });
    });

    const updateCam = () => {
      const c = map.getCenter();
      setCam({
        zoom: map.getZoom(),
        pitch: map.getPitch(),
        bearing: map.getBearing(),
        elevation: elevAt(map, c.lat, c.lng),
        lat: c.lat,
        lon: c.lng,
      });
      cb.current.onCamera?.({ lat: c.lat, lon: c.lng, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() });
    };
    map.on("moveend", updateCam);
    map.on("rotate", updateCam);
    map.on("pitch", updateCam);

    popupRef.current = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12 });

    map.on("click", (e) => {
      const camera = map.queryRenderedFeatures(e.point, { layers: ["live-camera-points"] })[0];
      if (camera?.properties?.id) {
        cb.current.onSelectCamera(String(camera.properties.id));
        return;
      }
      const area = map.queryRenderedFeatures(e.point, { layers: ["area-evidence-points"] })[0];
      if (area?.properties?.ei != null) {
        cb.current.onSelectCluster(Number(area.properties.ei));
        return;
      }
      if (cb.current.evidenceVisible) {
        const evidence = map.queryRenderedFeatures(e.point, { layers: ["evidence-points"] })[0];
        if (evidence?.properties?.ei != null) {
          cb.current.onSelectCluster(Number(evidence.properties.ei));
          return;
        }
      }
      const features = map.queryRenderedFeatures(e.point, { layers: ["sites-circle"] });
      const slug = features[0]?.properties?.slug;
      if (slug) {
        cb.current.onSelectSite(String(slug));
        return;
      }
      if (modeRef.current === "find") cb.current.onPickPoint(e.lngLat.lat, e.lngLat.lng, elevAt(map, e.lngLat.lat, e.lngLat.lng));
      else if (modeRef.current === "add") cb.current.onAddPoint(e.lngLat.lat, e.lngLat.lng);
      else if (modeRef.current === "person") cb.current.onPersonMove(e.lngLat.lat, e.lngLat.lng, elevAt(map, e.lngLat.lat, e.lngLat.lng));
      else cb.current.onTravel(e.lngLat.lat, e.lngLat.lng);
    });

    const showPopup = (e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = f.properties as any;
      if (!popupRef.current) return;
      popupRef.current
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-weight:600;margin-bottom:2px">${String(p.name).replace(/[<>&]/g, "")}</div>` +
            `<div style="color:#9dbac4;font-size:11px">${p.kind === "editorial" ? "Editorial habitat" : p.kind === "community" ? "Community site" : "Data-derived"} · ${Number(p.records)} records</div>`,
        )
        .addTo(map);
    };

    map.on("mousemove", "sites-circle", (e) => {
      map.getCanvas().style.cursor = "pointer";
      if (modeRef.current === "explore") showPopup(e as any);
    });
    map.on("mouseleave", "sites-circle", () => {
      map.getCanvas().style.cursor = "";
      popupRef.current?.remove();
    });

    map.on("mousemove", "live-camera-points", (e) => {
      const feature = e.features?.[0];
      if (!feature || !popupRef.current) return;
      map.getCanvas().style.cursor = "pointer";
      const properties = feature.properties as any;
      popupRef.current
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-weight:600;margin-bottom:2px">${String(properties.name).replace(/[<>&]/g, "")}</div>` +
            `<div style="color:#9dbac4;font-size:11px">${String(properties.badge)} · fixed public camera</div>`,
        )
        .addTo(map);
    });
    map.on("mouseleave", "live-camera-points", () => {
      map.getCanvas().style.cursor = "";
      popupRef.current?.remove();
    });

    map.on("mousemove", "area-evidence-points", (e) => {
      const feature = e.features?.[0];
      if (!feature || !popupRef.current) return;
      map.getCanvas().style.cursor = "pointer";
      const properties = feature.properties as any;
      popupRef.current
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-weight:600;margin-bottom:2px">${String(properties.name).replace(/[<>&]/g, "")}</div>` +
            `<div style="color:#9dbac4;font-size:11px">${Number(properties.records)} target-genus records</div>` +
            `<div style="color:#3ef08a;font-size:10px">in this search area · click for all inputs</div>`,
        )
        .addTo(map);
    });
    map.on("mouseleave", "area-evidence-points", () => {
      map.getCanvas().style.cursor = "";
      popupRef.current?.remove();
    });

    map.on("mousemove", "evidence-points", (e) => {
      const feature = e.features?.[0];
      if (!feature || !popupRef.current) return;
      map.getCanvas().style.cursor = "pointer";
      const properties = feature.properties as any;
      popupRef.current
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-weight:600;margin-bottom:2px">${String(properties.name).replace(/[<>&]/g, "")}</div>` +
            `<div style="color:#9dbac4;font-size:11px">${Number(properties.records)} target-genus records</div>` +
            `<div style="color:#6f8f99;font-size:10px">GBIF + OBIS · harvested ${EVIDENCE_META.generatedAt.slice(0, 10)}</div>`,
        )
        .addTo(map);
    });
    map.on("mouseleave", "evidence-points", () => {
      map.getCanvas().style.cursor = "";
      popupRef.current?.remove();
    });

    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      loadedRef.current = false;
    };
  }, []);

  // --- world-wide GBIF cell dots ------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource("occ-grid") as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData(occ.grid ?? { type: "FeatureCollection", features: [] });
    };
    if (loadedRef.current) apply();
    else map.once("load", apply);
  }, [occ.grid, ready]);

  // --- site data -----------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource("sites") as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      const features = props.sites.map((s) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [s.lon, s.lat] },
        properties: {
          slug: s.slug,
          name: s.name,
          kind: s.kind,
          genus: s.primaryGenus ?? "",
          records: s.records,
          r: 4 + Math.min(15, Math.sqrt(Math.max(1, s.records)) * 0.95),
        },
      }));
      src.setData({ type: "FeatureCollection", features } as any);
    };
    if (loadedRef.current) apply();
    else map.once("load", apply);
  }, [props.sites, ready]);

  // --- dated Sentinel-2 true-colour overlay --------------------------------
  // One image per acquisition rather than an XYZ pyramid: a scene is a single
  // dated observation, and an image source keeps the date provably attached to
  // the pixels on screen. It sits under the site markers so they stay clickable.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const apply = () => {
      if (map.getLayer("sentinel-truecolour")) map.removeLayer("sentinel-truecolour");
      if (map.getSource("sentinel-truecolour")) map.removeSource("sentinel-truecolour");
      if (!props.imagery) return;
      const [west, south, east, north] = props.imagery.bounds;
      map.addSource("sentinel-truecolour", {
        type: "image",
        url: props.imagery.url,
        coordinates: [
          [west, north],
          [east, north],
          [east, south],
          [west, south],
        ],
      });
      map.addLayer(
        {
          id: "sentinel-truecolour",
          type: "raster",
          source: "sentinel-truecolour",
          paint: { "raster-opacity": 0.96, "raster-fade-duration": 0 },
        },
        map.getLayer("occ-cells") ? "occ-cells" : map.getLayer("sites-halo") ? "sites-halo" : undefined,
      );
    };
    apply();
  }, [props.imagery, ready]);

  // --- selection -----------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    if (!map.getLayer("sites-selected")) return;
    map.setFilter("sites-selected", ["==", ["get", "slug"], props.selectedSlug ?? ""]);
  }, [props.selectedSlug, ready]);

  // --- live cameras --------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const source = map.getSource("live-cameras") as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      source.setData({
        type: "FeatureCollection",
        features: props.cameras.map((camera) => {
          const status = props.liveness[camera.id];
          const state = status?.state ?? "checking";
          return {
            type: "Feature" as const,
            geometry: { type: "Point" as const, coordinates: [camera.lon, camera.lat] },
            properties: {
              id: camera.id,
              name: camera.name,
              badge: liveStateLabel(state),
              state,
            },
          };
        }),
      } as any);

      const stateFilter = props.liveOnly ? (["==", ["get", "state"], "live"] as any) : null;
      for (const layer of ["live-camera-halo", "live-camera-points", "live-camera-badges"]) {
        if (map.getLayer(layer)) map.setFilter(layer, stateFilter);
      }
      if (map.getLayer("live-camera-live-ring")) map.setFilter("live-camera-live-ring", ["==", ["get", "state"], "live"]);
      if (map.getLayer("live-camera-labels")) map.setFilter("live-camera-labels", ["==", ["get", "state"], "live"]);
      const visibility = props.camerasVisible ? "visible" : "none";
      for (const layer of [
        "live-camera-halo",
        "live-camera-points",
        "live-camera-live-ring",
        "live-camera-selected",
        "live-camera-badges",
        "live-camera-labels",
      ]) {
        if (map.getLayer(layer)) map.setLayoutProperty(layer, "visibility", visibility);
      }
    };
    if (loadedRef.current) apply();
    else map.once("load", apply);
  }, [props.cameras, props.liveness, props.liveOnly, props.camerasVisible, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current || !map.getLayer("live-camera-selected")) return;
    const selected = props.selectedCameraId ?? "";
    map.setFilter(
      "live-camera-selected",
      props.liveOnly
        ? ["all", ["==", ["get", "id"], selected], ["==", ["get", "state"], "live"]]
        : ["==", ["get", "id"], selected],
    );
  }, [props.selectedCameraId, props.liveOnly, ready]);

  // --- occurrence evidence -------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const visibility = props.evidenceVisible ? "visible" : "none";
    for (const layer of ["evidence-halo", "evidence-points", "evidence-selected"]) {
      if (map.getLayer(layer)) map.setLayoutProperty(layer, "visibility", visibility);
    }
    const genus: any = props.evidenceGenus ? ["==", ["get", "genus"], props.evidenceGenus] : null;
    for (const layer of ["evidence-halo", "evidence-points"]) {
      if (map.getLayer(layer)) map.setFilter(layer, genus);
    }
    if (map.getLayer("evidence-selected")) {
      map.setFilter("evidence-selected", [
        "all",
        ...(genus ? [genus] : []),
        ["==", ["get", "ei"], props.selectedClusterIndex ?? -1],
      ]);
    }
  }, [props.evidenceVisible, props.evidenceGenus, props.selectedClusterIndex, ready]);

  // --- searched-area evidence ---------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const source = map.getSource("area-evidence") as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const features = props.areaClusterIndices
      .map((index) => {
        const cluster = EVIDENCE[index];
        if (!cluster) return null;
        return {
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: [cluster.lon, cluster.lat] },
          properties: {
            ei: index,
            genus: cluster.primaryGenus,
            records: cluster.records,
            name: [cluster.region, cluster.country].filter(Boolean).join(", ") || "open-water cluster",
            r: 3.5 + Math.min(10, Math.log10(1 + cluster.records) * 5.5),
          },
        };
      })
      .filter(Boolean);
    source.setData({ type: "FeatureCollection", features } as any);
    const visibility = props.areaClusterIndices.length ? "visible" : "none";
    for (const layer of ["area-evidence-halo", "area-evidence-points", "area-evidence-selected"]) {
      if (map.getLayer(layer)) map.setLayoutProperty(layer, "visibility", visibility);
    }
  }, [props.areaClusterIndices, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current || !map.getLayer("area-evidence-selected")) return;
    map.setFilter("area-evidence-selected", ["==", ["get", "ei"], props.selectedClusterIndex ?? -1]);
  }, [props.selectedClusterIndex, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const color = props.colorByGenus ? GENUS_COLOR : KIND_COLOR;
    if (map.getLayer("sites-halo")) map.setPaintProperty("sites-halo", "circle-color", color);
    if (map.getLayer("sites-circle")) {
      map.setPaintProperty("sites-circle", "circle-stroke-color", color);
      map.setPaintProperty("sites-circle", "circle-color", "rgba(4,7,12,0.55)");
    }
  }, [props.colorByGenus, ready]);

  // --- bloom overlay -------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    if (!props.bloom) {
      if (map.getLayer("bloom-layer")) map.setPaintProperty("bloom-layer", "raster-opacity", 0);
      return;
    }
    const [w, s, e, n] = props.bloom.bbox;
    const source = map.getSource("bloom") as any;
    const layer = map.getLayer("bloom-layer") ? "bloom-layer" : null;
    const show = () => {
      if (layer) map.setPaintProperty(layer, "raster-opacity", props.bloom?.visible ? 0.8 : 0);
      props.onBloomError?.(null);
    };
    if (!source || typeof source.updateImage !== "function") {
      if (layer) map.setPaintProperty(layer, "raster-opacity", 0);
      props.onBloomError?.("The map's bloom image source is unavailable, so the statistics cannot be drawn over the basemap.");
      return;
    }
    try {
      const pending = source.updateImage({
        url: props.bloom.dataUrl,
        coordinates: [
          [w, n],
          [e, n],
          [e, s],
          [w, s],
        ],
      });
      // MapLibre returns a promise here; a try/catch alone cannot see its rejection.
      if (pending && typeof pending.then === "function") {
        pending.then(show).catch((error: Error) => {
          if (layer) map.setPaintProperty(layer, "raster-opacity", 0);
          props.onBloomError?.(`The bloom raster could not be applied: ${error.message}`);
        });
      } else {
        show();
      }
    } catch (error) {
      if (layer) map.setPaintProperty(layer, "raster-opacity", 0);
      props.onBloomError?.(`The bloom raster could not be applied: ${(error as Error).message}`);
    }
  }, [props.bloom, ready]);

  // --- projection and terrain ----------------------------------------------
  // MapLibre's globe renderer and raster terrain do not compose reliably, so
  // they are mutually exclusive: globe by default, 3D relief in flat mode.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    try {
      (map as any).setProjection?.({ type: props.projection });
    } catch {
      /* older maplibre: ignore */
    }
    try {
      if (props.projection === "globe") map.setTerrain(null);
      else map.setTerrain({ source: "terrain-dem", exaggeration: props.firstPerson ? 1 : 1.35 });
    } catch {
      /* terrain is best-effort */
    }
  }, [props.projection, props.firstPerson, ready]);

  // --- first person entry / exit -------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    if (props.firstPerson && props.person) {
      prevFirstPerson.current = true;
      const { lat, lon } = props.person;
      const target: [number, number] = [lon, lat];
      // Cancel any in-flight fly-to (for example a site that finished loading
      // while the reader was pressing Stand here) so it cannot steal the camera.
      map.stop();
      map.dragPan.enable();
      map.touchZoomRotate.enable();

      // MapLibre places the eye using the terrain height at the centre, so wait
      // for that height before moving; otherwise the camera sits inside the
      // ground. The rest of the drop-in is a fixed sequence rather than a
      // combined zoom+pitch animation, which stalls the raster tiles.
      let tries = 0;
      const start = () => {
        const dem = map.getSource("terrain-dem") as unknown as { loaded?: () => boolean } | undefined;
        const demReady = typeof dem?.loaded === "function" ? dem.loaded() : false;
        const elevation = elevAt(map, lat, lon);
        // A height of 0 means "no data yet" here; accepting it would place the
        // eye at sea level, 600 m under this lake bed, and show its underside.
        // A genuinely sea-level point simply settles on 0 after the wait.
        if ((!demReady || elevation == null || (elevation === 0 && tries < 8)) && tries++ < 20) {
          window.setTimeout(start, 250);
          return;
        }
        // Street scale: about 3–4 m per screen pixel at this latitude, close
        // enough that roads, fields and shorelines read as places, not regions.
        // Ease rather than jump so a marker click visibly flies down.
        map.easeTo({ center: target, zoom: 15.2, pitch: 8, bearing: map.getBearing(), duration: 2000, essential: true });
        // Tilt only once the destination tiles are in and the height reading has
        // stopped changing; tilting earlier leaves rectangular DEM holes.
        let checks = 0;
        let previousHeight: number | null = null;
        const tilt = () => {
          const height = elevAt(map, lat, lon);
          const stable = height != null && height === previousHeight;
          previousHeight = height;
          if ((!map.areTilesLoaded() || !stable) && checks++ < 24) {
            window.setTimeout(tilt, 250);
            return;
          }
          map.easeTo({ pitch: 80, duration: 1400, essential: true });
          window.setTimeout(() => {
            map.resize();
            map.triggerRepaint();
            setCam((c) => ({ ...c, elevation: height ?? c.elevation }));
            // A tile that arrived after the tilt still needs one forced frame.
            map.once("idle", () => {
              map.resize();
              map.triggerRepaint();
            });
          }, 1600);
        };
        // Let the 2 s descent finish before the tilt to street level.
        window.setTimeout(tilt, 2100);

      };
      start();
    } else if (!props.firstPerson && prevFirstPerson.current) {
      prevFirstPerson.current = false;
      map.easeTo({ zoom: 5, pitch: 0, bearing: 0, duration: 1600, essential: true });
    }
  }, [props.firstPerson, props.person]);

  // --- fly-to --------------------------------------------------------------
  // Declared after the first-person effect so a search or bloom fly-to wins
  // over the exit-from-ground easeTo in the same render.
  const lastFocus = useRef<FocusTarget | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !props.focus) return;
    // A late site load must not yank the camera out from under the ground view.
    if (props.firstPerson) return;
    // Each focus target is flown to once, not again when first-person ends.
    if (lastFocus.current === props.focus) return;
    lastFocus.current = props.focus;
    map.stop();
    if (props.focus.bbox) {
      const [w, s, e, n] = props.focus.bbox;
      map.setPitch(props.focus.pitch ?? 0);
      map.setBearing(props.focus.bearing ?? 0);
      map.fitBounds(
        [
          [w, s],
          [e, n],
        ],
        { padding: 80, duration: 1800, maxZoom: 12 },
      );
      return;
    }
    map.flyTo({
      center: [props.focus.lon, props.focus.lat],
      zoom: props.focus.zoom ?? 5.5,
      pitch: props.focus.pitch ?? 45,
      bearing: props.focus.bearing ?? 0,
      duration: 2100,
      curve: 1.42,
      essential: true,
    });
  }, [props.focus, props.firstPerson]);

  // --- person marker -------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    if (!props.person) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (!markerRef.current) {
      const el = document.createElement("button");
      el.type = "button";
      el.setAttribute("aria-label", "Person marker — drag to reposition");
      el.className = "group relative flex cursor-grab flex-col items-center";
      el.innerHTML = `
        <span class="pulse-ring relative flex h-7 w-7 items-center justify-center rounded-full border border-aqua bg-panel/95 text-aqua shadow-lg">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <circle cx="12" cy="6" r="2.6"></circle><path d="M12 9v6M8.5 20l1.8-5h3.4l1.8 5M8.5 12.5h7"></path>
          </svg>
        </span>
        <span class="mt-0.5 h-2.5 w-px bg-aqua/80"></span>`;
      markerRef.current = new maplibregl.Marker({ element: el, draggable: true, anchor: "bottom" })
        .setLngLat([props.person.lon, props.person.lat])
        .addTo(map);
      el.addEventListener("dragend", () => {
        const p = markerRef.current?.getLngLat();
        if (p) cb.current.onPersonMove(p.lat, p.lng, elevAt(map, p.lat, p.lng));
      });
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        cb.current.onPersonMove(props.person!.lat, props.person!.lon, elevAt(map, props.person!.lat, props.person!.lon));
      });
    } else {
      markerRef.current.setLngLat([props.person.lon, props.person.lat]);
    }
    markerRef.current.getElement().style.display = props.firstPerson ? "none" : "";
  }, [props.person, props.firstPerson]);

  // --- searched-place pin ---------------------------------------------------
  // A place search drops this pin where the panel's score comes from. It is a
  // label on the map, not a control: it takes no pointer events.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (!props.searchPin) {
      searchPinRef.current?.remove();
      searchPinRef.current = null;
      return;
    }
    if (!searchPinRef.current) {
      const el = document.createElement("div");
      el.className = "pointer-events-none flex flex-col items-center";
      el.setAttribute("role", "img");
      el.innerHTML = `
        <span class="flex h-8 w-8 items-center justify-center rounded-full border-2 border-amber bg-panel/95 shadow-[0_0_16px_rgba(244,183,64,0.65)]">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#f4b740" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 21s7-6.3 7-11a7 7 0 1 0-14 0c0 4.7 7 11 7 11z"></path><circle cx="12" cy="10" r="2.4"></circle>
          </svg>
        </span>
        <span class="mt-0.5 h-3 w-px bg-amber/80"></span>`;
      searchPinRef.current = new maplibregl.Marker({ element: el, anchor: "bottom" })
        .setLngLat([props.searchPin.lon, props.searchPin.lat])
        .addTo(map);
    } else {
      searchPinRef.current.setLngLat([props.searchPin.lon, props.searchPin.lat]);
    }
    searchPinRef.current.getElement().setAttribute("aria-label", `Searched place: ${props.searchPin.label}`);
  }, [props.searchPin, ready]);

  const walk = useCallback((meters: number, strafe = 0, duration = 420) => {
    const map = mapRef.current;
    if (!map) return;
    const c = map.getCenter();
    const bearing = (map.getBearing() * Math.PI) / 180;
    const north = meters * Math.cos(bearing) - strafe * Math.sin(bearing);
    const east = meters * Math.sin(bearing) + strafe * Math.cos(bearing);
    const [lat, lon] = offsetPoint(c.lat, c.lng, north, east);
    map.easeTo({ center: [lon, lat], duration, essential: true });
    cb.current.onPersonMove(lat, lon, elevAt(map, lat, lon));
  }, []);

  // --- drag to look ---------------------------------------------------------
  // In the ground view a transparent layer owns the pointer, so a drag turns
  // the head instead of sliding the map. The HUD sits above it and keeps its
  // buttons; walking stays on WASD, the arrows and the on-screen controls.
  const lookDrag = useRef<{ id: number; x: number; y: number; bearing: number; pitch: number } | null>(null);

  const startLook = (event: ReactPointerEvent<HTMLDivElement>) => {
    const map = mapRef.current;
    if (!map) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    lookDrag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      bearing: map.getBearing(),
      pitch: map.getPitch(),
    };
  };

  const moveLook = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = lookDrag.current;
    const map = mapRef.current;
    if (!drag || !map || drag.id !== event.pointerId) return;
    map.setBearing(drag.bearing - (event.clientX - drag.x) * 0.22);
    map.setPitch(Math.max(35, Math.min(85, drag.pitch - (event.clientY - drag.y) * 0.22)));
  };

  const endLook = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (lookDrag.current?.id === event.pointerId) lookDrag.current = null;
  };

  const look = useCallback((dPitch: number, dBearing: number) => {
    const map = mapRef.current;
    if (!map) return;
    map.easeTo({
      pitch: Math.max(0, Math.min(85, map.getPitch() + dPitch)),
      bearing: map.getBearing() + dBearing,
      duration: 300,
    });
  }, []);

  useEffect(() => {
    if (!props.firstPerson) return;
    // Held keys walk at a steady 12.5 m/s, independent of the OS key-repeat
    // rate. A quick tap still moves once, so short presses are not lost.
    const held = new Set<string>();
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const k = e.key.toLowerCase();
      if (k === "escape") {
        cb.current.onExitFirstPerson();
        return;
      }
      if (["w", "a", "s", "d", "arrowup", "arrowdown"].includes(k)) e.preventDefault();
      if (!held.has(k)) {
        if (k === "w" || k === "arrowup") walk(2);
        else if (k === "s" || k === "arrowdown") walk(-2);
        else if (k === "a") walk(0, -2);
        else if (k === "d") walk(0, 2);
        else if (k === "q" || k === "arrowleft") look(0, -18);
        else if (k === "e" || k === "arrowright") look(0, 18);
      }
      held.add(k);
    };
    const onKeyUp = (e: KeyboardEvent) => held.delete(e.key.toLowerCase());
    const onBlur = () => held.clear();
    const timer = window.setInterval(() => {
      const forward = (held.has("w") || held.has("arrowup") ? 1 : 0) - (held.has("s") || held.has("arrowdown") ? 1 : 0);
      const strafe = (held.has("d") ? 1 : 0) - (held.has("a") ? 1 : 0);
      if (forward || strafe) walk(forward * 1.5, strafe * 1.5, 150);
    }, 120);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [props.firstPerson, walk, look]);

  // --- first person HUD ----------------------------------------------------
  const env = props.personEnvironment;
  const compass = bearingToCompass(cam.bearing);

  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="absolute inset-0 h-full w-full" />

      {!styleReady ? (
        <div className="absolute inset-0 flex items-center justify-center bg-abyss/70">
          <div className="flex items-center gap-3 text-mist">
            <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" />
            <span className="text-xs uppercase tracking-[0.2em]">Loading terrain</span>
          </div>
        </div>
      ) : null}

      {props.firstPerson ? (
        <div
          className="absolute inset-0 z-10 cursor-grab active:cursor-grabbing"
          style={{ touchAction: "none" }}
          onPointerDown={startLook}
          onPointerMove={moveLook}
          onPointerUp={endLook}
          onPointerCancel={endLook}
          role="presentation"
          aria-label="Drag to look around the ground view"
        />
      ) : null}

      {/* drop-the-person card */}
      {props.mode === "person" && !props.firstPerson ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-28 z-20 flex justify-center px-3 md:bottom-24">
          <div className="glass pointer-events-auto flex max-w-sm items-center gap-3 rounded-xl px-3 py-2.5 shadow-2xl">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-foam">Drag the pin to where you want to stand</p>
              <p className="text-[10px] leading-snug text-mist/70">Drop it in, then the camera tilts low over the terrain with a horizon.</p>
            </div>
            <button
              type="button"
              onClick={props.onDropPerson}
              className="shrink-0 rounded-lg bg-aqua px-3 py-1.5 text-[11px] font-semibold text-abyss transition hover:brightness-110"
            >
              Stand here
            </button>
          </div>
        </div>
      ) : null}

      {/* add-site hint */}
      {props.mode === "add" ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-28 z-20 flex justify-center px-3 md:bottom-24">
          <div className="glass rounded-xl px-3 py-2 text-[11px] text-foam">Tap the map to place the new site…</div>
        </div>
      ) : null}

      {/* Country totals line: GBIF counts for the whole country at the map
          centre, including records GBIF holds without coordinates. */}
      {occ.country && !props.firstPerson ? (
        <div className="pointer-events-none absolute left-2 top-[92px] z-20 max-w-[92vw] lg:left-[268px] lg:top-[74px]">
          <div className="glass rounded-lg px-2.5 py-1.5 text-[10px] leading-tight text-mist">
            <span className="font-semibold text-foam">{occ.country.name}</span>
            <span> · {(occ.totals?.records ?? 0).toLocaleString()} records</span>
            <span className="text-mist/70"> · {(occ.totals?.withCoordinates ?? 0).toLocaleString()} with coordinates</span>
            <div className="mt-0.5 text-[8px] uppercase tracking-wider text-mist/45">GBIF occurrence index · 0.5° dots</div>
          </div>
        </div>
      ) : null}

      {/* The index fetch failed or came back empty. One line says so, because
          a blank map would otherwise look like empty water. */}
      {occ.error ? (
        <div className="pointer-events-none absolute left-2 top-[92px] z-20 max-w-[92vw] lg:left-[268px] lg:top-[74px]">
          <div className="glass rounded-lg px-2.5 py-1.5 text-[10px] leading-tight text-rose" role="status">
            The GBIF occurrence index could not be loaded, so no dots and no country totals are shown.
          </div>
        </div>
      ) : null}

      {/* first person HUD */}
      {props.firstPerson && props.person ? (
        <div className="absolute left-3 top-16 z-20 w-[268px] max-w-[calc(100vw-1.5rem)]">
          <div className="glass rounded-xl p-3 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[10px] uppercase tracking-[0.16em] text-aqua">On the ground</div>
                <div className="tabular text-[11px] text-foam">{formatCoord(props.person.lat, props.person.lon)}</div>
                <div className="tabular text-[10px] text-mist/70">
                  {cam.elevation != null ? `${cam.elevation} m elevation` : "elevation loading"} · {Math.round(cam.zoom * 10) / 10} zoom
                </div>
              </div>
              <div className="flex flex-col items-center">
                <div className="relative h-9 w-9 rounded-full border border-line">
                  <div className="absolute inset-0 flex items-center justify-center text-[9px] text-mist" style={{ transform: `rotate(${-cam.bearing}deg)` }}>
                    <span className="absolute top-0.5 font-semibold text-aqua">N</span>
                    <span className="h-full w-px bg-line" />
                  </div>
                </div>
                <span className="tabular mt-0.5 text-[9px] text-mist/70">{compass} {Math.round(cam.bearing)}°</span>
              </div>
            </div>

            <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 border-t border-line/70 pt-2 text-[10px]">
              <span className="text-mist/70">Air</span>
              <span className="tabular text-right text-foam">{env?.current.airTempC != null ? `${env.current.airTempC.toFixed(1)} °C` : "—"}</span>
              <span className="text-mist/70">Water (SST)</span>
              <span className="tabular text-right text-foam">{env?.current.waterTempC != null ? `${env.current.waterTempC.toFixed(1)} °C` : "inland"}</span>
              <span className="text-mist/70">Wind</span>
              <span className="tabular text-right text-foam">{env?.current.windKph != null ? `${env.current.windKph.toFixed(0)} km/h` : "—"}</span>
              <span className="text-mist/70">UV now</span>
              <span className="tabular text-right text-foam">{env?.current.uvIndex != null ? env.current.uvIndex.toFixed(1) : "—"}</span>
            </div>
            <p className="mt-1.5 text-[9px] leading-snug text-mist/50">
              {props.personEnvLoading
                ? "fetching live conditions…"
                : props.personEnvError
                  ? props.personEnvError
                  : env
                    ? `Open-Meteo · updated ${new Date(env.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                    : "no live data"}
            </p>

            <div className="mt-2 flex items-center gap-1.5">
              <button type="button" onClick={() => walk(8)} aria-label="Walk forward" className="flex-1 rounded-md border border-line bg-deep/70 py-1.5 text-[11px] text-foam hover:border-aqua/60">↑ Walk</button>
              <button type="button" onClick={() => walk(-8)} aria-label="Walk back" className="rounded-md border border-line bg-deep/70 px-2 py-1.5 text-[11px] text-foam hover:border-aqua/60">↓</button>
              <button type="button" onClick={() => look(0, -20)} aria-label="Look left" className="rounded-md border border-line bg-deep/70 px-2 py-1.5 text-[11px] text-foam hover:border-aqua/60">←</button>
              <button type="button" onClick={() => look(0, 20)} aria-label="Look right" className="rounded-md border border-line bg-deep/70 px-2 py-1.5 text-[11px] text-foam hover:border-aqua/60">→</button>
              <button type="button" onClick={() => look(8, 0)} aria-label="Look up" className="rounded-md border border-line bg-deep/70 px-2 py-1.5 text-[11px] text-foam hover:border-aqua/60">⌃</button>
              <button type="button" onClick={() => look(-8, 0)} aria-label="Look down" className="rounded-md border border-line bg-deep/70 px-2 py-1.5 text-[11px] text-foam hover:border-aqua/60">⌄</button>
            </div>
            <StreetPhoto lat={props.person.lat} lon={props.person.lon} />
            <button
              type="button"
              onClick={() => props.onWaterHere(props.person!.lat, props.person!.lon)}
              className="mt-1.5 w-full rounded-md border border-line bg-deep/70 py-1.5 text-[10px] text-foam hover:border-aqua/60"
            >
              Water body at this point
            </button>
            <button type="button" onClick={props.onExitFirstPerson} className="mt-1.5 w-full rounded-md border border-line/80 py-1.5 text-[10px] uppercase tracking-[0.14em] text-mist hover:border-rose/50 hover:text-rose">
              Back to globe
            </button>
            <p className="mt-1 text-center text-[9px] text-mist/40">drag to look · W/S walk · A/D strafe · Q/E turn · Esc out</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
