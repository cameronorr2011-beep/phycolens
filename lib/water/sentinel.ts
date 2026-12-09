/**
 * "Is this water holding water right now?" — Sentinel-2 L2A via Element84
 * Earth Search STAC (keyless: plain POST to a public STAC API, no account).
 *
 *   POST https://earth-search.aws.element84.com/v1/search   → 200, GeoJSON items
 *
 * We take the newest scene over the bbox with acceptable cloud cover, read the
 * green (B03) and NIR (B08) 10 m bands plus the scene classification layer
 * (SCL, 20 m) from its cloud-optimised GeoTIFFs, and compute NDWI:
 *
 *   NDWI = (green − nir) / (green + nir)     McFeeters 1996
 *
 * Water is NDWI > 0.1 *and* NIR < 0.15 (see NdwiOptions.threshold for the three
 * live measurements that rule comes from). SCL class 6 (water) is measured over
 * the same box as an independent cross-check, and clouds/shadows are excluded
 * from both.
 *
 * This is the "current" half of the picture: JRC stops in 2020, Sentinel-2
 * keeps going, and every answer here carries the scene id and acquisition date.
 */
import { growBBox } from "./bbox";
import { readBandWindow, readCogMeta, type CogMeta } from "./cog";
import type { CurrentStatus, Provenance } from "./types";

export const EARTH_SEARCH = {
  name: "Sentinel-2 L2A via Element84 Earth Search",
  searchUrl: "https://earth-search.aws.element84.com/v1/search",
  collections: ["sentinel-2-c1-l2a", "sentinel-2-l2a"],
  resolutionM: 10,
  licence:
    "Copernicus Sentinel data — free and open, attribution 'Contains modified Copernicus Sentinel data'",
} as const;

/** Reflectance offset for L2A products from baseline 04.00 onwards. */
const BOA_OFFSET_L2A = 1000;
/** NIR reflectance above this is never open water (salt, sand, soil, vegetation). */
const NIR_DARK_MAX = 0.15;

export interface SceneRef {
  id: string;
  collection: string;
  acquiredAt: string;
  cloudCoverPct: number | null;
  greenUrl: string;
  nirUrl: string;
  sclUrl: string | null;
  stacUrl: string;
  bbox: [number, number, number, number] | null;
  /**
   * BOA offset that still has to be subtracted from the stored DN.
   *
   * This is not cosmetic: Earth Search's legacy collection is harmonised
   * (`earthsearch:boa_offset_applied: true`, offset already removed, DN 316 over
   * Lake Baikal), while Collection-1 assets carry the raw +1000 offset
   * (DN 1403 over the same kind of water). Subtracting 1000 from harmonised DN
   * makes reflectance negative and flips the sign of NDWI, so the flag decides.
   */
  boaOffset: number;
  harmonized: boolean;
}

export interface FindSceneOptions {
  /** How far back to look. Default 180 days. */
  daysBack?: number;
  /** Reject scenes cloudier than this (scene-wide eo:cloud_cover). Default 40. */
  maxCloudPct?: number;
  /** Items to inspect before giving up. Default 12. */
  maxCandidates?: number;
}

/** Newest Sentinel-2 scene over a bbox that has the bands we need. */
export async function findLatestScene(
  bbox: { west: number; south: number; east: number; north: number },
  opts: FindSceneOptions = {},
): Promise<SceneRef | null> {
  const scenes = await searchScenes(bbox, opts);
  return scenes[0] ?? null;
}

/** Up to `limit` candidate scenes, newest first. */
export async function searchScenes(
  bbox: { west: number; south: number; east: number; north: number },
  opts: FindSceneOptions = {},
): Promise<SceneRef[]> {
  const daysBack = opts.daysBack ?? 180;
  const maxCloudPct = opts.maxCloudPct ?? 40;
  const start = new Date(Date.now() - daysBack * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const body = {
    collections: EARTH_SEARCH.collections,
    bbox: [bbox.west, bbox.south, bbox.east, bbox.north],
    datetime: `${start}/..`,
    limit: opts.maxCandidates ?? 12,
    sortby: [{ field: "properties.datetime", direction: "desc" }],
    query: { "eo:cloud_cover": { lt: maxCloudPct } },
  };
  const res = await fetch(EARTH_SEARCH.searchUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "PhycoLens/1.0 water Sentinel-2" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Earth Search returned HTTP ${res.status}`);
  const json: any = await res.json();
  const scenes: SceneRef[] = [];
  for (const feature of json?.features ?? []) {
    const assets = feature.assets ?? {};
    const green = assets.green?.href;
    const nir = assets.nir?.href;
    if (!green || !nir) continue;
    const props: Record<string, any> = feature.properties ?? {};
    const harmonized = props["earthsearch:boa_offset_applied"] === true;
    const baseline = Number.parseFloat(String(props["s2:processing_baseline"] ?? "0"));
    const boaOffset = harmonized ? 0 : Number.isFinite(baseline) && baseline >= 4 ? BOA_OFFSET_L2A : 0;
    scenes.push({
      id: String(feature.id),
      collection: String(feature.collection ?? "sentinel-2-l2a"),
      acquiredAt: String(feature.properties?.datetime ?? ""),
      cloudCoverPct:
        typeof feature.properties?.["eo:cloud_cover"] === "number" ? feature.properties["eo:cloud_cover"] : null,
      greenUrl: green,
      nirUrl: nir,
      sclUrl: assets.scl?.href ?? null,
      stacUrl: `https://earth-search.aws.element84.com/v1/collections/${feature.collection}/items/${feature.id}`,
      bbox: Array.isArray(feature.bbox) && feature.bbox.length === 4 ? (feature.bbox as [number, number, number, number]) : null,
      boaOffset,
      harmonized,
    });
  }
  return scenes;
}

const metaCache = new Map<string, CogMeta>();
async function metaFor(url: string): Promise<CogMeta> {
  const hit = metaCache.get(url);
  if (hit) return hit;
  const meta = await readCogMeta(url);
  metaCache.set(url, meta);
  return meta;
}

export interface NdwiOptions {
  /** Half-width of the sampled box in metres. Default 320 m (64 px at 10 m). */
  radiusM?: number;
  /**
   * NDWI threshold for water. Default 0.1.
   *
   * A single hard threshold cannot separate the cases we measured live:
   *   Kati Thanda–Lake Eyre salt pan, 2026-12-07: NDWI ≈ 0.05, NIR ≈ 0.39
   *   Lake Victoria (turbid), 2026-11-29:         NDWI ≈ 0.23, NIR ≈ 0.025
   *   Lake Baikal (clear), 2026-12-05:            NDWI ≈ 0.48, NIR ≈ 0.011
   * 0.3 would call the turbid lake dry; 0 would call the dry pan water. So the
   * test is both NDWI > 0.1 and NIR < 0.15 — water absorbs NIR, salt and soil
   * reflect it. That rule matches the scene's own SCL on all three.
   */
  threshold?: number;
  maxPixels?: number;
}

export interface NdwiResult {
  status: CurrentStatus;
  reason: string;
  waterShare: number | null;
  sclWaterShare: number | null;
  ndwiMean: number | null;
  usablePixels: number;
  /** Share of the window that survived cloud/shadow masking (0–1). */
  usableShare: number;
  cloudShare: number | null;
  sampledMetres: number;
  provenance: Provenance;
}

/**
 * Computes NDWI over a small box around a point for one scene, masks clouds
 * with the scene's own SCL band, and turns that into a dated statement.
 */
export async function sampleNdwi(scene: SceneRef, lat: number, lon: number, opts: NdwiOptions = {}): Promise<NdwiResult> {
  const radiusM = opts.radiusM ?? 320;
  const threshold = opts.threshold ?? 0.1;
  const boaOffset = scene.boaOffset;
  const maxPixels = opts.maxPixels ?? 128;
  const box = growBBox({ west: lon, south: lat, east: lon, north: lat }, radiusM);

  const [greenMeta, nirMeta] = await Promise.all([metaFor(scene.greenUrl), metaFor(scene.nirUrl)]);
  const [green, nir, scl] = await Promise.all([
    readBandWindow(scene.greenUrl, box, maxPixels).catch(() => null),
    readBandWindow(scene.nirUrl, box, maxPixels).catch(() => null),
    scene.sclUrl
      ? readBandWindow(scene.sclUrl, box, Math.ceil(maxPixels / 2)).catch(() => null)
      : Promise.resolve(null),
  ]);

  const provenance: Provenance = {
    source: `${EARTH_SEARCH.name} — NDWI`,
    sourceUrl: scene.stacUrl,
    licence: EARTH_SEARCH.licence,
    dateRange: scene.acquiredAt,
    datasetDate: scene.acquiredAt,
    retrievedAt: new Date().toISOString(),
  };

  if (!green || !nir || green.width !== nir.width || green.height !== nir.height) {
    return {
      status: "unknown",
      reason: "could not read matching green/NIR windows from the scene COGs",
      waterShare: null,
      sclWaterShare: null,
      ndwiMean: null,
      usablePixels: 0,
      usableShare: 0,
      cloudShare: null,
      sampledMetres: radiusM * 2,
      provenance,
    };
  }

  const total = green.width * green.height;
  let usable = 0;
  let water = 0;
  let ndwiSum = 0;
  let cloud = 0;
  let sclWater = 0;
  let sclCounted = 0;

  // SCL is at 20 m while NDWI is at 10 m: the two windows cover the same box,
  // so map by proportion rather than by absolute pixel offset.
  const sclScaleX = scl ? green.width / scl.width : 0;
  const sclScaleY = scl ? green.height / scl.height : 0;

  for (let row = 0; row < green.height; row += 1) {
    for (let col = 0; col < green.width; col += 1) {
      const index = row * green.width + col;
      if (green.data[index] === 0 || nir.data[index] === 0) continue; // no data
      const g = (green.data[index] - boaOffset) / 10_000;
      const n = (nir.data[index] - boaOffset) / 10_000;
      let sclClass: number | null = null;
      if (scl) {
        const sc = Math.min(scl.width - 1, Math.floor(col / sclScaleX));
        const sr = Math.min(scl.height - 1, Math.floor(row / sclScaleY));
        sclClass = scl.data[sr * scl.width + sc];
      }
      if (sclClass != null && [0, 1, 2, 3, 8, 9, 10, 11].includes(sclClass)) {
        cloud += 1;
        continue; // nodata, saturated, shadow, cloud, cirrus, snow
      }
      if (g + n === 0) continue;
      const ndwi = (g - n) / (g + n);
      usable += 1;
      ndwiSum += ndwi;
      if (ndwi > threshold && n < NIR_DARK_MAX) water += 1;
      if (sclClass != null) {
        sclCounted += 1;
        if (sclClass === 6) sclWater += 1;
      }
    }
  }

  const usableShare = total > 0 ? usable / total : 0;
  const waterShare = usable > 0 ? water / usable : null;
  const sclWaterShare = sclCounted > 0 ? sclWater / sclCounted : null;
  const cloudShare = total > 0 ? cloud / total : null;
  const ndwiMean = usable > 0 ? ndwiSum / usable : null;

  let status: CurrentStatus = "unknown";
  let reason = "";
  if (usable < 50 || usableShare < 0.2) {
    status = "unknown";
    reason = `only ${usable} usable pixels (${(usableShare * 100).toFixed(0)}% of the window); clouds/shadow dominate the scene here`;
  } else if (waterShare != null && waterShare >= 0.1) {
    status = "holding-water";
    reason = `${(waterShare * 100).toFixed(0)}% of usable pixels are water (NDWI > ${threshold} and NIR < ${NIR_DARK_MAX}) on ${scene.acquiredAt.slice(0, 10)}`;
  } else if (waterShare != null && waterShare <= 0.02) {
    status = "dry";
    reason = `${(waterShare * 100).toFixed(1)}% of usable pixels are water (NDWI > ${threshold} and NIR < ${NIR_DARK_MAX}) on ${scene.acquiredAt.slice(0, 10)}`;
  } else {
    status = "unknown";
    reason = `ambiguous: ${((waterShare ?? 0) * 100).toFixed(1)}% water pixels (between 2% and 10%), so neither "holding" nor "dry" is supported`;
  }

  return {
    status,
    reason,
    waterShare,
    sclWaterShare,
    ndwiMean,
    usablePixels: usable,
    usableShare,
    cloudShare,
    sampledMetres: radiusM * 2,
    provenance,
  };
}

/** True when the granule footprint contains the point (1e-3° tolerance). */
function coversPoint(sceneBBox: [number, number, number, number] | null, lat: number, lon: number): boolean {
  if (!sceneBBox) return true; // unknown footprint: let the COG read decide
  return (
    lon >= sceneBBox[0] - 0.001 && lon <= sceneBBox[2] + 0.001 && lat >= sceneBBox[1] - 0.001 && lat <= sceneBBox[3] + 0.001
  );
}

export interface PointSceneResult {
  scene: SceneRef | null;
  observation: NdwiResult | null;
  tried: number;
}

interface CachedScene {
  value: PointSceneResult;
  expires: number;
}
const pointSceneCache = new Map<string, CachedScene>();
const POINT_SCENE_TTL_MS = 10 * 60 * 1000;

/**
 * Picks the scene that can actually see this point, not merely the newest one.
 *
 * Two things make the naive version wrong, and both showed up in live testing:
 *   1. A STAC search over a bbox returns any granule that intersects it, so the
 *      footprint may not contain the point at all (Lake Victoria at 33.0°E vs a
 *      granule starting at 33.24°E). We therefore search around the point and
 *      require the footprint to contain it.
 *   2. Scene-wide cloud cover is a poor proxy for the pixels over one lake, so
 *      up to three candidates are sampled and the clearest kept.
 *
 * The observation is computed at the same point, so callers can use it directly.
 */
export async function findSceneForPoint(
  lat: number,
  lon: number,
  opts: FindSceneOptions & NdwiOptions & { candidates?: number } = {},
): Promise<PointSceneResult> {
  const key = `${lat.toFixed(1)}|${lon.toFixed(1)}`;
  const cached = pointSceneCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;

  const box = growBBox({ west: lon, south: lat, east: lon, north: lat }, 400);
  const scenes = await searchScenes(box, opts);
  const candidates = scenes.filter((s) => coversPoint(s.bbox, lat, lon)).slice(0, opts.candidates ?? 3);

  let best: { scene: SceneRef; observation: NdwiResult } | null = null;
  let tried = 0;
  for (const scene of candidates) {
    tried += 1;
    try {
      const observation = await sampleNdwi(scene, lat, lon, {
        radiusM: opts.radiusM ?? 320,
        maxPixels: opts.maxPixels ?? 96,
        threshold: opts.threshold,
      });
      if (!best || observation.usableShare > best.observation.usableShare) best = { scene, observation };
      if (observation.usableShare >= 0.8) break;
    } catch {
      continue;
    }
  }

  const value: PointSceneResult = {
    scene: best?.scene ?? null,
    observation: best?.observation ?? null,
    tried,
  };
  if (pointSceneCache.size > 200) pointSceneCache.clear();
  pointSceneCache.set(key, { value, expires: Date.now() + POINT_SCENE_TTL_MS });
  return value;
}

/** Same thing for a bbox, using its centre point. */
export async function findBestScene(
  bbox: { west: number; south: number; east: number; north: number },
  opts: FindSceneOptions & NdwiOptions & { candidates?: number } = {},
): Promise<{ scene: SceneRef | null; preview: NdwiResult | null; tried: number }> {
  const result = await findSceneForPoint((bbox.north + bbox.south) / 2, (bbox.west + bbox.east) / 2, opts);
  return { scene: result.scene, preview: result.observation, tried: result.tried };
}

/** Convenience: newest usable scene + NDWI over a point, in one call. */
export async function currentWaterAt(
  lat: number,
  lon: number,
  opts: FindSceneOptions & NdwiOptions & { candidates?: number } = {},
): Promise<{ scene: SceneRef; observation: NdwiResult } | null> {
  const result = await findSceneForPoint(lat, lon, opts);
  if (!result.scene || !result.observation) return null;
  return { scene: result.scene, observation: result.observation };
}
