import type { Map as MapLibreMap } from "maplibre-gl";
import { EVIDENCE } from "@/lib/evidence";
import { HEATMAP_RAMPS, heatmapPaintExpression } from "@/lib/heatmap";
import { HEATMAP_FIELD_LAYERS, type HeatmapFieldLayer } from "@/lib/live/field";

// 1 × 1 transparent PNG. The bloom ImageSource is replaced with the computed
// NDCI raster at runtime; shipping a placeholder keeps the style valid first.
const TRANSPARENT_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// Camera pins stay neutral so they cannot be confused with a data dot. The
// data colours are fixed: blue = water with data, green = habitat records,
// orange = hotspot today, grey = no data or cloud.
const STATE_COLOR = [
  "match",
  ["get", "state"],
  "live",
  "#e8f5f7",
  "snapshot",
  "#94a3b8",
  "unavailable",
  "#64748b",
  "#94a3b8",
] as any;

const SITE_COLOR = "#38bdf8";
const HABITAT_COLOR = "#22c55e";
const HOTSPOT_COLOR = "#f97316";
const AREA_COLOR = HABITAT_COLOR;

// A live feed is materially bigger and brighter than a still. The labels are
// still present for every state, but snapshots and failures recede.
const CAMERA_RADIUS = ["match", ["get", "state"], "live", 7.5, "snapshot", 3.2, "unavailable", 3, 3.4] as any;
const CAMERA_OPACITY = ["match", ["get", "state"], "live", 1, "snapshot", 0.48, "unavailable", 0.38, 0.55] as any;
const CAMERA_STROKE = ["match", ["get", "state"], "live", 2, "snapshot", 0.8, "unavailable", 0.8, 0.8] as any;
const CAMERA_BADGE_SIZE = ["match", ["get", "state"], "live", 9, "snapshot", 7, "unavailable", 7, 7] as any;
const CAMERA_BADGE_OPACITY = ["match", ["get", "state"], "live", 1, "snapshot", 0.55, "unavailable", 0.5, 0.7] as any;

/**
 * Add every data source and layer once the style is loaded. The layer ids and
 * colours live here so the map, the panel and the dot key read one source.
 */
export function installMapLayers(map: MapLibreMap): void {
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

  // Species niche: one species at a time. The fill is the 5° environment layer
  // (WOA18 salinity and temperature plus the solar season); the dots are its
  // cleaned occurrence records. They are separate layers with separate
  // meanings and are never merged into one number. Both start hidden.
  map.addSource("niche-cells", {
    type: "geojson",
    attribution: "Species niche: NOAA World Ocean Atlas 2018 (salinity, temperature) · records GBIF + OBIS",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer({
    id: "niche-fill",
    type: "fill",
    source: "niche-cells",
    layout: { visibility: "none" },
    paint: {
      // Low alpha keeps the imagery and every other dot readable, including at
      // 390 px, where a strong wash would hide the coast.
      "fill-color": [
        "interpolate",
        ["linear"],
        ["get", "fit"],
        0.3,
        "rgba(34,197,94,0)",
        0.45,
        "rgba(34,197,94,0.08)",
        0.6,
        "rgba(34,197,94,0.18)",
        0.8,
        "rgba(74,222,128,0.28)",
        1,
        "rgba(134,239,172,0.38)",
      ],
      // A square is painted for the water it holds, not for its whole box. A
      // mostly-land cell fades toward transparent; the strongest cells keep the
      // 0.38 alpha cap above. This is a faded grid, not a coastline.
      "fill-opacity": ["interpolate", ["linear"], ["get", "waterFraction"], 0.12, 0.2, 0.5, 0.55, 0.8, 0.85, 1, 1],
      "fill-outline-color": "rgba(0,0,0,0)",
    },
  });
  map.addSource("niche-records", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer({
    id: "niche-record-halo",
    type: "circle",
    source: "niche-records",
    layout: { visibility: "none" },
    paint: {
      "circle-radius": 6,
      "circle-color": "#c084fc",
      "circle-opacity": 0.16,
      "circle-blur": 1,
    },
  });
  map.addLayer({
    id: "niche-record-points",
    type: "circle",
    source: "niche-records",
    layout: { visibility: "none" },
    paint: {
      "circle-radius": 3,
      "circle-color": "#c084fc",
      "circle-stroke-color": "#1b1030",
      "circle-stroke-width": 0.8,
      "circle-opacity": 0.95,
    },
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
      "circle-color": HABITAT_COLOR,
      "circle-opacity": 0.14,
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
      "circle-color": HABITAT_COLOR,
      "circle-stroke-color": "#04140a",
      "circle-stroke-width": 0.8,
      "circle-opacity": 0.9,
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
      "circle-stroke-color": "#d9ffe8",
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
      "circle-color": HABITAT_COLOR,
      "circle-opacity": 0.62,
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
      "circle-color": SITE_COLOR,
      "circle-opacity": 0.18,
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
      "circle-stroke-color": SITE_COLOR,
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

  // Today's algal hotspots. One orange dot per place, always the same source
  // as the hotspot panel: the daily briefing route.
  map.addSource("hotspots", {
    type: "geojson",
    attribution: "Daily hotspot list: Open-Meteo + Groq words",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer({
    id: "hotspot-halo",
    type: "circle",
    source: "hotspots",
    layout: { visibility: "none" },
    paint: {
      "circle-radius": 16,
      "circle-color": HOTSPOT_COLOR,
      "circle-opacity": 0.2,
      "circle-blur": 1,
    },
  });
  map.addLayer({
    id: "hotspot-points",
    type: "circle",
    source: "hotspots",
    layout: { visibility: "none" },
    paint: {
      "circle-radius": 8,
      "circle-color": HOTSPOT_COLOR,
      "circle-stroke-color": "#1a0b00",
      "circle-stroke-width": 1.4,
      "circle-opacity": 1,
    },
  });
  map.addLayer({
    id: "hotspot-labels",
    type: "symbol",
    source: "hotspots",
    minzoom: 2.4,
    layout: {
      "text-field": ["get", "name"],
      "text-size": 10,
      "text-offset": [0, 1.3],
      "text-anchor": "top",
      "text-font": ["Noto Sans Regular"],
      "text-allow-overlap": false,
      visibility: "none",
    },
    paint: {
      "text-color": "#ffd2a8",
      "text-halo-color": "#04070c",
      "text-halo-width": 1.5,
    },
  });

  // Active tropical systems. An open ring, not a filled data dot, so the four
  // dot colours keep their one meaning. The NHC feed covers three basins.
  map.addSource("storms", {
    type: "geojson",
    attribution: "Tropical systems: NOAA National Hurricane Center",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer({
    id: "storm-halo",
    type: "circle",
    source: "storms",
    layout: { visibility: "none" },
    paint: {
      "circle-radius": 18,
      "circle-color": "#ef4444",
      "circle-opacity": 0.12,
      "circle-blur": 1,
    },
  });
  map.addLayer({
    id: "storm-ring",
    type: "circle",
    source: "storms",
    layout: { visibility: "none" },
    paint: {
      "circle-radius": 8,
      "circle-color": "rgba(0,0,0,0)",
      "circle-stroke-color": "#f87171",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: "storm-labels",
    type: "symbol",
    source: "storms",
    minzoom: 1.8,
    layout: {
      "text-field": ["get", "name"],
      "text-size": 10,
      "text-offset": [0, 1.5],
      "text-anchor": "top",
      "text-font": ["Noto Sans Regular"],
      "text-allow-overlap": false,
      visibility: "none",
    },
    paint: {
      "text-color": "#ffd7d7",
      "text-halo-color": "#04070c",
      "text-halo-width": 1.5,
    },
  });

  // Environmental heatmaps. One fill layer per field, above the bloom raster
  // and below the arrows and evidence dots. A cell with no value is absent from
  // the source, so it stays blank instead of being painted as zero.
  for (const layer of HEATMAP_FIELD_LAYERS) {
    const ramp = HEATMAP_RAMPS[layer];
    map.addSource(`${layer}-heat`, {
      type: "geojson",
      attribution: ramp.source,
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer({
      id: `${layer}-heat`,
      type: "fill",
      source: `${layer}-heat`,
      layout: { visibility: "none" },
      paint: {
        // Chlorophyll is a step on the real mg/m³ value (fixed classes in
        // lib/heatmap.ts), so one colour means one concentration everywhere.
        "fill-color": heatmapPaintExpression(layer) as any,
        "fill-opacity": 0.62,
        "fill-outline-color": "rgba(0,0,0,0)",
      } as any,
    });
  }

  // Weather fields. These are GeoJSON symbol layers, drawn by the map canvas,
  // not DOM nodes. One source per layer; the data is replaced after a debounced
  // viewport read. They sit above the heatmaps and below the evidence dots.
  map.addSource("wind-field", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer(
    {
      id: "wind-field-arrows",
      type: "symbol",
      source: "wind-field",
      layout: {
        visibility: "none",
        "text-field": "▲",
        "text-size": ["interpolate", ["linear"], ["get", "speed"], 0, 11, 15, 15, 30, 20, 50, 25, 80, 30],
        "text-rotate": ["get", "rot"],
        "text-rotation-alignment": "map",
        "text-offset": [0, -0.9],
        "text-allow-overlap": true,
        "text-ignore-placement": true,
        "text-font": ["Noto Sans Regular"],
      },
      paint: {
        "text-color": ["interpolate", ["linear"], ["get", "speed"], 0, "#bfdbfe", 15, "#38bdf8", 30, "#fbbf24", 50, "#ef4444"],
        "text-halo-color": "#04121b",
        "text-halo-width": 1.5,
        "text-opacity": 1,
      },
    },
    "evidence-halo",
  );

  map.addSource("temp-field", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer(
    {
      id: "temp-field-labels",
      type: "symbol",
      source: "temp-field",
      layout: {
        visibility: "none",
        "text-field": ["get", "label"],
        "text-size": 10,
        "text-offset": [0, 0.9],
        "text-allow-overlap": true,
        "text-ignore-placement": true,
        "text-font": ["Noto Sans Regular"],
      },
      paint: {
        "text-color": ["interpolate", ["linear"], ["get", "temp"], -30, "#bfdbfe", -5, "#7dd3fc", 10, "#e8f5f7", 25, "#fbbf24", 40, "#ef4444"],
        "text-halo-color": "#04121b",
        "text-halo-width": 1.7,
        "text-opacity": 0.9,
      },
    },
    "evidence-halo",
  );

  map.addSource("current-field", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer(
    {
      id: "current-field-arrows",
      type: "symbol",
      source: "current-field",
      layout: {
        visibility: "none",
        "text-field": "▲",
        "text-size": ["interpolate", ["linear"], ["get", "speed"], 0, 10, 1, 14, 3, 19, 6, 23],
        "text-rotate": ["get", "rot"],
        "text-rotation-alignment": "map",
        "text-offset": [0, 1.8],
        "text-allow-overlap": true,
        "text-ignore-placement": true,
        "text-font": ["Noto Sans Regular"],
      },
      paint: {
        "text-color": "#7dffe7",
        "text-halo-color": "#04201f",
        "text-halo-width": 1.5,
        "text-opacity": 0.92,
      },
    },
    "evidence-halo",
  );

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
}
