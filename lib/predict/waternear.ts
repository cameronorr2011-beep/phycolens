/**
 * Water near a point, without Overpass.
 *
 * Overpass is the wrong dependency for the question "is there water near this
 * click": it is rate-limited, it bans whole networks (including this build
 * machine), and an empty answer can mean a broken mirror. The JRC Global
 * Surface Water tiles are a static, global, keyless raster of the same water,
 * so the neighbourhood is scanned straight out of them.
 *
 * This scan has to survive a flaky Worker egress, because a failed tile fetch
 * is not a finding about the point. So each tile gets three attempts with a
 * short backoff and a 12 s timeout, the bucket is reachable by two hostnames,
 * and zoom 10 is abandoned for zoom 8 when more than half of the tiles fail.
 * At zoom 8 one pixel is about 480 m instead of about 150 m, so the reported
 * resolution and the nearest distance are coarser — and the reading says so.
 *
 * A result is only "failed" after every zoom and every retry has failed.
 */
import { decodePng, tileFor } from "./jrc";

/** The same public bucket, reachable two ways: path-style and virtual-hosted. */
const HOSTS = [
  "https://storage.googleapis.com/global-surface-water",
  "https://global-surface-water.storage.googleapis.com",
];
const RELEASE = "maptiles";
/** Preferred zoom first, then one coarser fallback. */
const ZOOMS = [10, 8] as const;
/** Alpha at or above this counts as water at some point in the record. */
const WATER_ALPHA = 40;
const TILE_TIMEOUT_MS = 12_000;
/** Extra attempts per tile after the first. */
const RETRIES = 2;
const BACKOFF_MS = 400;
const CACHE_TTL_MS = 30 * 60 * 1000;
/** More failed tiles than this share of the block means the zoom is not usable. */
const MAX_FAIL_SHARE = 0.5;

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
  /** Ground size of one tile pixel at this latitude, in metres. */
  resolutionM: number;
  zoom: number;
  host: string;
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
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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

interface TileResult {
  ok: boolean;
  bytes: Uint8Array | null;
  status: number | null;
  name: string;
  host: string;
  error: string | null;
  attempts: number;
}

/**
 * One tile, up to three attempts, and a second hostname if the first is
 * blocked. A 404 is not retried: the tile does not exist.
 */
async function fetchTile(zoom: number, x: number, y: number): Promise<TileResult> {
  const name = `${zoom}/${x}/${y}`;
  let lastError: string | null = null;
  let lastStatus: number | null = null;
  let attempts = 0;

  for (const host of HOSTS) {
    for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
      attempts += 1;
      try {
        const response = await fetch(`${host}/${RELEASE}/occurrence/${name}.png`, {
          signal: AbortSignal.timeout(TILE_TIMEOUT_MS),
          headers: { accept: "image/png" },
          cache: "no-store",
        });
        lastStatus = response.status;
        if (response.ok) {
          return {
            ok: true,
            bytes: new Uint8Array(await response.arrayBuffer()),
            status: response.status,
            name,
            host,
            error: null,
            attempts,
          };
        }
        if (response.status === 404) {
          return { ok: false, bytes: null, status: 404, name, host, error: null, attempts };
        }
        lastError = `HTTP ${response.status}`;
      } catch (error) {
        lastError = (error as Error).name === "TimeoutError" ? "timed out" : (error as Error).message;
      }
      await sleep(BACKOFF_MS * (attempt + 1));
    }
  }

  return { ok: false, bytes: null, status: lastStatus, name, host: HOSTS[HOSTS.length - 1], error: lastError, attempts };
}

interface ZoomScan {
  zoom: number;
  tiles: string[];
  nearest: NearWaterHit | null;
  pixelsWet: number;
  failures: string[];
  host: string | null;
  readTiles: number;
}

async function scanZoom(lat: number, lon: number, radiusKm: number, zoom: number): Promise<ZoomScan> {
  const centre = tileFor(lat, lon, zoom);
  const failures: string[] = [];
  const jobs: { x: number; y: number }[] = [];
  for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) jobs.push({ x: centre.x + dx, y: centre.y + dy });

  const fetched = await Promise.all(jobs.map((job) => fetchTile(zoom, job.x, job.y)));

  let best: NearWaterHit | null = null;
  let pixelsWet = 0;
  const tiles: string[] = [];
  let host: string | null = null;

  for (const tile of fetched) {
    if (!tile.ok || !tile.bytes) {
      // A 404 tile means the mosaic has no coverage there; that is not a failure.
      if (tile.status !== 404) failures.push(`${tile.name}${tile.error ? ` (${tile.error})` : ""}`);
      continue;
    }
    tiles.push(tile.name);
    host = host ?? tile.host;
    let png;
    try {
      png = decodePng(tile.bytes);
    } catch (error) {
      failures.push(`${tile.name} (${(error as Error).message})`);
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
        const pixel = lonLatOfPixel(tx, ty, zoom, px, py);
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

  return { zoom, tiles, nearest: best, pixelsWet, failures, host, readTiles: jobs.length };
}

export async function findNearestWater(lat: number, lon: number, radiusKm = 10): Promise<NearWaterResult> {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${radiusKm}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const fetchedAt = new Date().toISOString();
  const failureNotes: string[] = [];
  const tilesSeen: string[] = [];

  for (const zoom of ZOOMS) {
    const scan = await scanZoom(lat, lon, radiusKm, zoom);
    tilesSeen.push(...scan.tiles);
    const failed = scan.failures.length;
    const unread = scan.readTiles - scan.tiles.length;

    // Most of the block failed to load: this zoom cannot answer. Try the next.
    if (failed + unread > scan.readTiles * MAX_FAIL_SHARE || !scan.tiles.length) {
      failureNotes.push(`zoom ${zoom}: ${failed + unread} of ${scan.readTiles} tiles unreadable${scan.failures.length ? ` (${scan.failures[0]})` : ""}`);
      continue;
    }

    const metresPerPixel = (156543.03392 * Math.cos(toRad(lat))) / 2 ** zoom;
    const value: NearWaterResult = {
      ok: true,
      radiusKm,
      nearest: scan.nearest,
      resolutionM: Math.round(metresPerPixel),
      zoom,
      host: scan.host ?? HOSTS[0],
      tiles: scan.tiles,
      pixelsWet: scan.pixelsWet,
      fetchedAt,
      source: `JRC Global Surface Water occurrence tiles, zoom ${zoom} (static global record, ends 2021)`,
    };
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  }

  const value: NearWaterResult = {
    ok: false,
    radiusKm,
    reason: failureNotes.length
      ? `The JRC tile block could not be read at any zoom: ${failureNotes.join("; ")}`
      : "No JRC tiles cover this point at zoom 10 or 8.",
    tiles: tilesSeen,
    fetchedAt,
  };
  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}
