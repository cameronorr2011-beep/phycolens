/**
 * Server-side weather field: one batched Open-Meteo request per layer and a
 * 30-minute cache for each grid point. No paid key, no per-frame request.
 */
import {
  fieldGrid,
  fieldRequestUrl,
  fieldSource,
  type FieldAnswer,
  type FieldBbox,
  type FieldLayer,
  type FieldPoint,
} from "./field";

export const FIELD_CACHE_MS = 30 * 60 * 1000;

type Entry = { at: number; point: FieldPoint | null };

const store = globalThis as unknown as { __phycoFieldCache?: Map<string, Entry> };
const cache = store.__phycoFieldCache ?? new Map<string, Entry>();
store.__phycoFieldCache = cache;

/** Test-only: forget every cached point. */
export function clearFieldCache(): void {
  cache.clear();
}

function cacheKey(layer: FieldLayer, point: { lat: number; lon: number }): string {
  return `${layer}:${point.lat.toFixed(2)},${point.lon.toFixed(2)}`;
}

function isoUtc(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:?\d{2})$/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(Z|[+-]\d{2}:?\d{2})$/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return `${text}Z`;
  return null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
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
    return layer === "currents"
      ? "The ocean current field did not answer. No arrows are drawn."
      : layer === "wind"
        ? "The wind field did not answer. No arrows are drawn."
        : "The temperature field did not answer. No labels are drawn.";
  }
  if (points > 0) return "";
  if (layer === "currents") return "No ocean current data in this view. This can be land or outside the Marine grid.";
  if (layer === "wind") return "No wind data in this view.";
  return "No air temperature data in this view.";
}

/**
 * Read a field for one viewport. A point is fetched once and then reused for
 * 30 minutes; a failed request is not cached, so the next view can retry.
 */
export async function readField(
  layer: FieldLayer,
  bbox: FieldBbox,
  zoom: number,
  fetchImpl: typeof fetch = fetch,
  viewportWidth = 1280,
): Promise<FieldAnswer> {
  const grid = fieldGrid(bbox, zoom, viewportWidth);
  const source = fieldSource(layer);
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
  return {
    ok: true,
    layer,
    points,
    cols: grid.cols,
    rows: grid.rows,
    cached,
    source: source.label,
    sourceUrl: source.url,
    updatedAt: times.length ? times[times.length - 1] : null,
    fetchedAt: new Date().toISOString(),
    note: noteFor(layer, points.length, failed),
  };
}
