/**
 * Shared grid and request shape for the weather field drawn on the map.
 *
 * The same coarse grid is used by the server route and the browser cache, so a
 * viewport asks for the same points and one point is never fetched twice. Every
 * source is keyless and lives in lib/live/endpoints.ts.
 */
import { KEYLESS_ENDPOINTS } from "./endpoints";

export type FieldLayer = "wind" | "temperature" | "currents";

export const FIELD_LAYERS: FieldLayer[] = ["wind", "temperature", "currents"];

export function isFieldLayer(value: string | null): value is FieldLayer {
  return value === "wind" || value === "temperature" || value === "currents";
}

export interface FieldPoint {
  lat: number;
  lon: number;
  /** km/h for wind and currents, °C for temperature. */
  value: number;
  /** Degrees the arrow points to. Null for a temperature label. */
  direction: number | null;
  /** The forecast hour this value stands for, ISO UTC. */
  time: string | null;
}

export interface FieldGrid {
  cols: number;
  rows: number;
  points: { lat: number; lon: number }[];
}

export interface FieldAnswer {
  ok: true;
  layer: FieldLayer;
  points: FieldPoint[];
  cols: number;
  rows: number;
  /** How many grid points came from the 30-minute cache. */
  cached: number;
  source: string;
  sourceUrl: string;
  updatedAt: string | null;
  fetchedAt: string;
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
  // 10 by 8 when close, because the points have room to stay readable.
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
  return { cols, rows, points };
}

export function fieldSource(layer: FieldLayer): { label: string; url: string } {
  return layer === "currents"
    ? { label: "Open-Meteo Marine API", url: KEYLESS_ENDPOINTS.marine.url }
    : { label: "Open-Meteo forecast API", url: KEYLESS_ENDPOINTS.forecast.url };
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
  const current =
    layer === "wind"
      ? "wind_speed_10m,wind_direction_10m"
      : "temperature_2m";
  return `${KEYLESS_ENDPOINTS.forecast.url}?latitude=${latitude}&longitude=${longitude}` +
    `&current=${current}&timezone=UTC`;
}

export function fieldUnit(layer: FieldLayer): string {
  return layer === "temperature" ? "°C" : "km/h";
}

export function fieldTitle(layer: FieldLayer): string {
  return layer === "wind" ? "Wind" : layer === "temperature" ? "Air temp" : "Currents";
}
