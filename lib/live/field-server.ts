/**
 * Server-side weather and environmental fields.
 *
 * Arrow layers use one batched Open-Meteo request per view and a 30-minute
 * cache for each grid point. Heatmap layers use the same grid:
 *
 *   sst          Open-Meteo Marine sea-surface temperature, batched.
 *   chlorophyll  one ERDDAP VIIRS chlorophyll-a request for the view.
 *   suitability  the same density formula as the environmental index, from
 *                Open-Meteo temperature, shortwave and rain, Open-Meteo Flood
 *                discharge and the cached GBIF/OBIS prior.
 *
 * A missing value is omitted, never turned into zero. A heatmap answer is
 * cached for 30 minutes as a whole view, and the route also sends a 30-minute
 * edge cache header.
 */
import { clamp } from "@/lib/geo";
import { densityBand } from "@/lib/predict/density";
import { temperatureSuitability } from "@/lib/predict/temperature";
import {
  fieldGrid,
  fieldKind,
  fieldRequestUrl,
  fieldSource,
  fieldTitle,
  fieldUnit,
  isHeatmapLayer,
  type ArrowFieldLayer,
  type FieldAnswer,
  type FieldBbox,
  type FieldGrid,
  type FieldLayer,
  type FieldPoint,
  type HeatmapFieldLayer,
} from "./field";

export const FIELD_CACHE_MS = 30 * 60 * 1000;
const VIEW_CACHE_MS = 30 * 60 * 1000;
const CHLA_DATASET = "nesdisVHNchlaDaily_Lon0360";
const CHLA_BASE = `https://coastwatch.pfeg.noaa.gov/erddap/griddap/${CHLA_DATASET}`;
const FORECAST = "https://api.open-meteo.com/v1/forecast";
const MARINE = "https://marine-api.open-meteo.com/v1/marine";
const FLOOD = "https://flood-api.open-meteo.com/v1/flood";
const FETCH_TIMEOUT_MS = 15_000;

type Entry = { at: number; point: FieldPoint | null };
type ViewEntry = { at: number; value: FieldAnswer };

const store = globalThis as unknown as {
  __phycoFieldCache?: Map<string, Entry>;
  __phycoFieldViewCache?: Map<string, ViewEntry>;
};
const cache = store.__phycoFieldCache ?? new Map<string, Entry>();
const viewCache = store.__phycoFieldViewCache ?? new Map<string, ViewEntry>();
store.__phycoFieldCache = cache;
store.__phycoFieldViewCache = viewCache;

/** Test-only: forget every cached point and view. */
export function clearFieldCache(): void {
  cache.clear();
  viewCache.clear();
}

function cacheKey(layer: FieldLayer, point: { lat: number; lon: number }): string {
  return `${layer}:${point.lat.toFixed(2)},${point.lon.toFixed(2)}`;
}

function viewKey(layer: HeatmapFieldLayer, bbox: FieldBbox, zoom: number, width: number): string {
  return `${layer}:${bbox.map((value) => value.toFixed(2)).join(",")}:${zoom.toFixed(1)}:${width < 700 ? "narrow" : "wide"}`;
}

function isoUtc(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:?\d{2})$/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(Z|[+-]\d{2}:?\d{2})$/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return `${text}Z`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T00:00:00Z`;
  return null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function pointFrom(layer: FieldLayer, row: any, fallback: { lat: number; lon: number }): FieldPoint | null {
  const lat = numberOrNull(row?.latitude) ?? fallback.lat;
  const lon = numberOrNull(row?.longitude) ?? fallback.lon;
  const time = isoUtc(row?.current?.time);
  if (layer === "wind") {
    const value = numberOrNull(row?.current?.wind_speed_10m);
    if (value == null) return null;
    const from = numberOrNull(row?.current?.wind_direction_10m);
    return {
      lat,
      lon,
      value,
      direction: from == null ? null : (from + 180) % 360,
      time,
    };
  }
  if (layer === "temperature") {
    const value = numberOrNull(row?.current?.temperature_2m);
    if (value == null) return null;
    return { lat, lon, value, direction: null, time };
  }
  if (layer === "sst") {
    const value = numberOrNull(row?.current?.sea_surface_temperature);
    if (value == null) return null;
    return { lat, lon, value: round(value, 1), direction: null, time };
  }
  const value = numberOrNull(row?.current?.ocean_current_velocity);
  if (value == null) return null;
  return {
    lat,
    lon,
    value,
    direction: numberOrNull(row?.current?.ocean_current_direction),
    time,
  };
}

function noteFor(layer: FieldLayer, points: number, failed: boolean): string {
  if (failed) {
    if (layer === "currents") return "The ocean current field did not answer. No arrows are drawn.";
    if (layer === "wind") return "The wind field did not answer. No arrows are drawn.";
    if (layer === "sst") return "The sea-surface temperature field did not answer. No heat cells are drawn.";
    if (layer === "chlorophyll") return "The satellite chlorophyll field did not answer. Cells stay blank.";
    if (layer === "suitability") return "The environmental field did not answer. Cells stay blank.";
    return "The temperature field did not answer. No labels are drawn.";
  }
  if (points > 0) {
    if (layer === "sst") return "Modelled sea-surface temperature at the forecast hour. A cell with no marine value stays blank, not zero.";
    if (layer === "chlorophyll") return "Satellite chlorophyll-a from the newest pass. A cell with no valid retrieval stays blank, not zero.";
    if (layer === "suitability") return "Coarse field from the same density formula as the environmental index. A cell with no water signal stays blank, not zero.";
    return "";
  }
  if (layer === "currents") return "No ocean current data in this view. This can be land or outside the Marine grid.";
  if (layer === "wind") return "No wind data in this view.";
  if (layer === "sst") return "No sea-surface temperature in this view. This can be land or outside the Marine grid.";
  if (layer === "chlorophyll") return "No valid chlorophyll cell in this view (cloud, land or no retrieval). Cells stay blank.";
  if (layer === "suitability") return "No cell has a water signal and enough inputs for a suitability value. Cells stay blank.";
  return "No air temperature data in this view.";
}

function answerBase(
  layer: FieldLayer,
  grid: FieldGrid,
  points: FieldPoint[],
  cached: number,
  updatedAt: string | null,
  note: string,
): FieldAnswer {
  const source = fieldSource(layer);
  return {
    ok: true,
    layer,
    kind: fieldKind(layer),
    points,
    cols: grid.cols,
    rows: grid.rows,
    cached,
    source: source.label,
    sourceUrl: source.url,
    unit: fieldUnit(layer),
    updatedAt,
    fetchedAt: new Date().toISOString(),
    cellLatDeg: grid.cellLatDeg,
    cellLonDeg: grid.cellLonDeg,
    cellDeg: grid.cellDeg,
    note,
  };
}

/**
 * Read a point-batch field (arrows or SST). A point is fetched once and then
 * reused for 30 minutes; a failed request is not cached, so the next view can
 * retry.
 */
async function readPointField(
  layer: ArrowFieldLayer | "sst",
  grid: FieldGrid,
  fetchImpl: typeof fetch,
): Promise<FieldAnswer> {
  const points: FieldPoint[] = [];
  const missing: { lat: number; lon: number }[] = [];
  let cached = 0;

  for (const point of grid.points) {
    const hit = cache.get(cacheKey(layer, point));
    if (hit && Date.now() - hit.at < FIELD_CACHE_MS) {
      cached += 1;
      if (hit.point) points.push(hit.point);
    } else {
      missing.push(point);
    }
  }

  let failed = false;
  if (missing.length) {
    try {
      const response = await fetchImpl(fieldRequestUrl(layer, missing), {
        headers: { accept: "application/json", "user-agent": "PhycoLens/1.0 keyless weather field" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      const rows: any[] = Array.isArray(body) ? body : [body];
      rows.forEach((row, index) => {
        const fallback = missing[index] ?? missing[0];
        if (!fallback) return;
        const point = pointFrom(layer, row, fallback);
        cache.set(cacheKey(layer, fallback), { at: Date.now(), point });
        if (point) points.push(point);
      });
    } catch {
      failed = true;
    }
  }

  points.sort((a, b) => (Math.abs(a.lat - b.lat) > 0.0001 ? a.lat - b.lat : a.lon - b.lon));
  const times = points.map((point) => point.time).filter((time): time is string => time != null).sort();
  return answerBase(
    layer,
    grid,
    points,
    cached,
    times.length ? times[times.length - 1] : null,
    noteFor(layer, points.length, failed),
  );
}

// ---------------------------------------------------------------------------
// Chlorophyll — one ERDDAP request for the view
// ---------------------------------------------------------------------------

interface ChlorophyllRow {
  lat: number;
  lon: number;
  value: number;
  time: string;
}

function lon0360(lon: number): number {
  return ((lon % 360) + 360) % 360;
}

function chlorophyllUrl(bbox: FieldBbox): string {
  const [rawWest, rawSouth, rawEast, rawNorth] = bbox;
  const south = clamp(Math.min(rawSouth, rawNorth), -89.9, 89.9);
  const north = clamp(Math.max(rawSouth, rawNorth), -89.9, 89.9);
  const west = clamp(rawWest, -180, 180);
  let east = clamp(rawEast, -180, 180);
  if (east <= west) east += 360;
  const spanLon = clamp(east - west, 0.04, 360);
  const spanLat = Math.max(0.04, north - south);
  // The VIIRS grid is about 0.036°. A stride keeps the CSV near 60 rows per
  // axis, so a world view is a small request rather than a full-resolution dump.
  const stride = Math.max(1, Math.ceil(Math.max(spanLat, spanLon) / 0.036 / 60));
  const lonMin = clamp(lon0360(west), 0, 359.9);
  let lonMax = lon0360(east);
  if (lonMax <= lonMin) lonMax = 359.98;
  return (
    `${CHLA_BASE}.csv?chlor_a%5B(last)%5D` +
    `%5B(${south.toFixed(2)}):${stride}:(${north.toFixed(2)})%5D` +
    `%5B(${lonMin.toFixed(2)}):${stride}:(${lonMax.toFixed(2)})%5D`
  );
}

function parseChlorophyllCsv(text: string): ChlorophyllRow[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "" && !line.startsWith("#"));
  if (lines.length < 2) return [];
  const header = lines[0].split(",").map((cell) => cell.trim());
  const iTime = header.indexOf("time");
  const iLat = header.indexOf("latitude");
  const iLon = header.indexOf("longitude");
  const iValue = header.indexOf("chlor_a");
  if (iTime < 0 || iLat < 0 || iLon < 0 || iValue < 0) return [];
  const rows: ChlorophyllRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(",");
    const time = isoUtc(cells[iTime]?.trim());
    const lat = Number(cells[iLat]);
    const rawLon = Number(cells[iLon]);
    const value = Number(cells[iValue]);
    if (!time || !Number.isFinite(lat) || !Number.isFinite(rawLon) || !Number.isFinite(value)) continue;
    if (value < 0 || value > 1000) continue;
    const lon = rawLon > 180 ? rawLon - 360 : rawLon;
    rows.push({ lat, lon, value, time });
  }
  return rows;
}

async function readChlorophyllField(
  grid: FieldGrid,
  bbox: FieldBbox,
  fetchImpl: typeof fetch,
): Promise<FieldAnswer> {
  const url = chlorophyllUrl(bbox);
  let rows: ChlorophyllRow[] = [];
  let failed = false;
  try {
    const response = await fetchImpl(url, {
      headers: { accept: "text/csv", "user-agent": "PhycoLens/1.0 keyless chlorophyll field" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    rows = parseChlorophyllCsv(await response.text());
  } catch {
    failed = true;
  }

  const points: FieldPoint[] = [];
  // Do not borrow a satellite cell from a different heatmap cell. The cap keeps
  // a world view from matching a value hundreds of kilometres away.
  const tolerance = Math.max(0.05, Math.min(0.5, Math.min(grid.cellLatDeg, grid.cellLonDeg) / 3));
  for (const point of grid.points) {
    let best: ChlorophyllRow | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const row of rows) {
      const dLat = Math.abs(row.lat - point.lat);
      const dLon = Math.abs((((row.lon - point.lon + 540) % 360) - 180));
      const distance = Math.max(dLat, dLon);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = row;
      }
    }
    if (best && bestDistance <= tolerance) {
      points.push({ lat: point.lat, lon: point.lon, value: round(best.value, 2), direction: null, time: best.time });
    }
  }

  points.sort((a, b) => (Math.abs(a.lat - b.lat) > 0.0001 ? a.lat - b.lat : a.lon - b.lon));
  const times = points.map((point) => point.time).filter((time): time is string => time != null).sort();
  return answerBase(
    "chlorophyll",
    grid,
    points,
    0,
    times.length ? times[times.length - 1] : null,
    failed ? noteFor("chlorophyll", 0, true) : noteFor("chlorophyll", points.length, false),
  );
}

// ---------------------------------------------------------------------------
// Environmental suitability — the density formula on the same grid
// ---------------------------------------------------------------------------

function rowsOf(body: unknown): any[] {
  return Array.isArray(body) ? body : body ? [body] : [];
}

function lastFinite(values: unknown): number | null {
  if (!Array.isArray(values)) return null;
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = numberOrNull(values[index]);
    if (value != null) return value;
  }
  return null;
}

async function getJson(url: string, fetchImpl: typeof fetch): Promise<any | null> {
  try {
    const response = await fetchImpl(url, {
      headers: { accept: "application/json", "user-agent": "PhycoLens/1.0 keyless environmental field" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function readSuitabilityField(grid: FieldGrid, fetchImpl: typeof fetch): Promise<FieldAnswer> {
  const latitude = grid.points.map((point) => point.lat.toFixed(3)).join(",");
  const longitude = grid.points.map((point) => point.lon.toFixed(3)).join(",");
  const forecastUrl =
    `${FORECAST}?latitude=${latitude}&longitude=${longitude}` +
    "&current=temperature_2m,shortwave_radiation,precipitation&timezone=UTC";
  const marineUrl =
    `${MARINE}?latitude=${latitude}&longitude=${longitude}` +
    "&current=sea_surface_temperature&timezone=UTC";
  const floodUrl =
    `${FLOOD}?latitude=${latitude}&longitude=${longitude}` +
    "&daily=river_discharge&past_days=1&forecast_days=1&timezone=UTC";

  const [forecastBody, marineBody, floodBody] = await Promise.all([
    getJson(forecastUrl, fetchImpl),
    getJson(marineUrl, fetchImpl),
    getJson(floodUrl, fetchImpl),
  ]);
  const forecastRows = rowsOf(forecastBody);
  const marineRows = rowsOf(marineBody);
  const floodRows = rowsOf(floodBody);
  // Load the cached prior only when the suitability layer is asked for. The
  // arrow layers must not pull the occurrence JSON into their test or route.
  const [{ priorFor }, { TRAITS }] = await Promise.all([
    import("@/lib/predict/prior"),
    import("@/lib/predict/traits"),
  ]);
  const names = Object.fromEntries(TRAITS.map((trait) => [trait.targetKey, trait.name]));
  const points: FieldPoint[] = [];

  for (let index = 0; index < grid.points.length; index += 1) {
    const point = grid.points[index];
    const forecast = forecastRows[index] ?? (forecastRows.length === 1 ? forecastRows[0] : null);
    const marine = marineRows[index] ?? (marineRows.length === 1 ? marineRows[0] : null);
    const flood = floodRows[index] ?? (floodRows.length === 1 ? floodRows[0] : null);
    const airTemp = numberOrNull(forecast?.current?.temperature_2m);
    const shortwave = numberOrNull(forecast?.current?.shortwave_radiation);
    const precip = numberOrNull(forecast?.current?.precipitation);
    const marineSst = numberOrNull(marine?.current?.sea_surface_temperature);
    const discharge = lastFinite(flood?.daily?.river_discharge);
    const tempC = marineSst ?? airTemp;
    const tempSub = tempC == null ? null : temperatureSuitability(tempC);
    const lightSub = shortwave == null ? null : clamp((shortwave * 0.45) / 200, 0.05, 1);
    const priorTotal = priorFor(point.lat, point.lon, names).total;
    const occurrenceDensity = clamp(Math.log10(1 + priorTotal) / Math.log10(81), 0, 1);
    const nutrientSub =
      discharge == null && precip == null && priorTotal === 0
        ? null
        : clamp(
            0.42 * clamp((discharge ?? 0) / 250) +
              0.33 * occurrenceDensity +
              0.25 * clamp((precip ?? 0) / 20),
            0.08,
            1,
          );
    // A cell with no marine SST and no cached record has no water signal. It is
    // left blank rather than painted as a freshwater or land value.
    const waterSignal = marineSst != null || priorTotal > 0;
    if (!waterSignal) continue;
    const waterSub = marineSst != null ? 0.9 : 1;
    const density = densityBand({
      nutrients: nutrientSub,
      temperature: tempSub,
      light: lightSub,
      water: waterSub,
    });
    if (!density) continue;
    const time = isoUtc(marine?.current?.time) ?? isoUtc(forecast?.current?.time);
    if (!time) continue;
    points.push({
      lat: point.lat,
      lon: point.lon,
      value: round(density.score100 / 10, 1),
      direction: null,
      time,
    });
  }

  points.sort((a, b) => (Math.abs(a.lat - b.lat) > 0.0001 ? a.lat - b.lat : a.lon - b.lon));
  const times = points.map((point) => point.time).filter((time): time is string => time != null).sort();
  const failed = forecastBody == null && marineBody == null && floodBody == null;
  return answerBase(
    "suitability",
    grid,
    points,
    0,
    times.length ? times[times.length - 1] : null,
    failed ? noteFor("suitability", 0, true) : noteFor("suitability", points.length, false),
  );
}

/**
 * Read a field for one viewport. Arrow and SST points are cached per point;
 * chlorophyll and suitability answers are cached per view. Every cache lasts
 * 30 minutes, and a failed request is not cached.
 */
export async function readField(
  layer: FieldLayer,
  bbox: FieldBbox,
  zoom: number,
  fetchImpl: typeof fetch = fetch,
  viewportWidth = 1280,
): Promise<FieldAnswer> {
  const grid = fieldGrid(bbox, zoom, viewportWidth);
  if (isHeatmapLayer(layer)) {
    const key = viewKey(layer, bbox, zoom, viewportWidth);
    const hit = viewCache.get(key);
    if (hit && Date.now() - hit.at < VIEW_CACHE_MS) {
      return { ...hit.value, cached: hit.value.points.length };
    }
    const answer =
      layer === "chlorophyll"
        ? await readChlorophyllField(grid, bbox, fetchImpl)
        : layer === "suitability"
          ? await readSuitabilityField(grid, fetchImpl)
          : await readPointField("sst", grid, fetchImpl);
    viewCache.set(key, { at: Date.now(), value: answer });
    return answer;
  }
  return readPointField(layer, grid, fetchImpl);
}

export { fieldTitle };
