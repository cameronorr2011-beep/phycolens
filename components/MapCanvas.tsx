"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import maplibregl from "maplibre-gl";
import StreetPhoto from "./StreetPhoto";
import "maplibre-gl/dist/maplibre-gl.css";
import { bearingToCompass, formatCoord, offsetPoint } from "@/lib/geo";
import type { EnvironmentSnapshot, SiteListItem } from "@/lib/types";
import type { Storm, WeatherLayers } from "@/lib/live/layers";
import { compassWord } from "@/lib/live/layers";
import { EVIDENCE, EVIDENCE_META } from "@/lib/evidence";
import { liveStateLabel, type CameraLiveness, type LiveCamera } from "@/lib/live-cameras";
import { FIELD_LAYERS, type FieldAnswer, type FieldBbox, type FieldLayer } from "@/lib/live/field";
import { fetchField } from "@/lib/live/field-client";
import { useOccurrenceLayer } from "./useOccurrenceLayer";
import { installMapLayers } from "./map-layers";

export type MapMode = "explore" | "find" | "person" | "add";

type FieldState = { status: "idle" | "loading" | "ready" | "empty" | "error"; data: FieldAnswer | null };
const FIELD_IDS: Record<FieldLayer, { source: string; layer: string }> = {
  wind: { source: "wind-field", layer: "wind-field-arrows" },
  temperature: { source: "temp-field", layer: "temp-field-labels" },
  currents: { source: "current-field", layer: "current-field-arrows" },
};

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

/** One 0.5° GBIF cell under a click: records, main taxon and country. */
export interface OccurrenceCellNote {
  n: number;
  t: string;
  c: string | null;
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
  /** A cell note never replaces the point read; it travels with it. */
  onPickPoint: (lat: number, lon: number, elevation: number | null, cell: OccurrenceCellNote | null) => void;
  onAddPoint: (lat: number, lon: number) => void;
  onPersonMove: (lat: number, lon: number, elevation: number | null) => void;
  onDropPerson: () => void;
  onExitFirstPerson: () => void;
  onCamera?: (c: { lat: number; lon: number; zoom: number; pitch: number; bearing: number }) => void;
  cameras: LiveCamera[];
  liveness: Record<string, CameraLiveness>;
  liveOnly: boolean;
  selectedCameraId: string | null;
  evidenceVisible: boolean;
  evidenceGenus: string;
  areaClusterIndices: number[];
  selectedClusterIndex: number | null;
  /** Today's algal hotspots. Orange dots, one per place, clickable. */
  hotspots: { name: string; lat: number; lon: number; why: string; date: string }[];
  hotspotsOn: boolean;
  /** Active tropical systems from NOAA NHC, drawn as rings, never as data dots. */
  storms?: Storm[];
  stormsOn?: boolean;
  /** Human note from the NHC read, shown when the storm layer has nothing to draw. */
  stormNote?: string | null;
  stormUpdatedAt?: string | null;
  /** Wind, current and surface temperature at the point the panel is reading. */
  conditions?: WeatherLayers | null;
  windOn?: boolean;
  currentsOn?: boolean;
  surfaceTempOn?: boolean;
  bloom: { dataUrl: string; bbox: [number, number, number, number]; visible: boolean } | null;
  onSelectCamera: (id: string) => void;
  onSelectCluster: (index: number) => void;
  onSelectHotspot: (index: number) => void;
  /** Open the water-body panel for the point he is standing on. */
  onWaterHere: (lat: number, lon: number) => void;
  onBloomError?: (message: string | null) => void;
}

const IMAGERY_TILES = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
// Proxied through /api/dem so the tiles arrive same-origin with CORS headers.
const DEM_TILES = "/api/dem/{z}/{x}/{y}";
const VECTOR_TILES = "https://tiles.openfreemap.org/planet";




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

function fieldTime(value: string | null): string {
  if (!value) return "time not given";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().slice(11, 16)} UTC`;
}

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
  const conditionMarkerRef = useRef<maplibregl.Marker | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const loadedRef = useRef(false);
  const prevFirstPerson = useRef(false);
  const [ready, setReady] = useState(false);
  // The style is usable well before every first tile arrives, so the veil clears
  // on style load instead of holding a dimmed map for seconds.
  const [styleReady, setStyleReady] = useState(false);
  const [cam, setCam] = useState({ zoom: 1.4, pitch: 0, bearing: 0, elevation: null as number | null, lat: 0, lon: 0 });
  const [fields, setFields] = useState<Record<FieldLayer, FieldState>>({
    wind: { status: "idle", data: null },
    temperature: { status: "idle", data: null },
    currents: { status: "idle", data: null },
  });
  const fieldAbortRef = useRef<Partial<Record<FieldLayer, AbortController>>>({});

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

      installMapLayers(map);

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

    const showStormPopup = (feature: maplibregl.MapGeoJSONFeature, lngLat: { lng: number; lat: number }) => {
      const popup = popupRef.current;
      if (!popup) return;
      const p = feature.properties as any;
      const name = String(p.name ?? "Tropical system").replace(/[<>&]/g, "");
      const category = String(p.category ?? "tropical system").replace(/[<>&]/g, "");
      const wind = Number(p.wind);
      const time = typeof p.time === "string" && p.time ? `${p.time.slice(0, 16).replace("T", " ")} UTC` : "time not given";
      popup
        .setLngLat(lngLat)
        .setHTML(
          `<div style="font-weight:600;margin-bottom:2px">${name}</div>` +
            `<div style="color:#fca5a5;font-size:11px">${category}${Number.isFinite(wind) ? ` · ${Math.round(wind)} km/h` : ""}</div>` +
            `<div style="color:#9dbac4;font-size:10px">${time} · NOAA NHC</div>`,
        )
        .addTo(map);
    };

    map.on("click", (e) => {
      const storm = cb.current.stormsOn && map.getLayer("storm-ring")
        ? map.queryRenderedFeatures(e.point, { layers: ["storm-ring"] })[0]
        : undefined;
      if (storm) {
        showStormPopup(storm, e.lngLat);
        return;
      }
      const camera = map.queryRenderedFeatures(e.point, { layers: ["live-camera-points"] })[0];
      if (camera?.properties?.id) {
        cb.current.onSelectCamera(String(camera.properties.id));
        return;
      }
      if (cb.current.hotspotsOn) {
        const spot = map.queryRenderedFeatures(e.point, { layers: ["hotspot-points"] })[0];
        if (spot?.properties?.hi != null) {
          cb.current.onSelectHotspot(Number(spot.properties.hi));
          return;
        }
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
      // A cyan cell is a note on the same point read, never a replacement.
      const cellFeature = map.getLayer("occ-cells")
        ? map.queryRenderedFeatures(e.point, { layers: ["occ-cells"] })[0]
        : undefined;
      const cellProps = cellFeature?.properties as { n?: unknown; t?: unknown; c?: unknown } | undefined;
      const cellN = Number(cellProps?.n);
      const cell: OccurrenceCellNote | null =
        Number.isFinite(cellN) && cellN > 0
          ? {
              n: cellN,
              t: typeof cellProps?.t === "string" ? cellProps.t : "",
              c: typeof cellProps?.c === "string" ? cellProps.c : null,
            }
          : null;
      if (modeRef.current === "find") cb.current.onPickPoint(e.lngLat.lat, e.lngLat.lng, elevAt(map, e.lngLat.lat, e.lngLat.lng), cell);
      else if (modeRef.current === "add") cb.current.onAddPoint(e.lngLat.lat, e.lngLat.lng);
      else if (modeRef.current === "person") cb.current.onPersonMove(e.lngLat.lat, e.lngLat.lng, elevAt(map, e.lngLat.lat, e.lngLat.lng));
      // A normal map click reads the point. Bloom and weather follow on their
      // own, so a reader never needs a mode button first.
      else cb.current.onPickPoint(e.lngLat.lat, e.lngLat.lng, elevAt(map, e.lngLat.lat, e.lngLat.lng), cell);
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

    map.on("mousemove", "hotspot-points", (e) => {
      const feature = e.features?.[0];
      if (!feature || !popupRef.current) return;
      map.getCanvas().style.cursor = "pointer";
      const properties = feature.properties as any;
      popupRef.current
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-weight:600;margin-bottom:2px">${String(properties.name).replace(/[<>&]/g, "")}</div>` +
            `<div style="color:#9dbac4;font-size:11px">${String(properties.date)} · algal hotspot</div>` +
            `<div style="color:#f97316;font-size:10px">click for the reason</div>`,
        )
        .addTo(map);
    });
    map.on("mouseleave", "hotspot-points", () => {
      map.getCanvas().style.cursor = "";
      popupRef.current?.remove();
    });

    map.on("mousemove", "storm-ring", (e) => {
      const feature = e.features?.[0];
      if (!feature) return;
      map.getCanvas().style.cursor = "pointer";
      showStormPopup(feature, e.lngLat);
    });
    map.on("mouseleave", "storm-ring", () => {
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
      const visibility = "visible";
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
  }, [props.cameras, props.liveness, props.liveOnly, ready]);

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

  // --- algal hotspots ------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const source = map.getSource("hotspots") as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      source.setData({
        type: "FeatureCollection",
        features: props.hotspots.map((spot, index) => ({
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: [spot.lon, spot.lat] },
          properties: { hi: index, name: spot.name, why: spot.why, date: spot.date },
        })),
      } as any);
      const visibility = props.hotspotsOn && props.hotspots.length ? "visible" : "none";
      for (const layer of ["hotspot-halo", "hotspot-points", "hotspot-labels"]) {
        if (map.getLayer(layer)) map.setLayoutProperty(layer, "visibility", visibility);
      }
    };
    if (loadedRef.current) apply();
    else map.once("load", apply);
  }, [props.hotspots, props.hotspotsOn, ready]);

  // --- tropical systems ----------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const source = map.getSource("storms") as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      const storms = props.storms ?? [];
      source.setData({
        type: "FeatureCollection",
        features: storms.map((storm) => ({
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: [storm.lon ?? 0, storm.lat ?? 0] },
          properties: {
            id: storm.id,
            name: storm.name,
            classification: storm.classification,
            category: storm.classification,
            wind: storm.maxWindKph,
            pressure: storm.pressureHpa,
            time: storm.updatedAt,
          },
        })),
      } as any);
      const visibility = props.stormsOn && storms.length ? "visible" : "none";
      for (const layer of ["storm-halo", "storm-ring", "storm-labels"]) {
        if (map.getLayer(layer)) map.setLayoutProperty(layer, "visibility", visibility);
      }
    };
    if (loadedRef.current) apply();
    else map.once("load", apply);
  }, [props.storms, props.stormsOn, ready]);

  // --- wind, current and sea-temperature marker at the read point -----------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const c = props.conditions?.current;
    const show = c != null && (props.windOn || props.currentsOn || props.surfaceTempOn);
    if (!show || !c) {
      conditionMarkerRef.current?.remove();
      conditionMarkerRef.current = null;
      return;
    }
    const windTo = c.windDirDeg != null ? (c.windDirDeg + 180) % 360 : null;
    const rows: string[] = [];
    if (props.windOn && c.windKph != null) {
      rows.push(
        `<div style="display:flex;align-items:center;gap:4px"><span style="display:inline-block;transform:rotate(${windTo ?? 0}deg);color:#38bdf8;font-size:13px;line-height:1">↑</span><span>wind ${Math.round(c.windKph)} km/h ${compassWord(c.windDirDeg) ?? ""}</span></div>`,
      );
    }
    if (props.currentsOn && c.currentKph != null) {
      rows.push(
        `<div style="display:flex;align-items:center;gap:4px"><span style="display:inline-block;transform:rotate(${c.currentDirDeg ?? 0}deg);color:#7dffe7;font-size:13px;line-height:1">↑</span><span>current ${c.currentKph.toFixed(1)} km/h ${compassWord(c.currentDirDeg) ?? ""}</span></div>`,
      );
    }
    if (props.surfaceTempOn) {
      const temp = c.sstC != null ? `${c.sstC.toFixed(1)} °C sea` : c.airTempC != null ? `${c.airTempC.toFixed(1)} °C air` : null;
      if (temp) rows.push(`<div style="color:#e8f5f7">surface ${temp}</div>`);
    }
    if (!rows.length) {
      conditionMarkerRef.current?.remove();
      conditionMarkerRef.current = null;
      return;
    }
    const html = `<div class="glass rounded-md px-1.5 py-1 text-[9px] leading-tight text-mist shadow-lg">${rows.join("")}</div>`;
    if (!conditionMarkerRef.current) {
      const el = document.createElement("div");
      el.className = "pointer-events-none";
      el.innerHTML = html;
      conditionMarkerRef.current = new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -8] })
        .setLngLat([props.conditions!.lon, props.conditions!.lat])
        .addTo(map);
    } else {
      conditionMarkerRef.current.getElement().innerHTML = html;
      conditionMarkerRef.current.setLngLat([props.conditions!.lon, props.conditions!.lat]);
    }
  }, [props.conditions, props.windOn, props.currentsOn, props.surfaceTempOn, ready]);

  // --- map-wide wind, temperature and current fields ----------------------
  // One debounced read per active layer for the visible box. The browser and
  // server both cache for 30 minutes; no layer off means no request at all.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const active: FieldLayer[] = [];
    if (props.windOn) active.push("wind");
    if (props.surfaceTempOn) active.push("temperature");
    if (props.currentsOn) active.push("currents");

    // Clear every layer that is now off before any request can start.
    const next: Record<FieldLayer, FieldState> = { ...fields };
    let changed = false;
    for (const layer of FIELD_LAYERS) {
      if (active.includes(layer)) continue;
      fieldAbortRef.current[layer]?.abort();
      fieldAbortRef.current[layer] = undefined;
      const ids = FIELD_IDS[layer];
      const source = map.getSource(ids.source) as maplibregl.GeoJSONSource | undefined;
      source?.setData({ type: "FeatureCollection", features: [] } as any);
      if (map.getLayer(ids.layer)) map.setLayoutProperty(ids.layer, "visibility", "none");
      if (next[layer].status !== "idle" || next[layer].data) {
        next[layer] = { status: "idle", data: null };
        changed = true;
      }
    }
    if (changed) setFields(next);
    if (!active.length) return;

    let cancelled = false;
    let timer: number | null = null;

    const load = async () => {
      if (cancelled) return;
      const bounds = map.getBounds();
      const bbox: FieldBbox = [
        Math.max(-180, Math.min(180, bounds.getWest())),
        Math.max(-85, Math.min(85, bounds.getSouth())),
        Math.max(-180, Math.min(180, bounds.getEast())),
        Math.max(-85, Math.min(85, bounds.getNorth())),
      ];
      const zoom = map.getZoom();
      await Promise.all(
        active.map(async (layer) => {
          const ids = FIELD_IDS[layer];
          fieldAbortRef.current[layer]?.abort();
          const controller = new AbortController();
          fieldAbortRef.current[layer] = controller;
          if (map.getLayer(ids.layer)) map.setLayoutProperty(ids.layer, "visibility", "none");
          setFields((previous) => ({ ...previous, [layer]: { status: "loading", data: null } }));
          try {
            const data = await fetchField(layer, bbox, zoom, controller.signal, map.getCanvas().clientWidth || 1280);
            if (cancelled || controller.signal.aborted) return;
            const features = data.points.map((point) => ({
              type: "Feature" as const,
              geometry: { type: "Point" as const, coordinates: [point.lon, point.lat] },
              properties:
                layer === "temperature"
                  ? { temp: point.value, label: `${Math.round(point.value)}°` }
                  : { speed: point.value, rot: point.direction ?? 0 },
            }));
            const source = map.getSource(ids.source) as maplibregl.GeoJSONSource | undefined;
            source?.setData({ type: "FeatureCollection", features } as any);
            if (map.getLayer(ids.layer)) {
              map.setLayoutProperty(ids.layer, "visibility", features.length ? "visible" : "none");
            }
            setFields((previous) => ({
              ...previous,
              [layer]: { status: features.length ? "ready" : "empty", data },
            }));
          } catch (error) {
            if (cancelled || controller.signal.aborted || (error as Error).name === "AbortError") return;
            if (map.getLayer(ids.layer)) map.setLayoutProperty(ids.layer, "visibility", "none");
            setFields((previous) => ({ ...previous, [layer]: { status: "error", data: null } }));
          }
        }),
      );
    };

    const schedule = () => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(), 450);
    };
    schedule();
    map.on("moveend", schedule);
    map.on("zoomend", schedule);
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
      map.off("moveend", schedule);
      map.off("zoomend", schedule);
      for (const layer of active) fieldAbortRef.current[layer]?.abort();
    };
    // `fields` is deliberately not a dependency: this effect owns the clear.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, props.windOn, props.surfaceTempOn, props.currentsOn]);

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
        <span class="flex h-8 w-8 items-center justify-center rounded-full border-2 border-[#e8f5f7] bg-panel/95 shadow-[0_0_16px_rgba(232,245,247,0.55)]">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#e8f5f7" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 21s7-6.3 7-11a7 7 0 1 0-14 0c0 4.7 7 11 7 11z"></path><circle cx="12" cy="10" r="2.4"></circle>
          </svg>
        </span>
        <span class="mt-0.5 h-3 w-px bg-[#e8f5f7]/70"></span>`;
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

  // --- first person HUD and the field legend -------------------------------
  const env = props.personEnvironment;
  const compass = bearingToCompass(cam.bearing);
  const fieldLegend = [
    { layer: "wind" as const, title: "Wind", unit: "km/h", on: props.windOn },
    { layer: "temperature" as const, title: "Air temp", unit: "°C", on: props.surfaceTempOn },
    { layer: "currents" as const, title: "Currents", unit: "km/h", on: props.currentsOn },
  ].filter((entry) => entry.on);
  const showLegend = fieldLegend.length > 0 || props.stormsOn;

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

      {showLegend ? (
        <div className="pointer-events-none absolute bottom-16 right-2 z-20 w-[150px] sm:w-[188px]">
          <div className="glass rounded-lg px-2 py-1.5 text-[8px] leading-snug text-mist shadow-lg">
            <div className="mb-1 text-[8px] uppercase tracking-[0.14em] text-mist/55">Weather on map</div>
            {fieldLegend.map((entry) => {
              const state = fields[entry.layer];
              const detail =
                state.status === "loading"
                  ? "reading…"
                  : state.status === "ready" && state.data
                    ? `${state.data.points.length} points · ${fieldTime(state.data.updatedAt)}`
                    : state.data?.note ?? (state.status === "error" ? "No answer for this view." : "No data for this view.");
              const dot = entry.layer === "wind" ? "#38bdf8" : entry.layer === "temperature" ? "#e8f5f7" : "#7dffe7";
              return (
                <div key={entry.layer} className="mt-1 first:mt-0">
                  <div className="flex items-center gap-1 font-medium text-foam/90">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: dot }} aria-hidden />
                    {entry.title} <span className="font-normal text-mist/50">{entry.unit}</span>
                  </div>
                  <div className={state.status === "empty" || state.status === "error" ? "text-amber-200/75" : "text-mist/55"}>{detail}</div>
                </div>
              );
            })}
            {props.stormsOn ? (
              <div className="mt-1 first:mt-0">
                <div className="flex items-center gap-1 font-medium text-foam/90">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#f87171]" aria-hidden />
                  Storms <span className="font-normal text-mist/50">NHC</span>
                </div>
                <div className={props.storms?.length ? "text-mist/55" : "text-amber-200/75"}>
                  {props.storms?.length
                    ? `${props.storms.length} active · ${fieldTime(props.stormUpdatedAt ?? null)}`
                    : props.stormNote ?? "No active tropical systems in the NHC basins."}
                </div>
              </div>
            ) : null}
            <div className="mt-1 border-t border-line/40 pt-1 text-[7px] text-mist/40">Keyless · Open-Meteo / NOAA NHC</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
