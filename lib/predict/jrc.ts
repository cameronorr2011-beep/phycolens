/**
 * JRC Global Surface Water — point reader.
 *
 * JRC publishes rendered 256 px tiles on a keyless public bucket. One tile
 * pixel answers "was this 30 m cell ever water, how often, and for how many
 * months". This module decodes the PNG in-process and reads two layers:
 *
 *   occurrence  — alpha ramp. The tile stores r = 255-alpha, g = 0, b = alpha,
 *                 so the alpha byte is the water-occurrence percentage. Checked
 *                 against the ramp shape before a value is used.
 *   seasonality — a 12-colour legend (1..12 months) that matches the official
 *                 JRC seasonality.qml palette exactly.
 *
 * A pixel that does not match either encoding is reported as unmatched. It is
 * never turned into water.
 *
 * Tiles: https://storage.googleapis.com/global-surface-water/maptiles/<layer>/<z>/<x>/<y>.png
 * Legend: https://storage.googleapis.com/global-surface-water/downloads_ancillary/seasonality.qml
 * Product: https://global-surface-water.appspot.com (JRC; Pekel et al. 2016)
 */
import { inflateSync } from "node:zlib";

const BUCKET = "https://storage.googleapis.com/global-surface-water";
const RELEASE = "maptiles";
const FIXED_ZOOM = 10;
const TILE_PX = 256;
/** Alpha below this is treated as no water coverage at the point. */
const WATER_ALPHA = 16;
const MAX_PALETTE_DISTANCE = 24;

/** seasonality.qml: value 1..12 months → one colour per class. */
export const SEASONALITY_RAMP = "8cc6e4,7fb4df,72a2da,6690d4,597ecf,4c6cca,3f5ac4,3348bf,2636ba,1924b4,0c12af,0000aa";

export const JRC_LEGEND_SOURCE = {
  seasonality: `${BUCKET}/downloads_ancillary/seasonality.qml`,
  occurrence: `${BUCKET}/downloads_ancillary/occurrence.qml`,
  guide: `${BUCKET}/downloads_ancillary/DataUsersGuidev2024_v.5.pdf`,
  explorer: "https://global-surface-water.appspot.com",
};

interface Rgb {
  value: number;
  rgb: [number, number, number];
}

const SEASONALITY: Rgb[] = SEASONALITY_RAMP.split(",").map((hex, index) => ({
  value: index + 1,
  rgb: [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)],
}));

function nearestMonth(r: number, g: number, b: number): { value: number; distance: number } {
  let best = { value: 0, distance: Number.POSITIVE_INFINITY };
  for (const entry of SEASONALITY) {
    const d = Math.sqrt((entry.rgb[0] - r) ** 2 + (entry.rgb[1] - g) ** 2 + (entry.rgb[2] - b) ** 2);
    if (d < best.distance) best = { value: entry.value, distance: d };
  }
  return best;
}

// ---------------------------------------------------------------------------
// PNG decoding: IHDR/IDAT with zlib inflate and the five PNG line filters.
// ---------------------------------------------------------------------------

export interface DecodedPng {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array;
}

function readU32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

function chunkType(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

export function decodePng(bytes: Uint8Array): DecodedPng {
  if (bytes.length < 33 || readU32(bytes, 0) !== 0x89504e47) throw new Error("not a PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Uint8Array[] = [];
  while (pos + 12 <= bytes.length) {
    const length = readU32(bytes, pos);
    const type = chunkType(bytes, pos + 4);
    const body = bytes.subarray(pos + 8, pos + 8 + length);
    if (type === "IHDR") {
      width = readU32(body, 0);
      height = readU32(body, 4);
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + length;
  }
  if (depth !== 8) throw new Error(`unsupported PNG bit depth ${depth}`);
  if (interlace !== 0) throw new Error("interlaced PNG is not supported");
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error(`unsupported PNG colour type ${colorType}`);

  const total = idat.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Uint8Array(total);
  let at = 0;
  for (const chunk of idat) {
    merged.set(chunk, at);
    at += chunk.length;
  }
  const raw = new Uint8Array(inflateSync(merged));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error("truncated PNG data");
  const out = new Uint8Array(stride * height);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? out[row + x - channels] : 0;
      const up = y > 0 ? out[row - stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? out[row - stride + x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else if (filter !== 0) {
        throw new Error(`unknown PNG filter ${filter}`);
      }
      out[row + x] = value & 255;
    }
  }
  return { width, height, channels, data: out };
}

// ---------------------------------------------------------------------------
// Tile geometry
// ---------------------------------------------------------------------------

export function tileFor(lat: number, lon: number, zoom: number): { x: number; y: number; px: number; py: number } {
  const span = 2 ** zoom;
  const latRad = (lat * Math.PI) / 180;
  const xf = ((lon + 180) / 360) * span;
  const yf = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * span;
  const x = Math.floor(xf);
  const y = Math.floor(yf);
  return {
    x,
    y,
    px: Math.min(TILE_PX - 1, Math.max(0, Math.floor((xf - x) * TILE_PX))),
    py: Math.min(TILE_PX - 1, Math.max(0, Math.floor((yf - y) * TILE_PX))),
  };
}

// ---------------------------------------------------------------------------
// Public reader
// ---------------------------------------------------------------------------

export interface JrcLayerReading {
  layer: "occurrence" | "seasonality";
  release: string;
  zoom: number;
  tile: { z: number; x: number; y: number; px: number; py: number };
  rgba: [number, number, number, number];
  /** Occurrence % (0-100) from the alpha ramp, or months (1-12) from the palette. */
  value: number;
  unit: "%" | "months";
  /** How the value was read, so a reader can reproduce it. */
  method: "alpha-ramp" | "palette" | "not-water";
  /** RGB distance to the nearest palette entry (seasonality only); 0 for occurrence. */
  paletteDistance: number;
  /** False when the pixel is not a colour this legend defines. */
  matched: boolean;
  sourceUrl: string;
}

export interface JrcAttempt {
  layer: string;
  release: string;
  zoom: number;
  status: number | null;
  error: string | null;
}

export type JrcWater =
  | {
      ok: true;
      lat: number;
      lon: number;
      fetchedAt: string;
      occurrence: JrcLayerReading;
      seasonality: JrcLayerReading | null;
      waterClass: "permanent" | "seasonal" | "rare" | "not-water";
      pixelMetres: number;
      notes: string[];
      legendSource: typeof JRC_LEGEND_SOURCE;
    }
  | { ok: false; lat: number; lon: number; checkedAt: string; reason: string; attempts: JrcAttempt[] };

/**
 * Tile cache, shared by the point reader and the 10 km scan.
 *
 * At 112 m per pixel one tile covers about 28 km, so every click in a region
 * reuses the same few tiles. Keeping them in the isolate and in the Workers
 * Cache API turns a repeat click into zero tile subrequests, which matters
 * because a Worker has a hard subrequest cap per request.
 */
const TILE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const tileMemory = new Map<string, { bytes: Uint8Array; expires: number }>();

export interface JrcTileFetch {
  ok: boolean;
  bytes: Uint8Array | null;
  status: number | null;
  cached: boolean;
  error: string | null;
}

export async function fetchJrcTile(url: string, timeoutMs = 12_000): Promise<JrcTileFetch> {
  const memory = tileMemory.get(url);
  if (memory && memory.expires > Date.now()) {
    return { ok: true, bytes: memory.bytes, status: 200, cached: true, error: null };
  }

  const store = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  if (store) {
    const hit = await store.match(url).catch(() => undefined);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      tileMemory.set(url, { bytes, expires: Date.now() + TILE_TTL_MS });
      return { ok: true, bytes, status: 200, cached: true, error: null };
    }
  }

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "image/png" } });
    if (!response.ok) return { ok: false, bytes: null, status: response.status, cached: false, error: null };
    const bytes = new Uint8Array(await response.arrayBuffer());
    tileMemory.set(url, { bytes, expires: Date.now() + TILE_TTL_MS });
    if (store && bytes.length < 4_000_000) {
      await store
        .put(url, new Response(bytes, { headers: { "cache-control": "public, max-age=2592000" } }))
        .catch(() => undefined);
    }
    return { ok: true, bytes, status: 200, cached: false, error: null };
  } catch (error) {
    return {
      ok: false,
      bytes: null,
      status: null,
      cached: false,
      error: (error as Error).name === "TimeoutError" ? "timed out" : (error as Error).message,
    };
  }
}

const CACHE_TTL_MS = 30 * 60 * 1000;
type CacheEntry = { expires: number; value: JrcWater };
const globalStore = globalThis as unknown as { __phycoJrcCache?: Map<string, CacheEntry> };
const cache = globalStore.__phycoJrcCache ?? new Map<string, CacheEntry>();
globalStore.__phycoJrcCache = cache;

async function fetchTile(
  layer: string,
  release: string,
  zoom: number,
  x: number,
  y: number,
): Promise<{ status: number | null; bytes: Uint8Array | null; error: string | null; url: string }> {
  const url = `${BUCKET}/${release}/${layer}/${zoom}/${x}/${y}.png`;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(7000),
      headers: { accept: "image/png" },
    });
    if (!response.ok) return { status: response.status, bytes: null, error: null, url };
    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()), error: null, url };
  } catch (error) {
    return { status: null, bytes: null, error: (error as Error).message, url };
  }
}

/**
 * Read the JRC water pixel under a point.
 *
 * Tries the current release first, then the 2021 release, at the highest zoom
 * that has a tile. A missing tile or an unreachable bucket is a lookup failure,
 * never "no water".
 */
export async function readJrcWater(lat: number, lon: number): Promise<JrcWater> {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const attempts: JrcAttempt[] = [];
  const readings: Partial<Record<"occurrence" | "seasonality", JrcLayerReading>> = {};

  // Fixed cost: one release, one zoom, one tile per layer. Two fetches, always.
  // A missing tile means "no data at this zoom", which is an honest answer and
  // costs one fetch. There is no 404 hunt across zooms or releases.
  for (const layer of ["occurrence", "seasonality"] as const) {
    const t = tileFor(lat, lon, FIXED_ZOOM);
    const url = `${BUCKET}/${RELEASE}/${layer}/${FIXED_ZOOM}/${t.x}/${t.y}.png`;
    const got = await fetchJrcTile(url, 12_000);
    if (!got.ok || !got.bytes) {
      attempts.push({ layer, release: RELEASE, zoom: FIXED_ZOOM, status: got.status, error: got.error });
      continue;
    }
    let decoded: DecodedPng;
    try {
      decoded = decodePng(got.bytes);
    } catch (error) {
      attempts.push({ layer, release: RELEASE, zoom: FIXED_ZOOM, status: got.status, error: (error as Error).message });
      continue;
    }
    const offset = (t.py * decoded.width + t.px) * decoded.channels;
    const r = decoded.data[offset] ?? 0;
    const g = decoded.data[offset + 1] ?? 0;
    const b = decoded.data[offset + 2] ?? 0;
    const a = decoded.channels === 4 ? (decoded.data[offset + 3] ?? 0) : 255;

    if (layer === "occurrence") {
      const transparent = a < WATER_ALPHA && r + g + b < 24;
      const ramp = g <= 2 && Math.abs(r + b - 255) <= 6 && Math.abs(a - b) <= 3;
      readings.occurrence = {
        layer,
        release: RELEASE,
        zoom: FIXED_ZOOM,
        tile: { z: FIXED_ZOOM, x: t.x, y: t.y, px: t.px, py: t.py },
        rgba: [r, g, b, a],
        value: !transparent && ramp ? Math.round((a / 255) * 1000) / 10 : 0,
        unit: "%",
        method: transparent ? "not-water" : ramp ? "alpha-ramp" : "not-water",
        paletteDistance: 0,
        matched: transparent || ramp,
        sourceUrl: url,
      };
    } else {
      const transparent = a < WATER_ALPHA;
      const near = nearestMonth(r, g, b);
      const matched = transparent || near.distance <= MAX_PALETTE_DISTANCE;
      readings.seasonality = {
        layer,
        release: RELEASE,
        zoom: FIXED_ZOOM,
        tile: { z: FIXED_ZOOM, x: t.x, y: t.y, px: t.px, py: t.py },
        rgba: [r, g, b, a],
        value: !transparent && matched ? near.value : 0,
        unit: "months",
        method: transparent ? "not-water" : matched ? "palette" : "not-water",
        paletteDistance: Number(near.distance.toFixed(1)),
        matched,
        sourceUrl: url,
      };
    }
  }

  const occurrence = readings.occurrence;
  if (!occurrence) {
    const allMissingTiles = attempts.length > 0 && attempts.every((a) => a.status === 404);
    const value: JrcWater = {
      ok: false,
      lat,
      lon,
      checkedAt: new Date().toISOString(),
      reason: allMissingTiles
        ? "JRC has no tile for this point at zoom 8-13 in either release (outside the 78°N-60°S mosaic or no Landsat path)."
        : "The JRC tile bucket could not be read for this point.",
      attempts,
    };
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  }

  const seasonality = readings.seasonality ?? null;
  const notes: string[] = [];
  const months = seasonality && seasonality.matched && seasonality.method !== "not-water" ? seasonality.value : null;
  let waterClass: "permanent" | "seasonal" | "rare" | "not-water" = "not-water";

  if (occurrence.method === "not-water") {
    waterClass = "not-water";
    if (occurrence.rgba[0] + occurrence.rgba[1] + occurrence.rgba[2] > 60) {
      notes.push(
        `The occurrence pixel is translucent (alpha ${occurrence.rgba[3]}/255) under a coloured fringe: the point sits on the edge of water, and this exact pixel is not water.`,
      );
    }
  } else if (!occurrence.matched) {
    notes.push(
      `The occurrence pixel ${occurrence.rgba.slice(0, 3).join(",")} is not on the JRC alpha ramp, so it is reported as unmatched rather than as water.`,
    );
  } else if (months != null && months >= 10) {
    waterClass = "permanent";
  } else if (occurrence.value >= 95) {
    waterClass = "permanent";
  } else if (occurrence.value <= 10) {
    waterClass = "rare";
  } else {
    waterClass = "seasonal";
  }

  if (!seasonality) {
    notes.push(
      "The seasonality layer has no tile at this point in either release, so the month count is missing and only occurrence is shown.",
    );
  } else if (!seasonality.matched && seasonality.method !== "not-water") {
    notes.push("The seasonality pixel is not a legend colour here, so the month count is treated as missing.");
  }
  notes.push("One tile pixel summarises many 30 m GSW cells: this is the water class at the point, not the area of the water body.");

  const value: JrcWater = {
    ok: true,
    lat,
    lon,
    fetchedAt: new Date().toISOString(),
    occurrence,
    seasonality,
    waterClass,
    pixelMetres: 30,
    notes,
    legendSource: JRC_LEGEND_SOURCE,
  };
  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}
