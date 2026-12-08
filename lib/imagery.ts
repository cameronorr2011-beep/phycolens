/**
 * KEYLESS SENTINEL-2 TRUE-COLOUR IMAGERY FOR THE MAP.
 *
 * The map layer is drawn from two public endpoints, neither of which needs an
 * account, a token or a key:
 *
 *   1. Element 84 Earth Search STAC on AWS (`earth-search.aws.element84.com/v1`),
 *      which lists Copernicus Sentinel-2 L2A items and their cloud cover. The
 *      search is what proves a scene exists for *this* area and *this* date.
 *   2. The `sentinel-cogs` S3 bucket that the STAC item points at. The
 *      true-colour asset (`TCI.tif`) is a Cloud-Optimized GeoTIFF, so only the
 *      bytes covering the searched box are fetched with HTTP range requests.
 *
 * Honesty rules, because a map layer that quietly shows last year's pixels is
 * worse than no layer:
 *  - Scene cloud cover from STAC is scene-wide. It says nothing about the lake
 *    in front of you, so the scene classification band is read over the box and
 *    the clear-sky share *there* is reported. A scene that is mostly cloud over
 *    the searched area is rejected and the next candidate is tried.
 *  - If no candidate clears the thresholds the answer is `no_scene`, with the
 *    range searched and every candidate's reason. Nothing older is substituted.
 *  - The acquisition date travels with the image and is rendered beside it.
 */

import { CogError, readCogWindow } from "./cog";
import { readCogRgbWindow } from "./cog-rgb";
import { encodePng } from "./png";
import { latLonToUtm } from "./sentinel2-crs";
import { bboxOverlapFraction, daysBetween, fetchJson, isoDay, withCache } from "./sources";
import type { BBox } from "./sources";

const STAC = "https://earth-search.aws.element84.com/v1";
const COLLECTION = "sentinel-2-l2a";
const UA = { "user-agent": "PhycoLens/1.0 keyless Sentinel-2 imagery" };

export const IMAGERY_CAPS = {
  /** Default and maximum scene cloud cover accepted at the STAC level, percent. */
  maxCloudPct: 40,
  /** Default look-back window, days. */
  defaultDays: 120,
  maxDays: 365,
  /** STAC items requested per search. */
  candidateLimit: 8,
  /** Candidates whose pixels are inspected before giving up. */
  maxCandidatesTried: 3,
  /** Share of the searched box that must be clear sky for a scene to be used. */
  minClearPctOverArea: 60,
  /** Share of the searched box a scene must cover to be considered at all. */
  minCoveragePct: 20,
  /** The box must fit inside one scene; roughly one Sentinel-2 tile. */
  maxBoxDeg: 2,
  /** Rendered image size, pixels per side. */
  size: 512,
  minSize: 192,
  maxSize: 768,
  /** A scene older than this many days is labelled stale. */
  staleAfterDays: 10,
  timeoutMs: 20_000,
  searchTtlSeconds: 1_800,
  itemTtlSeconds: 21_600,
} as const;

/**
 * Display stretch for the 8-bit true-colour values.
 *
 * Sentinel-2 TCI is a view-ready product, but a late-autumn, low-sun scene reads
 * almost black at its native scaling (mean luma ~32/255 over Madison). A single
 * gain lifts it to something a map can be read against, and it is disclosed in
 * the payload so nobody mistakes it for calibrated reflectance.
 */
export const DISPLAY_GAIN = 1.7;

export const IMAGERY_ATTRIBUTION =
  "Sentinel-2 L2A true colour — Copernicus Sentinel data (ESA), processed by Element 84, tiles from the AWS Open Data sentinel-cogs bucket (CC BY 4.0)";

export interface ImageryScene {
  id: string;
  datetime: string;
  /** YYYY-MM-DD acquisition date, the value shown on screen. */
  date: string;
  /** Scene-wide cloud cover from the STAC item, percent. */
  cloudPct: number | null;
  /** Clear-sky share inside the searched box, percent, from the SCL band. */
  clearPctOverArea: number | null;
  platform: string | null;
  tileId: string | null;
  epsg: number | null;
  utmZone: number | null;
  hemisphere: "N" | "S" | null;
  bbox: BBox | null;
  coveragePctOfBox: number;
  stacItemUrl: string;
  visualHref: string;
  sclHref: string | null;
}

export interface CandidateAttempt {
  id: string;
  date: string;
  cloudPct: number | null;
  coveragePctOfBox: number;
  clearPctOverArea: number | null;
  outcome: "used" | "skipped_coverage" | "too_cloudy" | "clear_check_failed";
  reason: string | null;
}

export interface ImageryQuery {
  bbox: BBox;
  from: string;
  to: string;
  daysSearched: number;
  maxCloudPct: number;
  stacRequest: Record<string, unknown>;
}

export type ImageryLookup =
  | {
      status: "scene";
      query: ImageryQuery;
      scene: ImageryScene;
      candidates: CandidateAttempt[];
      image: { url: string; bounds: [number, number, number, number]; size: number; attribution: string };
      notes: string[];
    }
  | {
      status: "no_scene";
      query: ImageryQuery;
      candidates: CandidateAttempt[];
      message: string;
      notes: string[];
    };

/** Deterministic bbox key with 4 decimals (~11 m), which is finer than a pixel. */
function boxKey(bbox: BBox): string {
  return [bbox.west, bbox.south, bbox.east, bbox.north].map((n) => n.toFixed(4)).join(",");
}

function assetHref(feature: any, key: string): string | null {
  const href = feature?.assets?.[key]?.href;
  return typeof href === "string" && href.startsWith("https://") ? href : null;
}

function featureBbox(feature: any): BBox | null {
  const bbox = feature?.bbox;
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  return { west: bbox[0], south: bbox[1], east: bbox[2], north: bbox[3] };
}

function utmParts(epsg: number | null): { zone: number | null; hemisphere: "N" | "S" | null } {
  if (epsg == null) return { zone: null, hemisphere: null };
  if (epsg >= 32601 && epsg <= 32660) return { zone: epsg - 32600, hemisphere: "N" };
  if (epsg >= 32701 && epsg <= 32760) return { zone: epsg - 32700, hemisphere: "S" };
  return { zone: null, hemisphere: null };
}

function toScene(feature: any, searchBox: BBox): ImageryScene | null {
  const props = feature?.properties ?? {};
  const visualHref = assetHref(feature, "visual");
  if (!visualHref) return null; // no true-colour asset: not usable as a layer
  const epsg = typeof props["proj:epsg"] === "number" ? props["proj:epsg"] : null;
  const sceneBox = featureBbox(feature);
  const datetime = typeof props.datetime === "string" ? props.datetime : "";
  const { zone, hemisphere } = utmParts(epsg);
  return {
    id: String(feature?.id ?? ""),
    datetime,
    date: datetime.slice(0, 10),
    cloudPct: typeof props["eo:cloud_cover"] === "number" ? Math.round(props["eo:cloud_cover"] * 10) / 10 : null,
    clearPctOverArea: null,
    platform: typeof props.platform === "string" ? props.platform : null,
    tileId:
      typeof props["sentinel:utm_zone"] === "number"
        ? `${props["sentinel:utm_zone"]}${props["sentinel:latitude_band"] ?? ""}${props["sentinel:grid_square"] ?? ""}`
        : null,
    epsg,
    utmZone: zone,
    hemisphere,
    bbox: sceneBox,
    coveragePctOfBox: sceneBox ? Math.round(bboxOverlapFraction(searchBox, sceneBox) * 1000) / 10 : 0,
    stacItemUrl: `${STAC}/collections/${COLLECTION}/items/${encodeURIComponent(String(feature?.id ?? ""))}`,
    visualHref,
    sclHref: assetHref(feature, "scl"),
  };
}

/**
 * UTM window that contains the whole lon/lat box. The projection curves, so the
 * edges and the centre are transformed as well as the corners.
 */
function utmBounds(bbox: BBox, zone: number, hemisphere: "N" | "S"): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i <= 8; i += 1) {
    for (let j = 0; j <= 8; j += 1) {
      const lon = bbox.west + ((bbox.east - bbox.west) * i) / 8;
      const lat = bbox.north - ((bbox.north - bbox.south) * j) / 8;
      const p = latLonToUtm(lat, lon, zone);
      // A point in the other hemisphere would make the northing nonsensical.
      if (p.hemisphere !== hemisphere) continue;
      minX = Math.min(minX, p.easting);
      maxX = Math.max(maxX, p.easting);
      minY = Math.min(minY, p.northing);
      maxY = Math.max(maxY, p.northing);
    }
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) throw new CogError("range", "the searched box falls outside this scene's UTM zone");
  return { minX, minY, maxX, maxY };
}

const CLEAR_SCL = new Set([2, 4, 5, 6, 7, 11]);
const CLOUDY_SCL = new Set([1, 3, 8, 9, 10]);

/**
 * Clear-sky share inside the box, read from the scene classification band.
 * Returns null with a reason when the band cannot be read, because "we could
 * not check" must not read as "it is clear".
 */
async function clearPctOverArea(scene: ImageryScene, bbox: BBox): Promise<{ clearPct: number | null; reason: string | null; sampled: number }> {
  if (!scene.sclHref) return { clearPct: null, reason: "the STAC item has no scene classification (SCL) asset", sampled: 0 };
  if (scene.utmZone == null || scene.hemisphere == null) {
    return { clearPct: null, reason: `the scene is in EPSG:${scene.epsg}, which is not a UTM zone`, sampled: 0 };
  }
  try {
    const bounds = utmBounds(bbox, scene.utmZone, scene.hemisphere);
    const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
    const win = await readCogWindow(scene.sclHref, {
      ...bounds,
      targetRes: Math.max(20, span / 96),
      maxSamples: 160,
      timeoutMs: IMAGERY_CAPS.timeoutMs,
    });
    let clear = 0;
    let cloudy = 0;
    for (let i = 0; i < win.data.length; i += 1) {
      const cls = win.data[i];
      if (!Number.isFinite(cls)) continue;
      if (CLEAR_SCL.has(cls)) clear += 1;
      else if (CLOUDY_SCL.has(cls)) cloudy += 1;
    }
    const total = clear + cloudy;
    if (!total) return { clearPct: null, reason: "the scene classification band had no usable classes over this box", sampled: 0 };
    return { clearPct: Math.round((clear / total) * 1000) / 10, reason: null, sampled: total };
  } catch (err) {
    return {
      clearPct: null,
      reason: err instanceof CogError ? err.message : err instanceof Error ? err.message : "the scene classification band could not be read",
      sampled: 0,
    };
  }
}

async function searchCandidates(bbox: BBox, from: string, to: string, maxCloudPct: number): Promise<{
  features: any[];
  matched: number;
  error: string | null;
}> {
  const key = `imagery:search:${boxKey(bbox)}:${from}:${to}:${maxCloudPct}`;
  const cached = await withCache(key, IMAGERY_CAPS.searchTtlSeconds, async () => {
    const outcome = await fetchJson(`${STAC}/search`, {
      method: "POST",
      timeoutMs: IMAGERY_CAPS.timeoutMs,
      attempts: 2,
      headers: { "content-type": "application/json", ...UA },
      body: {
        collections: [COLLECTION],
        bbox: [bbox.west, bbox.south, bbox.east, bbox.north],
        datetime: `${from}T00:00:00Z/${to}T23:59:59Z`,
        query: { "eo:cloud_cover": { lt: maxCloudPct } },
        sortby: [{ field: "properties.datetime", direction: "desc" }],
        limit: IMAGERY_CAPS.candidateLimit,
      },
    });
    if (!outcome.ok) {
      return {
        features: [] as any[],
        matched: 0,
        error: `Earth Search returned ${outcome.status || "no response"}`,
      };
    }
    return {
      features: Array.isArray(outcome.json?.features) ? outcome.json.features : [],
      matched: typeof outcome.json?.context?.matched === "number" ? outcome.json.context.matched : 0,
      error: null,
    };
  });
  return cached.value;
}

/** Fetch one STAC item by id. Only Earth Search is ever contacted. */
export async function fetchItem(itemId: string): Promise<ImageryScene> {
  if (!/^[A-Za-z0-9_.-]+$/.test(itemId)) throw new CogError("format", "the item id contains characters a STAC item id cannot have");
  const cached = await withCache(`imagery:item:${itemId}`, IMAGERY_CAPS.itemTtlSeconds, async () => {
    const outcome = await fetchJson(`${STAC}/collections/${COLLECTION}/items/${encodeURIComponent(itemId)}`, {
      timeoutMs: IMAGERY_CAPS.timeoutMs,
      attempts: 2,
      headers: { accept: "application/geo+json", ...UA },
    });
    if (!outcome.ok || !outcome.json) throw new CogError("fetch", `Earth Search has no item ${itemId} (HTTP ${outcome.status || 0})`);
    const scene = toScene(outcome.json, featureBbox(outcome.json) ?? { west: 0, south: 0, east: 0, north: 0 });
    if (!scene) throw new CogError("unsupported", `item ${itemId} has no true-colour (visual) asset`);
    return scene;
  });
  return cached.value;
}

/**
 * Newest Sentinel-2 scene whose *pixels over this box* are mostly clear.
 * Candidates are tried newest first; a cloudy scene is reported and skipped.
 */
export async function findImageryScene(
  bbox: BBox,
  opts: { maxCloudPct?: number; days?: number; to?: string } = {},
): Promise<ImageryLookup> {
  const today = isoDay(new Date());
  const to = opts.to && /^\d{4}-\d{2}-\d{2}$/.test(opts.to) ? opts.to : today;
  const days = Math.min(IMAGERY_CAPS.maxDays, Math.max(1, Math.round(opts.days ?? IMAGERY_CAPS.defaultDays)));
  const from = isoDay(new Date(Date.parse(`${to}T00:00:00Z`) - days * 86_400_000));
  const maxCloudPct = Math.max(1, Math.min(100, opts.maxCloudPct ?? IMAGERY_CAPS.maxCloudPct));

  const query: ImageryQuery = {
    bbox,
    from,
    to,
    daysSearched: daysBetween(from, to) ?? days,
    maxCloudPct,
    stacRequest: {
      collections: [COLLECTION],
      bbox: [bbox.west, bbox.south, bbox.east, bbox.north],
      datetime: `${from}T00:00:00Z/${to}T23:59:59Z`,
      maxCloudPct,
      sort: "properties.datetime descending",
      limit: IMAGERY_CAPS.candidateLimit,
    },
  };

  const search = await searchCandidates(bbox, from, to, maxCloudPct);
  if (search.error) {
    return {
      status: "no_scene",
      query,
      candidates: [],
      message: `${search.error}, so no imagery could be checked for this area. Nothing cached or older is substituted.`,
      notes: ["The map keeps its base imagery; the Sentinel-2 layer is simply absent."],
    };
  }

  const scenes = search.features
    .map((feature) => toScene(feature, bbox))
    .filter((scene): scene is ImageryScene => scene != null);
  const ordered = [...scenes.filter((s) => s.coveragePctOfBox >= IMAGERY_CAPS.minCoveragePct), ...scenes.filter((s) => s.coveragePctOfBox < IMAGERY_CAPS.minCoveragePct)];

  const candidates: CandidateAttempt[] = [];
  for (const scene of ordered.slice(0, IMAGERY_CAPS.maxCandidatesTried)) {
    if (scene.coveragePctOfBox < IMAGERY_CAPS.minCoveragePct) {
      candidates.push({
        id: scene.id,
        date: scene.date,
        cloudPct: scene.cloudPct,
        coveragePctOfBox: scene.coveragePctOfBox,
        clearPctOverArea: null,
        outcome: "skipped_coverage",
        reason: `covers ${scene.coveragePctOfBox}% of the searched box (minimum ${IMAGERY_CAPS.minCoveragePct}%)`,
      });
      continue;
    }
    const clear = await clearPctOverArea(scene, bbox);
    if (clear.clearPct == null) {
      candidates.push({
        id: scene.id,
        date: scene.date,
        cloudPct: scene.cloudPct,
        coveragePctOfBox: scene.coveragePctOfBox,
        clearPctOverArea: null,
        outcome: "clear_check_failed",
        reason: clear.reason,
      });
      continue;
    }
    if (clear.clearPct < IMAGERY_CAPS.minClearPctOverArea) {
      candidates.push({
        id: scene.id,
        date: scene.date,
        cloudPct: scene.cloudPct,
        coveragePctOfBox: scene.coveragePctOfBox,
        clearPctOverArea: clear.clearPct,
        outcome: "too_cloudy",
        reason: `only ${clear.clearPct}% of this box is clear sky in this scene (minimum ${IMAGERY_CAPS.minClearPctOverArea}%)`,
      });
      continue;
    }

    const used: ImageryScene = { ...scene, clearPctOverArea: clear.clearPct };
    candidates.push({
      id: scene.id,
      date: scene.date,
      cloudPct: scene.cloudPct,
      coveragePctOfBox: scene.coveragePctOfBox,
      clearPctOverArea: clear.clearPct,
      outcome: "used",
      reason: null,
    });
    return {
      status: "scene",
      query,
      scene: used,
      candidates,
      image: {
        url: `/api/sentinel/imagery/png?bbox=${boxKey(bbox)}&item=${encodeURIComponent(scene.id)}&size=${IMAGERY_CAPS.size}`,
        bounds: [bbox.west, bbox.south, bbox.east, bbox.north],
        size: IMAGERY_CAPS.size,
        attribution: IMAGERY_ATTRIBUTION,
      },
      notes: [
        "Cloud cover on the STAC item is scene-wide; the clear-sky share quoted here is measured over the searched box from the SCL band.",
        `The visible layer is the true-colour (TCI) asset of ${scene.id}, not a colour composite made here.`,
      ],
    };
  }

  return {
    status: "no_scene",
    query,
    candidates,
    message: search.matched
      ? `${Math.max(search.matched, scenes.length)} Sentinel-2 scene(s) with under ${maxCloudPct}% cloud cover matched this box between ${from} and ${to}, but none had a clear-sky view of the area (min ${IMAGERY_CAPS.minClearPctOverArea}% clear).`
      : `No Sentinel-2 L2A scene with under ${maxCloudPct}% cloud cover covers this box between ${from} and ${to} (${query.daysSearched} days searched).`,
    notes: [
      "No older, cloudier or less-covered scene is shown instead — the layer stays off until a clear acquisition exists.",
      "A wider date range or a higher cloud limit can be requested; both are reported in the response.",
    ],
  };
}

/* ------------------------------------------------------------------------- *
 * Rendering: UTM COG window → north-up RGBA crop → PNG.
 * ------------------------------------------------------------------------- */

interface CachedImage {
  png: Uint8Array;
  at: number;
  width: number;
  height: number;
  validPct: number;
  sourceRes: number;
}

const imageCache = new Map<string, CachedImage>();
const IMAGE_CACHE_BYTES = 48 * 1024 * 1024;
let imageCacheBytes = 0;

function rememberImage(key: string, image: CachedImage): void {
  const existing = imageCache.get(key);
  if (existing) imageCacheBytes -= existing.png.length;
  imageCache.set(key, image);
  imageCacheBytes += image.png.length;
  while (imageCacheBytes > IMAGE_CACHE_BYTES && imageCache.size > 1) {
    const oldest = imageCache.keys().next().value as string;
    const dropped = imageCache.get(oldest);
    if (dropped) imageCacheBytes -= dropped.png.length;
    imageCache.delete(oldest);
  }
}

export interface RenderedImagery {
  png: Uint8Array;
  width: number;
  height: number;
  /** Share of output pixels that had real satellite data, percent. */
  validPct: number;
  /** Metres per source pixel actually read. */
  sourceRes: number;
  cached: boolean;
}

/**
 * Render a north-up true-colour crop of `bbox` from the scene's TCI COG.
 * Output pixel centres are projected into the scene's UTM zone and sampled
 * nearest-neighbour; pixels with no data become transparent rather than black.
 */
export async function renderTrueColour(scene: ImageryScene, bbox: BBox, size: number): Promise<RenderedImagery> {
  if (scene.utmZone == null || scene.hemisphere == null) {
    throw new CogError("unsupported", `the true-colour asset is in EPSG:${scene.epsg}; only UTM scenes are rendered`);
  }
  const px = Math.min(IMAGERY_CAPS.maxSize, Math.max(IMAGERY_CAPS.minSize, Math.round(size)));
  const key = `${scene.id}:${sizeKey(bbox)}:${px}`;
  const hit = imageCache.get(key);
  if (hit) return { png: hit.png, width: hit.width, height: hit.height, validPct: hit.validPct, sourceRes: hit.sourceRes, cached: true };

  const bounds = utmBounds(bbox, scene.utmZone, scene.hemisphere);
  const outRes = Math.max((bounds.maxX - bounds.minX) / px, (bounds.maxY - bounds.minY) / px);
  const win = await readCogRgbWindow(scene.visualHref, {
    ...bounds,
    targetRes: outRes,
    maxSamples: px * 2,
    timeoutMs: IMAGERY_CAPS.timeoutMs,
  });

  const rgba = new Uint8Array(px * px * 4);
  let valid = 0;
  for (let row = 0; row < px; row += 1) {
    const lat = bbox.north - ((row + 0.5) / px) * (bbox.north - bbox.south);
    for (let col = 0; col < px; col += 1) {
      const lon = bbox.west + ((col + 0.5) / px) * (bbox.east - bbox.west);
      const p = latLonToUtm(lat, lon, scene.utmZone);
      if (p.hemisphere !== scene.hemisphere) continue;
      const c = Math.floor((p.easting - win.originX) / win.resX);
      const r = Math.floor((win.originY - p.northing) / win.resY);
      if (c < 0 || r < 0 || c >= win.width || r >= win.height) continue;
      const src = r * win.width + c;
      if (!win.valid[src]) continue;
      const to = (row * px + col) * 4;
      rgba[to] = Math.min(255, Math.round(win.rgb[src * 3] * DISPLAY_GAIN));
      rgba[to + 1] = Math.min(255, Math.round(win.rgb[src * 3 + 1] * DISPLAY_GAIN));
      rgba[to + 2] = Math.min(255, Math.round(win.rgb[src * 3 + 2] * DISPLAY_GAIN));
      rgba[to + 3] = 255;
      valid += 1;
    }
  }

  const validPct = Math.round((valid / (px * px)) * 1000) / 10;
  if (valid === 0) throw new CogError("range", "the scene's true-colour asset covers none of the searched box");

  const png = await encodePng(px, px, rgba);
  rememberImage(key, { png, at: Date.now(), width: px, height: px, validPct, sourceRes: Math.round(win.resX * 10) / 10 });
  return { png, width: px, height: px, validPct, sourceRes: Math.round(win.resX * 10) / 10, cached: false };
}

function sizeKey(bbox: BBox): string {
  return [bbox.west, bbox.south, bbox.east, bbox.north].map((n) => n.toFixed(4)).join(",");
}

/** Cache-Control for the imagery JSON: short when the scene is already stale. */
export function imageryCacheControl(ageDays: number | null): string {
  if (ageDays != null && ageDays > IMAGERY_CAPS.staleAfterDays) return "public, max-age=30, s-maxage=60, stale-while-revalidate=300";
  return "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
}

export function imageryCapabilities() {
  return { ...IMAGERY_CAPS, attribution: IMAGERY_ATTRIBUTION, providers: { stac: STAC, collection: COLLECTION } };
}
