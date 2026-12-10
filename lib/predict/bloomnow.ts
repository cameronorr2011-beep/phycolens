/**
 * BLOOM NOW — the current NDCI at the clicked point.
 *
 * One click asks a different question from the habitat score: not "could algae
 * grow here" but "is there a bloom signal now". This module answers it from
 * Sentinel-2 L2A surface reflectance on the public AWS bucket:
 *
 *   NDCI = (B05 − B04) / (B05 + B04)     red-edge 1 vs red, chlorophyll-a proxy
 *   NDVI = (B08 − B04) / (B08 + B04)     drops vegetated and shoreline pixels
 *
 * B04, B05 and B08 are the only bands read. The water mask is the JRC Global
 * Surface Water occurrence tile (the same cache the click's water check uses),
 * not an NDWI formed from a fourth band.
 *
 * Scene choice: one STAC search covers 65 days. The newest scene that contains
 * the point with under 30% scene cloud and is at most 20 days old is read. The
 * trend uses the newest clear scene 20–30 days before that scene. If no recent
 * scene qualifies, the last clear scene date is reported, never a fake value.
 *
 * Honesty rules:
 *  - Every threshold is a draft and is returned with the payload so the panel
 *    can print it. A human must review the cut points.
 *  - Nodata, land, non-water and vegetated pixels are excluded and counted,
 *    never treated as zero bloom.
 *  - NDCI is an optical index. It is not chlorophyll-a concentration and it is
 *    not a toxin measurement, and the payload says so on every answer.
 *
 * Cost: 1 STAC request, 3 band headers and 1 tile per band, and the cached JRC
 * occurrence tile. The current scene and the trend scene each get their own
 * invocation because two scene reads plus the search pass the 18-subrequest
 * cap on a cold click. Band windows are cached per scene band and 3 km window
 * for one hour; scene statistics are cached per scene and 0.01° cell for 30
 * minutes, in memory and in the Workers Cache API, like the JRC tile cache.
 */
import { pickIfd, readCogHeader, readCogWindow, windowSampler, type CogWindow } from "@/lib/cog";
import { latLonToUtm, utmToLatLon } from "@/lib/sentinel2-crs";
import { readJrcOccurrenceMask } from "./jrc";
import {
  BLOOM_DRAFT_NOTE,
  BLOOM_SAFETY,
  BLOOM_THRESHOLDS,
  JRC_WATER_PCT,
  TREND_DELTA,
  bloomBase,
  incompleteBloom,
  skippedBloom,
} from "./bloom-view";
import type { BloomBand, BloomNowSection } from "./types";

export { BLOOM_DRAFT_NOTE, BLOOM_SAFETY, BLOOM_THRESHOLDS, JRC_WATER_PCT, TREND_DELTA, incompleteBloom, skippedBloom };

const STAC_URL = "https://earth-search.aws.element84.com/v1/search";
const COLLECTION = "sentinel-2-l2a";
const DAY_MS = 86_400_000;
const LOOKBACK_DAYS = 65;
const RECENT_DAYS = 20;
const TREND_MIN_GAP_DAYS = 20;
const TREND_MAX_GAP_DAYS = 30;
const MAX_CLOUD_PCT = 30;
/** Square window around the point, kilometres. */
export const WINDOW_KM = 3;
const HALF_M = (WINDOW_KM * 1000) / 2;
/** Sampling resolution, metres. B05 is 20 m; B04 and B08 are read to match. */
const GRID_M = 20;
const GRID_STEPS = Math.round((WINDOW_KM * 1000) / GRID_M);
const MAX_SAMPLES = 320;
const FETCH_TIMEOUT_MS = 12_000;
const TOTAL_BUDGET_MS = 25_000;

/** DRAFT: NDVI above this is treated as vegetation or a mixed shoreline pixel. */
export const NDVI_LAND_MAX = 0.4;
const MIN_INDEX_DENOMINATOR = 0.01;

const SOURCE = {
  label: "Sentinel-2 L2A via Element 84 Earth Search and the AWS sentinel-cogs bucket",
  stac: STAC_URL,
  bucket: "https://sentinel-cogs.s3.us-west-2.amazonaws.com",
  jrc: "https://global-surface-water.appspot.com",
};

interface SceneRef {
  id: string;
  datetime: string;
  date: string;
  ageDays: number;
  cloudPct: number | null;
  epsg: number;
  folder: string;
  tileId: string | null;
  stacItemUrl: string;
  boaOffsetApplied: boolean;
  assets: { red: string; rededge1: string; nir: string };
}

interface SceneReading {
  ndci: number | null;
  band: BloomBand | null;
  waterPixels: number;
  validPixels: number;
  observedPixels: number;
  clipped: boolean;
  /** Width of the window actually read, after clipping to one COG tile. */
  windowKm: number;
}

interface StacOutcome {
  scenes: SceneRef[];
  error: string | null;
}

// ---------------------------------------------------------------------------
// Caches — same shape as the JRC tile cache: isolate memory plus Cache API.
// ---------------------------------------------------------------------------

const CACHE_TTL_MS = 30 * 60 * 1000;
const BAND_TTL_MS = 60 * 60 * 1000;

const globalStore = globalThis as unknown as {
  __phycoBloomStac?: Map<string, { expires: number; value: StacOutcome }>;
  __phycoBloomScene?: Map<string, { expires: number; value: SceneReading }>;
  __phycoBloomBands?: Map<string, { expires: number; value: CogWindow }>;
};

const stacCache = globalStore.__phycoBloomStac ?? new Map<string, { expires: number; value: StacOutcome }>();
const sceneCache = globalStore.__phycoBloomScene ?? new Map<string, { expires: number; value: SceneReading }>();
const bandCache = globalStore.__phycoBloomBands ?? new Map<string, { expires: number; value: CogWindow }>();
globalStore.__phycoBloomStac = stacCache;
globalStore.__phycoBloomScene = sceneCache;
globalStore.__phycoBloomBands = bandCache;

function cacheStore(): Cache | undefined {
  return (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
}

function cacheKey(sceneId: string, lat: number, lon: number): string {
  const latCell = lat.toFixed(2);
  const lonCell = lon.toFixed(2);
  return `https://sentinel-cogs.s3.us-west-2.amazonaws.com/phycolens-cache/bloom-now/${sceneId}/${latCell},${lonCell}.json`;
}

async function cachedSceneRead(sceneId: string, lat: number, lon: number): Promise<SceneReading | null> {
  const key = `${sceneId}:${lat.toFixed(2)},${lon.toFixed(2)}`;
  const memory = sceneCache.get(key);
  if (memory && memory.expires > Date.now()) return memory.value;

  const store = cacheStore();
  if (!store) return null;
  const hit = await store.match(cacheKey(sceneId, lat, lon)).catch(() => undefined);
  if (!hit) return null;
  const value = (await hit.json().catch(() => null)) as SceneReading | null;
  if (!value || typeof value.waterPixels !== "number") return null;
  sceneCache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}

function rememberScene(sceneId: string, lat: number, lon: number, value: SceneReading): void {
  const key = `${sceneId}:${lat.toFixed(2)},${lon.toFixed(2)}`;
  sceneCache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  const store = cacheStore();
  if (!store) return;
  void store
    .put(cacheKey(sceneId, lat, lon), new Response(JSON.stringify(value), { headers: { "cache-control": "public, max-age=1800" } }))
    .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// STAC scene search
// ---------------------------------------------------------------------------

function assetHref(feature: any, keys: string[]): string | null {
  for (const key of keys) {
    const href = feature?.assets?.[key]?.href;
    if (typeof href === "string" && href.startsWith("http") && href.endsWith(".tif")) return href;
  }
  return null;
}

function toScene(feature: any, lat: number, lon: number, now: number): SceneRef | null {
  const props = feature?.properties ?? {};
  const bbox: number[] | undefined = Array.isArray(feature?.bbox) ? feature.bbox : undefined;
  if (!bbox || bbox.length < 4) return null;
  const [west, south, east, north] = bbox;
  if (lat < south || lat > north || lon < west || lon > east) return null;

  const datetime = typeof props.datetime === "string" ? props.datetime : null;
  const when = datetime ? Date.parse(datetime) : Number.NaN;
  if (!datetime || !Number.isFinite(when)) return null;

  const epsg = typeof props["proj:epsg"] === "number" ? props["proj:epsg"] : null;
  if (epsg == null || epsg < 32601 || epsg > 32760) return null;

  const red = assetHref(feature, ["red", "b04"]);
  const rededge1 = assetHref(feature, ["rededge1", "b05"]);
  const nir = assetHref(feature, ["nir", "b08"]);
  if (!red || !rededge1 || !nir) return null;

  const cloudPct = typeof props["eo:cloud_cover"] === "number" ? Math.round(props["eo:cloud_cover"] * 10) / 10 : null;
  if (cloudPct != null && cloudPct >= MAX_CLOUD_PCT) return null;

  const id = String(feature?.id ?? "unknown");
  const folder = red.slice(0, red.lastIndexOf("/") + 1);
  const idParts = id.split("_");
  const tileFromId = idParts.length > 1 && /^\d{2}[A-Z]{3}$/.test(idParts[1]) ? idParts[1] : null;
  return {
    id,
    datetime,
    date: datetime.slice(0, 10),
    ageDays: Math.max(0, Math.floor((now - when) / DAY_MS)),
    cloudPct,
    epsg,
    folder,
    tileId:
      typeof props["sentinel:utm_zone"] === "number"
        ? `${props["sentinel:utm_zone"]}${props["sentinel:latitude_band"] ?? ""}${props["sentinel:grid_square"] ?? ""}`
        : tileFromId,
    stacItemUrl: `https://earth-search.aws.element84.com/v1/collections/${COLLECTION}/items/${encodeURIComponent(id)}`,
    boaOffsetApplied: props["earthsearch:boa_offset_applied"] !== false,
    assets: { red, rededge1, nir },
  };
}

/** Newest scene per date, so a seam between two tiles does not count twice. */
function dedupeByDate(scenes: SceneRef[]): SceneRef[] {
  const best = new Map<string, SceneRef>();
  for (const scene of scenes) {
    const current = best.get(scene.date);
    if (!current) {
      best.set(scene.date, scene);
      continue;
    }
    const currentCloud = current.cloudPct ?? 99;
    const nextCloud = scene.cloudPct ?? 99;
    if (nextCloud < currentCloud) best.set(scene.date, scene);
  }
  return [...best.values()].sort((a, b) => Date.parse(b.datetime) - Date.parse(a.datetime));
}

async function searchScenes(lat: number, lon: number, now: number): Promise<StacOutcome> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = stacCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const half = 0.03;
  const from = new Date(now - LOOKBACK_DAYS * DAY_MS).toISOString();
  const to = new Date(now).toISOString();
  const body = {
    collections: [COLLECTION],
    bbox: [lon - half, lat - half, lon + half, lat + half],
    datetime: `${from}/${to}`,
    query: { "eo:cloud_cover": { lt: MAX_CLOUD_PCT } },
    sortby: [{ field: "properties.datetime", direction: "desc" }],
    limit: 30,
  };

  try {
    const res = await fetch(STAC_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/geo+json", "user-agent": "PhycoLens/1.0 bloom-now" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      const value: StacOutcome = { scenes: [], error: `Earth Search returned HTTP ${res.status}` };
      stacCache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
      return value;
    }
    const json: any = await res.json().catch(() => null);
    const features: any[] = Array.isArray(json?.features) ? json.features : [];
    const scenes = dedupeByDate(
      features.map((feature) => toScene(feature, lat, lon, now)).filter((scene): scene is SceneRef => scene != null),
    );
    const value: StacOutcome = { scenes, error: null };
    stacCache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  } catch (error) {
    const name = (error as Error).name;
    return { scenes: [], error: name === "TimeoutError" ? "Earth Search timed out" : `Earth Search failed: ${(error as Error).message}` };
  }
}

// ---------------------------------------------------------------------------
// BLOOM HISTORY: one calendar month, one scene
// ---------------------------------------------------------------------------

/**
 * The BLOOM HISTORY read for one month, and nothing else.
 *
 * The platform allows 18 subrequests per Worker invocation, so a 24-month
 * history cannot be one request. The panel asks this route once per month, in
 * its own invocation, and adds the answers up. This function reuses the same
 * scene search, the same JRC water mask and the same 3 km window as BLOOM NOW,
 * so a monthly reading means exactly what today's reading means.
 */
export interface MonthSceneRead {
  month: string;
  status: "measured" | "no-scene" | "no-water-pixels" | "incomplete";
  date: string | null;
  ndci: number | null;
  band: BloomBand | null;
  cloudPct: number | null;
  waterPixels: number;
  observedPixels: number;
  error: string | null;
  /** Source scene, when one was read. The chart marks this on every point. */
  sceneId: string | null;
  collection: string | null;
  passTime: string | null;
  tileId: string | null;
  /** Width of the read window after clipping to one COG tile, kilometres. */
  windowKm: number;
}

/** Best scene for a month: newest, under the cloud cut, covering the point. */
async function searchMonth(lat: number, lon: number, from: string, to: string, now: number): Promise<StacOutcome> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${from},${to}`;
  const hit = stacCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const half = 0.03;
  const body = {
    collections: [COLLECTION],
    bbox: [lon - half, lat - half, lon + half, lat + half],
    datetime: `${from}T00:00:00Z/${to}T23:59:59Z`,
    query: { "eo:cloud_cover": { lt: MAX_CLOUD_PCT } },
    sortby: [{ field: "properties.datetime", direction: "desc" }],
    limit: 10,
  };

  try {
    const res = await fetch(STAC_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/geo+json", "user-agent": "PhycoLens/1.0 bloom-history" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return { scenes: [], error: `Earth Search returned HTTP ${res.status}` };
    const json: any = await res.json().catch(() => null);
    const features: any[] = Array.isArray(json?.features) ? json.features : [];
    const scenes = dedupeByDate(
      features.map((feature) => toScene(feature, lat, lon, now)).filter((scene): scene is SceneRef => scene != null),
    );
    const value: StacOutcome = { scenes, error: null };
    stacCache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  } catch (error) {
    const name = (error as Error).name;
    return { scenes: [], error: name === "TimeoutError" ? "Earth Search timed out" : `Earth Search failed: ${(error as Error).message}` };
  }
}

/**
 * One month of BLOOM HISTORY. Never throws; a failure says so.
 *
 * `toDate` stops the window at a past date, so a legacy answer for 2025-12-03
 * cannot borrow the newest scene of the whole month.
 */
export async function readHistoryMonth(lat: number, lon: number, month: string, toDate?: string): Promise<MonthSceneRead> {
  const empty = (status: MonthSceneRead["status"], error: string | null): MonthSceneRead => ({
    month,
    status,
    date: null,
    ndci: null,
    band: null,
    cloudPct: null,
    waterPixels: 0,
    observedPixels: 0,
    error,
    sceneId: null,
    collection: null,
    passTime: null,
    tileId: null,
    windowKm: WINDOW_KM,
  });
  const year = Number(month.slice(0, 4));
  const monthIndex = Number(month.slice(5, 7));
  if (!Number.isInteger(year) || !Number.isInteger(monthIndex) || monthIndex < 1 || monthIndex > 12) {
    return empty("incomplete", "The month must look like YYYY-MM.");
  }
  const from = `${month}-01`;
  const lastDay = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
  const monthEnd = `${month}-${String(lastDay).padStart(2, "0")}`;
  const to = toDate && toDate >= from && toDate < monthEnd ? toDate : monthEnd;
  const now = Date.now();

  try {
    const search = await searchMonth(lat, lon, from, to, now);
    if (search.error) return empty("incomplete", search.error);
    if (!search.scenes.length) {
      return empty("no-scene", `No Sentinel-2 scene under ${MAX_CLOUD_PCT}% cloud over this point in ${month}.`);
    }

    let lastError: string | null = null;
    for (const scene of search.scenes.slice(0, 2)) {
      try {
        const reading = await readScene(scene, lat, lon);
        if (reading.ndci != null && reading.waterPixels > 0) {
          return {
            month,
            status: "measured",
            date: scene.date,
            ndci: reading.ndci,
            band: reading.band,
            cloudPct: scene.cloudPct,
            waterPixels: reading.waterPixels,
            observedPixels: reading.observedPixels,
            error: null,
            sceneId: scene.id,
            collection: COLLECTION,
            passTime: scene.datetime,
            tileId: scene.tileId,
            windowKm: reading.windowKm,
          };
        }
        return empty(
          "no-water-pixels",
          `The ${scene.date} scene has no JRC water pixels with a usable NDCI in the ${WINDOW_KM} km window.`,
        );
      } catch (error) {
        lastError = `The ${scene.date} scene could not be read: ${(error as Error).message}`;
      }
    }
    return empty("incomplete", lastError ?? "No scene in this month could be read.");
  } catch (error) {
    return empty("incomplete", `The month could not be read: ${(error as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Band reading and NDCI
// ---------------------------------------------------------------------------

async function readBand(href: string, req: { minX: number; minY: number; maxX: number; maxY: number }): Promise<CogWindow> {
  // Fit the 3 km request inside the one COG tile that holds its centre. The
  // COG reader fetches every tile a window touches, so a window that crosses a
  // tile edge costs two or four ranges for no extra science. Clipping keeps a
  // band at one header and one tile, which is what keeps this route under the
  // deployment's 18-subrequest cap. The sample stays at least 1 km on a side.
  const header = await readCogHeader(href, { timeoutMs: FETCH_TIMEOUT_MS });
  const ifd = pickIfd(header.ifds, GRID_M);
  const tileSpanX = ifd.tileWidth * ifd.resX;
  const tileSpanY = ifd.tileHeight * ifd.resY;
  const centreX = (req.minX + req.maxX) / 2;
  const centreY = (req.minY + req.maxY) / 2;
  const tx = Math.floor((centreX - ifd.originX) / tileSpanX);
  const ty = Math.floor((ifd.originY - centreY) / tileSpanY);
  const tileMinX = ifd.originX + tx * tileSpanX;
  const tileMaxX = tileMinX + tileSpanX;
  const tileMaxY = ifd.originY - ty * tileSpanY;
  const tileMinY = tileMaxY - tileSpanY;
  const fit = {
    minX: Math.max(req.minX, tileMinX),
    minY: Math.max(req.minY, tileMinY),
    maxX: Math.min(req.maxX, tileMaxX),
    maxY: Math.min(req.maxY, tileMaxY),
  };

  const key = `${href}|${Math.round(fit.minX)}|${Math.round(fit.minY)}|${Math.round(fit.maxX)}|${Math.round(fit.maxY)}|${GRID_M}`;
  const hit = bandCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const win = await readCogWindow(href, {
    ...fit,
    targetRes: GRID_M,
    maxSamples: MAX_SAMPLES,
    timeoutMs: FETCH_TIMEOUT_MS,
  });
  bandCache.set(key, { expires: Date.now() + BAND_TTL_MS, value: win });
  return win;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  return Math.round(value * 1000) / 1000;
}

export function bandForNdci(ndci: number): BloomBand {
  if (ndci >= BLOOM_THRESHOLDS.high) return "high";
  if (ndci >= BLOOM_THRESHOLDS.moderate) return "moderate";
  if (ndci >= BLOOM_THRESHOLDS.low) return "low";
  return "none";
}

async function readScene(scene: SceneRef, lat: number, lon: number): Promise<SceneReading> {
  const cached = await cachedSceneRead(scene.id, lat, lon);
  if (cached) return cached;

  const zone = scene.epsg >= 32701 ? scene.epsg - 32700 : scene.epsg - 32600;
  const hemisphere: "N" | "S" = scene.epsg >= 32701 ? "S" : "N";
  const centre = latLonToUtm(lat, lon, zone);
  const centreNorthing =
    centre.hemisphere === hemisphere
      ? centre.northing
      : hemisphere === "N"
        ? centre.northing - 10_000_000
        : centre.northing + 10_000_000;

  const req = {
    minX: centre.easting - HALF_M,
    minY: centreNorthing - HALF_M,
    maxX: centre.easting + HALF_M,
    maxY: centreNorthing + HALF_M,
  };

  const [red, rededge, nir] = await Promise.all([
    readBand(scene.assets.red, req),
    readBand(scene.assets.rededge1, req),
    readBand(scene.assets.nir, req),
  ]);

  const sampleRed = windowSampler(red);
  const sampleRededge = windowSampler(rededge);
  const sampleNir = windowSampler(nir);

  // The JRC tiles are preloaded for the corners of this exact window, so the
  // per-pixel lookup stays synchronous and costs no extra subrequests.
  const latLonCorners = [
    utmToLatLon(req.minX, req.minY, zone, hemisphere),
    utmToLatLon(req.maxX, req.minY, zone, hemisphere),
    utmToLatLon(req.minX, req.maxY, zone, hemisphere),
    utmToLatLon(req.maxX, req.maxY, zone, hemisphere),
  ];
  const latSpan = Math.max(...latLonCorners.map((p) => Math.abs(p.lat - lat))) + 0.02;
  const lonSpan = Math.max(...latLonCorners.map((p) => Math.abs(p.lon - lon))) + 0.02;
  const mask = await readJrcOccurrenceMask(lat, lon, Math.max(latSpan, lonSpan));
  if (!mask.ok) throw new Error(mask.reason);

  const stepX = (req.maxX - req.minX) / GRID_STEPS;
  const stepY = (req.maxY - req.minY) / GRID_STEPS;
  const toReflectance = (dn: number): number => dn * 0.0001 - (scene.boaOffsetApplied ? 0 : 0.1);

  const ndciWater: number[] = [];
  let validPixels = 0;
  let waterPixels = 0;
  let observedPixels = 0;

  for (let j = 0; j < GRID_STEPS; j += 1) {
    const y = req.minY + (j + 0.5) * stepY;
    for (let i = 0; i < GRID_STEPS; i += 1) {
      const x = req.minX + (i + 0.5) * stepX;
      const dnRed = sampleRed(x, y);
      const dnRededge = sampleRededge(x, y);
      const dnNir = sampleNir(x, y);
      if (!Number.isFinite(dnRed) || !Number.isFinite(dnRededge) || !Number.isFinite(dnNir)) continue;
      if (dnRed <= 0 || dnRededge <= 0 || dnNir <= 0) continue;

      validPixels += 1;
      const point = utmToLatLon(x, y, zone, hemisphere);
      const occurrence = mask.mask.at(point.lat, point.lon);
      if (occurrence == null || occurrence < JRC_WATER_PCT) continue;
      waterPixels += 1;

      const redRef = toReflectance(dnRed);
      const rededgeRef = toReflectance(dnRededge);
      const nirRef = toReflectance(dnNir);

      const ndviDen = nirRef + redRef;
      if (Math.abs(ndviDen) < MIN_INDEX_DENOMINATOR) continue;
      const ndvi = (nirRef - redRef) / ndviDen;
      if (ndvi > NDVI_LAND_MAX) continue;

      const ndciDen = rededgeRef + redRef;
      if (Math.abs(ndciDen) < MIN_INDEX_DENOMINATOR) continue;
      const ndci = (rededgeRef - redRef) / ndciDen;
      ndciWater.push(ndci);
      observedPixels += 1;
    }
  }

  const ndci = median(ndciWater);
  const value: SceneReading = {
    ndci,
    band: ndci == null ? null : bandForNdci(ndci),
    waterPixels,
    validPixels,
    observedPixels,
    clipped: red.clipped || rededge.clipped || nir.clipped,
    windowKm: Math.round((Math.max(red.width * red.resX, red.height * red.resY) / 1000) * 10) / 10,
  };
  rememberScene(scene.id, lat, lon, value);
  return value;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

function base(status: BloomNowSection["status"], summary: string, notes: string[] = []): BloomNowSection {
  const section = bloomBase(status, summary, notes);
  section.windowKm = WINDOW_KM;
  return section;
}

/**
 * Read the current bloom signal for a point that is on water.
 *
 * Never throws: a failed lookup is returned as `incomplete` with the reason, so
 * the rest of the prediction keeps its answer.
 */
export async function readBloomNow(
  lat: number,
  lon: number,
  options: { maxScenes?: number } = {},
): Promise<BloomNowSection> {
  const started = Date.now();
  try {
    return await Promise.race([
      compute(lat, lon, options.maxScenes),
      new Promise<BloomNowSection>((resolve) =>
        setTimeout(
          () => resolve(base("incomplete", "The bloom look-up timed out before a clear scene was read.")),
          TOTAL_BUDGET_MS,
        ),
      ),
    ]);
  } catch (error) {
    return base("incomplete", `The bloom look-up failed: ${(error as Error).message}`, [
      "A failed look-up is not evidence of no bloom.",
    ]);
  } finally {
    // Touch the start time so the compiler does not drop it; kept for debugging
    // in logs if a route ever adds timing.
    void started;
  }
}

async function compute(lat: number, lon: number, maxScenes = 2): Promise<BloomNowSection> {
  const now = Date.now();
  const search = await searchScenes(lat, lon, now);
  if (search.error) {
    return base("incomplete", `The bloom look-up could not search for a scene: ${search.error}.`, [
      "A failed search is not evidence of no bloom.",
    ]);
  }
  if (!search.scenes.length) {
    return base("no-scene", `No clear scene in ${LOOKBACK_DAYS} days — every Sentinel-2 view over this point was above ${MAX_CLOUD_PCT}% cloud.`);
  }

  const recent = search.scenes.filter((scene) => scene.ageDays <= RECENT_DAYS);
  if (!recent.length) {
    const last = search.scenes[0];
    const section = base(
      "no-scene",
      `No clear scene in 20 days — last clear scene ${last.ageDays} days ago (${last.date}).`,
    );
    section.lastClearScene = { date: last.date, ageDays: last.ageDays, cloudPct: last.cloudPct };
    section.notes.push("No scene inside 20 days is used, because a stale image is not a current status.");
    return section;
  }

  let chosen: SceneRef | null = null;
  let reading: SceneReading | null = null;
  let lastError: string | null = null;
  let readSucceeded = false;
  // A caller with a subrequest budget can ask for one scene only. The default
  // stays two, because a window with no water pixels deserves the next scene.
  for (const scene of recent.slice(0, Math.max(1, maxScenes))) {
    try {
      const value = await readScene(scene, lat, lon);
      readSucceeded = true;
      if (value.waterPixels > 0 && value.ndci != null) {
        chosen = scene;
        reading = value;
        break;
      }
      lastError = `The scene on ${scene.date} has no JRC water pixels with usable NDCI in the ${WINDOW_KM} km window.`;
    } catch (error) {
      lastError = `The scene on ${scene.date} could not be read: ${(error as Error).message}`;
    }
  }

  if (!chosen || !reading) {
    // A read failure is not a finding about the water. Only a scene that was
    // actually read can say "no water pixels here".
    return readSucceeded
      ? base(
          "no-water-pixels",
          lastError ?? `No recent scene has JRC water pixels with usable NDCI in the ${WINDOW_KM} km window.`,
          ["A dry window in one scene is not evidence that the water body never blooms."],
        )
      : base(
          "incomplete",
          lastError ?? "The recent scenes could not be read, so there is no bloom status.",
          ["A failed read is not evidence of no bloom."],
        );
  }

  const ageWord = chosen.ageDays === 0 ? "today" : `${chosen.ageDays} day${chosen.ageDays === 1 ? "" : "s"} old`;
  const section = base(
    "measured",
    `${reading.band} signal — NDCI ${reading.ndci!.toFixed(3)} on ${chosen.date}, ${ageWord}.`,
  );
  section.band = reading.band;
  section.ndci = reading.ndci;
  section.scene = {
    id: chosen.id,
    date: chosen.date,
    ageDays: chosen.ageDays,
    cloudPct: chosen.cloudPct,
    tileId: chosen.tileId,
    stacItemUrl: chosen.stacItemUrl,
    datetime: chosen.datetime,
    collection: COLLECTION,
  };
  section.waterPixels = reading.waterPixels;
  section.validPixels = reading.validPixels;
  section.observedPixels = reading.observedPixels;
  section.windowKm = reading.windowKm ?? WINDOW_KM;
  section.lastClearScene = { date: chosen.date, ageDays: chosen.ageDays, cloudPct: chosen.cloudPct };

  if (reading.clipped) section.notes.push("The window touched the edge of the scene; only the overlapping pixels are counted.");
  section.notes.push(
    `Cloud cover is the scene-level percentage from the STAC record, not a measurement over this ${WINDOW_KM} km window.`,
  );
  section.notes.push(
    `NDCI uses B05 and B04 at 20 m over ${GRID_STEPS * GRID_STEPS} sampled pixels; B08 is used only to drop vegetated and shoreline pixels.`,
  );
  section.notes.push(
    "The water mask is JRC Global Surface Water (1984–2021 climatology), so new or very small water bodies can be missed.",
  );
  section.notes.push("The four-week trend compares this scene with the newest clear scene 20–30 days earlier, not the same pixels cloud-free.");
  return section;
}

const UNKNOWN_TREND: BloomNowSection["trend"] = {
  direction: "unknown",
  delta: null,
  previousNdci: null,
  previousDate: null,
  previousAgeDays: null,
  gapDays: null,
};

/**
 * The four-week trend, in its own invocation.
 *
 * Reading the current scene and the earlier scene in one Worker request passes
 * the platform's 18-subrequest cap on a cold click. The panel calls this route
 * after the current band arrives, and passes that band's NDCI so the earlier
 * scene is the only scene read here.
 */
export async function readBloomTrend(
  lat: number,
  lon: number,
  sceneDate: string,
  currentNdci: number,
): Promise<{ status: "measured" | "incomplete"; trend: BloomNowSection["trend"]; notes: string[] }> {
  try {
    const search = await searchScenes(lat, lon, Date.now());
    if (search.error) {
      return { status: "incomplete", trend: UNKNOWN_TREND, notes: [`The earlier scene could not be searched for: ${search.error}.`] };
    }
    const chosen = search.scenes.find((scene) => scene.date === sceneDate);
    if (!chosen) {
      return {
        status: "incomplete",
        trend: UNKNOWN_TREND,
        notes: [`The scene on ${sceneDate} is no longer in the search result, so no trend is shown.`],
      };
    }
    const previous = search.scenes.find((scene) => {
      const gap = Math.round((Date.parse(chosen.datetime) - Date.parse(scene.datetime)) / DAY_MS);
      return gap >= TREND_MIN_GAP_DAYS && gap <= TREND_MAX_GAP_DAYS;
    });
    if (!previous) {
      return {
        status: "measured",
        trend: UNKNOWN_TREND,
        notes: [`No clear scene 20–30 days before ${sceneDate}, so no four-week trend is shown.`],
      };
    }

    const reading = await readScene(previous, lat, lon);
    if (reading.ndci == null || reading.waterPixels === 0) {
      return {
        status: "measured",
        trend: UNKNOWN_TREND,
        notes: [`The scene on ${previous.date} had no usable water pixels, so no trend is shown.`],
      };
    }
    const delta = Math.round((currentNdci - reading.ndci) * 1000) / 1000;
    return {
      status: "measured",
      trend: {
        direction: delta >= TREND_DELTA ? "rising" : delta <= -TREND_DELTA ? "falling" : "flat",
        delta,
        previousNdci: reading.ndci,
        previousDate: previous.date,
        previousAgeDays: previous.ageDays,
        gapDays: Math.round((Date.parse(chosen.datetime) - Date.parse(previous.datetime)) / DAY_MS),
      },
      notes: [],
    };
  } catch (error) {
    return {
      status: "incomplete",
      trend: UNKNOWN_TREND,
      notes: [`The earlier scene could not be read (${(error as Error).message}), so no trend is shown.`],
    };
  }
}

export const BLOOM_SOURCE = SOURCE;
