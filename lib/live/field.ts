/**
 * Shared grid and request shape for the weather field drawn on the map.
 *
 * The same coarse grid is used by the server route and the browser cache, so a
 * viewport asks for the same points and one point is never fetched twice. Every
 * source is keyless and lives in lib/live/endpoints.ts.
 *
 * Arrow layers (wind, air temperature, currents) and heatmap layers (sea-surface
 * temperature, chlorophyll, environmental suitability) share the grid. A phone
 * gets fewer cells than a wide screen, and the answer carries the cell size so
 * the legend can print it.
 */
import { KEYLESS_ENDPOINTS } from "./endpoints";

export type ArrowFieldLayer = "wind" | "temperature" | "currents";
export type HeatmapFieldLayer = "sst" | "chlorophyll" | "suitability";
export type FieldLayer = ArrowFieldLayer | HeatmapFieldLayer;

export const ARROW_FIELD_LAYERS: ArrowFieldLayer[] = ["wind", "temperature", "currents"];
export const HEATMAP_FIELD_LAYERS: HeatmapFieldLayer[] = ["sst", "chlorophyll", "suitability"];
export const FIELD_LAYERS: FieldLayer[] = [...ARROW_FIELD_LAYERS, ...HEATMAP_FIELD_LAYERS];

export function isFieldLayer(value: string | null): value is FieldLayer {
  return value === "wind" || value === "temperature" || value === "currents" || value === "sst" || value === "chlorophyll" || value === "suitability";
}

export function isHeatmapLayer(layer: FieldLayer): layer is HeatmapFieldLayer {
  return layer === "sst" || layer === "chlorophyll" || layer === "suitability";
}

export interface FieldPoint {
  lat: number;
  lon: number;
  /** km/h for wind and currents, °C for temperature and SST, mg/m³ for chlorophyll, 0–10 for suitability. */
  value: number;
  /** Degrees the arrow points to. Null for a label or a heatmap cell. */
  direction: number | null;
  /** The forecast hour or satellite pass this value stands for, ISO UTC. */
  time: string | null;
}

export interface FieldGrid {
  cols: number;
  rows: number;
  points: { lat: number; lon: number }[];
  /** Height of one cell in degrees of latitude. */
  cellLatDeg: number;
  /** Width of one cell in degrees of longitude. */
  cellLonDeg: number;
  /** The larger side, for a one-number legend. */
  cellDeg: number;
}

export interface FieldAnswer {
  ok: true;
  layer: FieldLayer;
  kind: "arrows" | "heatmap";
  points: FieldPoint[];
  cols: number;
  rows: number;
  /** How many grid points came from the 30-minute cache. */
  cached: number;
  source: string;
  sourceUrl: string;
  unit: string;
  updatedAt: string | null;
  fetchedAt: string;
  cellLatDeg: number;
  cellLonDeg: number;
  cellDeg: number;
  note: string;
}

/** [west, south, east, north], west/east in −180..180. */
export type FieldBbox = [number, number, number, number];

const MAX_POINTS = 80;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * A sparse grid over the visible box. The count grows with zoom, then stops at
 * 80 so one view can never become a hundred-point request or a carpet of text.
 * A phone stays at 8 by 6; a wide screen may grow to 10 by 8 when close.
 */
export function fieldGrid(bbox: FieldBbox, zoom: number, viewportWidth = 1280): FieldGrid {
  const [rawWest, rawSouth, rawEast, rawNorth] = bbox;
  const west = clamp(rawWest, -180, 180);
  const south = clamp(Math.min(rawSouth, rawNorth), -85, 85);
  const north = clamp(Math.max(rawSouth, rawNorth), -85, 85);
  let east = clamp(rawEast, -180, 180);
  if (east <= west) east += 360;
  const spanLon = clamp(east - west, 0.2, 360);
  const spanLat = Math.max(0.2, north - south);

  const z = Number.isFinite(zoom) ? clamp(zoom, 0, 18) : 2;
  // A phone gets the sparse 8 by 6 grid at every zoom. A wide map may grow to
  // 10 by 8 when close, because the cells have room to stay readable.
  const narrow = viewportWidth < 700;
  const cols = narrow ? 8 : z < 5 ? 8 : z < 7 ? 9 : 10;
  const rows = narrow ? 6 : z < 5 ? 6 : z < 7 ? 7 : 8;
  const points: { lat: number; lon: number }[] = [];
  for (let row = 0; row < rows; row += 1) {
    const lat = south + (spanLat * (row + 0.5)) / rows;
    for (let col = 0; col < cols; col += 1) {
      const lon = west + (spanLon * (col + 0.5)) / cols;
      points.push({ lat: Number(lat.toFixed(3)), lon: Number(wrapLon(lon).toFixed(3)) });
      if (points.length >= MAX_POINTS) break;
    }
    if (points.length >= MAX_POINTS) break;
  }
  const cellLatDeg = Number((spanLat / rows).toFixed(3));
  const cellLonDeg = Number((spanLon / cols).toFixed(3));
  return {
    cols,
    rows,
    points,
    cellLatDeg,
    cellLonDeg,
    cellDeg: Number(Math.max(cellLatDeg, cellLonDeg).toFixed(3)),
  };
}

export function fieldSource(layer: FieldLayer): { label: string; url: string } {
  if (layer === "currents" || layer === "sst") {
    return { label: "Open-Meteo Marine API", url: KEYLESS_ENDPOINTS.marine.url };
  }
  if (layer === "chlorophyll") {
    return {
      label: "NOAA CoastWatch ERDDAP, VIIRS chlorophyll-a (NRT, 4 km)",
      url: "https://coastwatch.pfeg.noaa.gov/erddap/griddap/nesdisVHNchlaDaily_Lon0360",
    };
  }
  if (layer === "suitability") {
    return {
      label: "PhycoLens environmental field: Open-Meteo, Open-Meteo Flood and the cached GBIF/OBIS prior",
      url: KEYLESS_ENDPOINTS.forecast.url,
    };
  }
  return { label: "Open-Meteo forecast API", url: KEYLESS_ENDPOINTS.forecast.url };
}

/** One request for every grid point. Open-Meteo accepts comma-separated points. */
export function fieldRequestUrl(layer: FieldLayer, points: { lat: number; lon: number }[]): string {
  const slice = points.slice(0, MAX_POINTS);
  const latitude = slice.map((point) => point.lat.toFixed(3)).join(",");
  const longitude = slice.map((point) => point.lon.toFixed(3)).join(",");
  if (layer === "currents") {
    return (
      `${KEYLESS_ENDPOINTS.marine.url}?latitude=${latitude}&longitude=${longitude}` +
      "&current=ocean_current_velocity,ocean_current_direction" +
      "&timezone=UTC"
    );
  }
  if (layer === "sst") {
    return (
      `${KEYLESS_ENDPOINTS.marine.url}?latitude=${latitude}&longitude=${longitude}` +
      "&current=sea_surface_temperature" +
      "&timezone=UTC"
    );
  }
  if (layer === "chlorophyll" || layer === "suitability") {
    throw new Error(`${layer} is a heatmap field and does not use the point request shape.`);
  }
  const current = layer === "wind" ? "wind_speed_10m,wind_direction_10m" : "temperature_2m";
  return `${KEYLESS_ENDPOINTS.forecast.url}?latitude=${latitude}&longitude=${longitude}` +
    `&current=${current}&timezone=UTC`;
}

export function fieldUnit(layer: FieldLayer): string {
  if (layer === "temperature" || layer === "sst") return "°C";
  if (layer === "chlorophyll") return "mg/m³";
  if (layer === "suitability") return "0–10";
  return "km/h";
}

export function fieldTitle(layer: FieldLayer): string {
  if (layer === "wind") return "Wind";
  if (layer === "temperature") return "Air temp";
  if (layer === "currents") return "Currents";
  if (layer === "sst") return "Sea-surface temp";
  if (layer === "chlorophyll") return "Chlorophyll";
  return "Environmental suitability";
}

export function fieldKind(layer: FieldLayer): "arrows" | "heatmap" {
  return isHeatmapLayer(layer) ? "heatmap" : "arrows";
}
