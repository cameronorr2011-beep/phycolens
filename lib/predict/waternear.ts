/**
 * Water near a point, without Overpass.
 *
 * Overpass is the wrong dependency for the question "is there water near this
 * click": it is rate-limited, it bans whole networks (including this build
 * machine), and an empty answer can mean a broken mirror. The JRC Global
 * Surface Water tiles are a static, global, keyless raster of the same water,
 * so the neighbourhood is scanned straight out of them.
 *
 * One zoom-10 tile pixel is about 150 m at the equator, so a 10 km radius needs
 * a 3x3 block of tiles. The scan reports the nearest wet pixel, its distance and
 * its coordinates — which is what a "near water (N km)" label and a jump link
 * need. That is coarser than a surveyed shoreline, and the reading says so.
 */
import { decodePng, tileFor } from "./jrc";

const BUCKET = "https://storage.googleapis.com/global-surface-water";
const RELEASE = "maptiles";
const ZOOM = 10;
/** Alpha at or above this counts as water at some point in the record. */
const WATER_ALPHA = 40;
const CACHE_TTL_MS = 30 * 60 * 1000;

export interface NearWaterHit {
  lat: number;
  lon: number;
  distanceKm: number;
  /** Occurrence percentage of the wet pixel that was found. */
  occurrencePct: number;
}

export interface NearWaterOk {
  ok: true;
  radiusKm: number;
  nearest: NearWaterHit | null;
  resolutionM: number;
  tiles: string[];
  pixelsWet: number;
  fetchedAt: string;
  source: string;
}

export interface NearWaterFail {
  ok: false;
  radiusKm: number;
  reason: string;
  tiles: string[];
  fetchedAt: string;
}

export type NearWaterResult = NearWaterOk | NearWaterFail;

type CacheEntry = { expires: number; value: NearWaterResult };
const store = globalThis as unknown as { __phycoNearCache?: Map<string, CacheEntry> };
const cache = store.__phycoNearCache ?? new Map<string, CacheEntry>();
store.__phycoNearCache = cache;

const toRad = (deg: number) => (deg * Math.PI) / 180;

function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function lonLatOfPixel(x: number, y: number, zoom: number, px: number, py: number): { lat: number; lon: number } {
  const span = 2 ** zoom;
  const lon = ((x + (px + 0.5) / 256) / span) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * (y + (py + 0.5) / 256)) / span;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lon };
}

async function fetchTile(x: number, y: number): Promise<{ ok: boolean; bytes: Uint8Array | null; status: number | null; name: string }> {
  const name = `${ZOOM}/${x}/${y}`;
  const url = `${BUCKET}/${RELEASE}/occurrence/${name}.png`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(7000), headers: { accept: "image/png" } });
    if (!response.ok) return { ok: false, bytes: null, status: response.status, name };
    return { ok: true, bytes: new Uint8Array(await response.arrayBuffer()), status: response.status, name };
  } catch {
    return { ok: false, bytes: null, status: null, name };
  }
}

export async function findNearestWater(lat: number, lon: number, radiusKm = 10): Promise<NearWaterResult> {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${radiusKm}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const fetchedAt = new Date().toISOString();
  const centre = tileFor(lat, lon, ZOOM);
  const metresPerPixel = (156543.03392 * Math.cos(toRad(lat))) / 2 ** ZOOM;
  const tiles: string[] = [];
  const failures: string[] = [];

  // A radius larger than one tile needs the neighbouring tiles too.
  const offsets = [-1, 0, 1];
  const jobs: { x: number; y: number }[] = [];
  for (const dy of offsets) for (const dx of offsets) jobs.push({ x: centre.x + dx, y: centre.y + dy });

  const fetched = await Promise.all(jobs.map((job) => fetchTile(job.x, job.y)));

  let best: NearWaterHit | null = null;
  let pixelsWet = 0;

  for (const tile of fetched) {
    if (!tile.ok || !tile.bytes) {
      if (tile.status !== 404) failures.push(`${tile.name}: ${tile.status ?? "network error"}`);
      continue;
    }
    tiles.push(tile.name);
    let png;
    try {
      png = decodePng(tile.bytes);
    } catch (error) {
      failures.push(`${tile.name}: ${(error as Error).message}`);
      continue;
    }
    const [tx, ty] = tile.name.split("/").slice(1).map(Number);
    for (let py = 0; py < png.height; py += 1) {
      for (let px = 0; px < png.width; px += 1) {
        const offset = (py * png.width + px) * png.channels;
        const r = png.data[offset] ?? 0;
        const g = png.data[offset + 1] ?? 0;
        const b = png.data[offset + 2] ?? 0;
        const a = png.channels === 4 ? (png.data[offset + 3] ?? 0) : 255;
        // Same alpha ramp as the point reader: r = 255 - a, b = a.
        const ramp = g <= 2 && Math.abs(r + b - 255) <= 6 && Math.abs(a - b) <= 3;
        if (!ramp || a < WATER_ALPHA) continue;
        const pixel = lonLatOfPixel(tx, ty, ZOOM, px, py);
        const distanceKm = haversineKm(lat, lon, pixel.lat, pixel.lon);
        if (distanceKm > radiusKm) continue;
        pixelsWet += 1;
        if (!best || distanceKm < best.distanceKm) {
          best = {
            lat: Number(pixel.lat.toFixed(5)),
            lon: Number(pixel.lon.toFixed(5)),
            distanceKm: Number(distanceKm.toFixed(2)),
            occurrencePct: Math.round((a / 255) * 1000) / 10,
          };
        }
      }
    }
  }

  let value: NearWaterResult;
  if (!tiles.length) {
    value = {
      ok: false,
      radiusKm,
      reason: failures.length ? `No JRC tile could be read: ${failures.join(" | ")}` : "No JRC tiles cover this point at zoom 10.",
      tiles,
      fetchedAt,
    };
  } else {
    value = {
      ok: true,
      radiusKm,
      nearest: best,
      resolutionM: Math.round(metresPerPixel),
      tiles,
      pixelsWet,
      fetchedAt,
      source: "JRC Global Surface Water occurrence tiles, zoom 10 (static global record, ends 2021)",
    };
  }

  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}
