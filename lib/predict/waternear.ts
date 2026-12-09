/**
 * Water near a point, without Overpass.
 *
 * Overpass is the wrong dependency for the question "is there water near this
 * click": it is rate-limited, it bans whole networks, and an empty answer can
 * mean a broken mirror. The JRC Global Surface Water tiles are a static,
 * global, keyless raster of the same water, so the neighbourhood is scanned
 * straight out of them.
 *
 * Two limits shape this code. First, a Worker has a subrequest cap per request
 * (50 on the free plan), and a naive retry loop of 9 tiles x 2 hosts x 3
 * attempts blows straight through it — the earlier "network error" was really
 * "Too many subrequests by single request". So the whole scan has a fixed
 * budget of 28 tile calls and spends it in order: zoom 10 once, a few retries
 * on a second hostname, then zoom 8 once, then a few more retries.
 *
 * Second, a failed tile is not a finding. The scan only reports failure after
 * both zooms and every retry inside that budget have failed, and it says how
 * many tiles it could not read.
 *
 * At zoom 8 one pixel is about 480 m instead of about 150 m, so a fallback
 * reports a coarser resolution and the reading uses it.
 */
import { decodePng, fetchJrcTile, tileFor } from "./jrc";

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
const TILE_TIMEOUT_MS = 3000;
/** Tile calls the whole scan may make, so the request stays under the Worker cap. */
const SUBREQUEST_BUDGET = 28;
const CACHE_TTL_MS = 30 * 60 * 1000;
/** More unusable tiles than this share of the block means the zoom cannot answer. */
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
  /** Tile calls this scan spent, so a reader can see how close it came to the cap. */
  tileRequests: number;
}

export interface NearWaterFail {
  ok: false;
  radiusKm: number;
  reason: string;
  tiles: string[];
  fetchedAt: string;
  tileRequests: number;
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

interface TileCall {
  ok: boolean;
  bytes: Uint8Array | null;
  status: number | null;
  host: string;
  error: string | null;
  cached?: boolean;
}

async function fetchTileOnce(host: string, zoom: number, x: number, y: number): Promise<TileCall> {
  const url = `${host}/${RELEASE}/occurrence/${zoom}/${x}/${y}.png`;
  const got = await fetchJrcTile(url, TILE_TIMEOUT_MS);
  return { ok: got.ok, bytes: got.bytes, status: got.status, host, error: got.error, cached: got.cached };
}

interface Tile {
  x: number;
  y: number;
  name: string;
  bytes: Uint8Array | null;
  host: string | null;
  status: number | null;
  error: string | null;
}

interface Scan {
  zoom: number;
  tiles: Tile[];
  read: number;
  tileRequests: number;
  host: string | null;
}

/**
 * Fetch one zoom block. The first pass uses the primary host for every tile,
 * then a second pass retries the failed tiles on the other host, within the
 * budget the caller still has.
 */
/** The tiles that can contain any of the search circle: one to four of them. */
function blockTiles(lat: number, lon: number, zoom: number, radiusKm: number): { x: number; y: number }[] {
  const dLat = radiusKm / 110.574;
  const dLon = radiusKm / Math.max(1, 111.32 * Math.cos(toRad(lat)));
  const a = tileFor(lat - dLat, lon - dLon, zoom);
  const b = tileFor(lat + dLat, lon + dLon, zoom);
  const list: { x: number; y: number }[] = [];
  for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y += 1) {
    for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x += 1) list.push({ x, y });
  }
  if (list.length <= 4) return list;
  const centre = tileFor(lat, lon, zoom);
  return list
    .sort((p, q) => Math.abs(p.x - centre.x) + Math.abs(p.y - centre.y) - (Math.abs(q.x - centre.x) + Math.abs(q.y - centre.y)))
    .slice(0, 4);
}

async function fetchBlock(lat: number, lon: number, radiusKm: number, zoom: number, budget: number, retryHostOnly: boolean): Promise<Scan> {
  const coords = blockTiles(lat, lon, zoom, radiusKm);

  let spent = 0;
  const tiles: Tile[] = [];

  const first = await Promise.all(
    coords.map(async (c) => {
      const call = await fetchTileOnce(HOSTS[0], zoom, c.x, c.y);
      // A tile the point reader already fetched is reused from its cache and
      // costs no request, so it must not count against the scan budget.
      if (!call.cached) spent += 1;
      return { ...c, call };
    }),
  );

  for (const entry of first) {
    tiles.push({
      x: entry.x,
      y: entry.y,
      name: `${zoom}/${entry.x}/${entry.y}`,
      bytes: entry.call.ok ? entry.call.bytes : null,
      host: entry.call.ok ? entry.call.host : null,
      status: entry.call.status,
      error: entry.call.error,
    });
  }

  // Retry the tiles that failed for a transient reason (not a 404).
  const retryable = tiles.filter((t) => !t.bytes && t.status !== 404);
  const spare = Math.max(0, budget - spent);
  const retries = retryHostOnly ? retryable.slice(0, spare) : retryable.slice(0, spare);

  for (const tile of retries) {
    const call = await fetchTileOnce(HOSTS[1], zoom, tile.x, tile.y);
    if (!call.cached) spent += 1;
    if (call.ok) {
      tile.bytes = call.bytes;
      tile.host = call.host;
      tile.status = call.status;
      tile.error = null;
    } else if (call.status === 404) {
      tile.status = 404;
    } else {
      tile.error = call.error ?? tile.error;
    }
  }

  const read = tiles.filter((t) => t.bytes).length;
  const host = tiles.find((t) => t.host)?.host ?? null;
  return { zoom, tiles, read, tileRequests: spent, host };
}

function scanBlock(lat: number, lon: number, radiusKm: number, scan: Scan): { nearest: NearWaterHit | null; pixelsWet: number; failures: string[] } {
  let best: NearWaterHit | null = null;
  let pixelsWet = 0;
  const failures: string[] = [];

  for (const tile of scan.tiles) {
    if (!tile.bytes) {
      if (tile.status !== 404) failures.push(`${tile.name}${tile.error ? ` (${tile.error})` : tile.status ? ` (HTTP ${tile.status})` : ""}`);
      continue;
    }
    let png;
    try {
      png = decodePng(tile.bytes);
    } catch (error) {
      failures.push(`${tile.name} (${(error as Error).message})`);
      continue;
    }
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
        const pixel = lonLatOfPixel(tile.x, tile.y, scan.zoom, px, py);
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

  return { nearest: best, pixelsWet, failures };
}

export async function findNearestWater(
  lat: number,
  lon: number,
  radiusKm = 10,
  options: { maxTileRequests?: number } = {},
): Promise<NearWaterResult> {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${radiusKm}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  // The caller can hand a smaller block budget than the scan's own ceiling, so
  // the rest of the click keeps its requests. A tile read from cache is free.
  const totalBudget = Math.max(0, Math.min(SUBREQUEST_BUDGET, options.maxTileRequests ?? SUBREQUEST_BUDGET));
  const fetchedAt = new Date().toISOString();
  if (totalBudget < 1) {
    return {
      ok: false,
      radiusKm,
      reason: "not read: the subrequest budget for this click was used, so the 10 km scan was not run",
      tiles: [],
      fetchedAt,
      tileRequests: 0,
    };
  }
  const notes: string[] = [];
  const tilesSeen: string[] = [];
  let spentTotal = 0;

  for (let index = 0; index < ZOOMS.length; index += 1) {
    const zoom = ZOOMS[index];
    const budgetLeft = totalBudget - spentTotal;
    if (budgetLeft < 4) {
      notes.push(`zoom ${zoom}: not attempted, the tile budget was spent`);
      break;
    }
    // The coarse zoom gets the whole remaining budget; the fine zoom leaves
    // room for the fallback.
    const budget = zoom === 10 ? Math.min(budgetLeft, 10) : budgetLeft;
    const scan = await fetchBlock(lat, lon, radiusKm, zoom, budget, index > 0);
    spentTotal += scan.tileRequests;
    tilesSeen.push(...scan.tiles.filter((t) => t.bytes).map((t) => t.name));

    const computed = scanBlock(lat, lon, radiusKm, scan);
    const unusable = scan.tiles.length - scan.read;

    if (unusable > scan.tiles.length * MAX_FAIL_SHARE || !scan.read) {
      notes.push(`zoom ${zoom}: ${unusable} of ${scan.tiles.length} tiles unreadable${computed.failures.length ? ` (${computed.failures[0]})` : ""}`);
      continue;
    }

    const metresPerPixel = (156543.03392 * Math.cos(toRad(lat))) / 2 ** zoom;
    const value: NearWaterResult = {
      ok: true,
      radiusKm,
      nearest: computed.nearest,
      resolutionM: Math.round(metresPerPixel),
      zoom,
      host: scan.host ?? HOSTS[0],
      tiles: scan.tiles.filter((t) => t.bytes).map((t) => t.name),
      pixelsWet: computed.pixelsWet,
      fetchedAt,
      source: `JRC Global Surface Water occurrence tiles, zoom ${zoom} (static global record, ends 2021)`,
      tileRequests: spentTotal,
    };
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  }

  const value: NearWaterResult = {
    ok: false,
    radiusKm,
    reason: notes.length
      ? `The JRC tile block could not be read within ${spentTotal} tile requests: ${notes.join("; ")}`
      : "No JRC tiles cover this point at zoom 10 or 8.",
    tiles: tilesSeen,
    fetchedAt,
    tileRequests: spentTotal,
  };
  // A failure under a squeezed budget is not cached: the next click with room
  // should try again instead of inheriting "not read" for 30 minutes.
  if (totalBudget >= 6) cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}
