/**
 * SENTINEL-2 L2A FOR A SEARCHED AREA — scene search and the public entry point.
 *
 * Two keyless parts:
 *   1. Element 84 Earth Search STAC (https://earth-search.aws.element84.com/v1)
 *      finds the most recent Sentinel-2 L2A scenes whose footprint covers the
 *      requested box, inside the requested date range, under the cloud-cover
 *      limit. The box is whatever the caller searched: there is no hardcoded
 *      extent anywhere in this module.
 *   2. lib/sentinel2-window.ts reads the scene's own COGs (public
 *      `sentinel-cogs` S3 bucket, pointed at by the STAC item) through
 *      lib/cog.ts with HTTP range requests and turns the window into NDWI and
 *      NDCI statistics.
 *
 * Honesty rules:
 *  - The scene id, acquisition time, cloud cover, resolution actually read, the
 *    sampled/valid pixel counts and both thresholds are returned with the stats.
 *  - If no scene qualifies, the answer says so and repeats the date range and
 *    cloud limit that were searched.
 *  - Optical indices need clear sky. They are reported as an index, never as a
 *    chlorophyll concentration, and a missing band is an error, not a zero.
 */

import { CogError } from "./cog";
import {
  bboxOverlapFraction,
  bboxSpanDeg,
  clearSourceCache,
  daysBetween,
  errorFromFetch,
  fetchJson,
  isoDay,
  isIsoDay,
  sourceError,
  withCache,
} from "./sources";
import type { BBox, SourceMeta, SourceResult } from "./sources";
import { BANDS, MIN_INDEX_DENOMINATOR, readSceneWindow } from "./sentinel2-window";
import type { SentinelPixelStats, SentinelScene, SentinelWindowInfo } from "./sentinel2-window";

const STAC_SEARCH = "https://earth-search.aws.element84.com/v1/search";
const COLLECTION = "sentinel-2-l2a";

export const SENTINEL_CAPS = {
  /** Default maximum scene cloud cover, percent. */
  maxCloudPct: 30,
  /** Default and maximum look-back window. */
  defaultDays: 90,
  maxDays: 365,
  /** Candidate scenes inspected before giving up. */
  maxScenesTried: 3,
  /** STAC results requested per search. */
  candidateLimit: 10,
  /** Longest side of the sampled window, in pixels. */
  maxSamples: 512,
  /** A scene must cover at least this share of the searched box to be used. */
  minBboxCoveragePct: 20,
  timeoutMs: 20_000,
  ttlSeconds: 1800,
  /** NDWI above this is water (McFeeters 1996). */
  waterNdwiThreshold: 0,
  /** NDCI at or above this is counted as a bloom signal (Mishra & Mishra 2012). */
  bloomNdciThreshold: 0.05,
} as const;

export interface SceneAttempt {
  id: string;
  datetime: string;
  cloudPct: number | null;
  outcome: "used" | "skipped" | "no_valid_pixels" | "read_failed";
  reason: string | null;
}

export interface SentinelQuerySummary {
  bbox: BBox;
  from: string;
  to: string;
  daysSearched: number;
  maxCloudPct: number;
  stacRequest: {
    collections: string[];
    bbox: number[];
    datetime: string;
    maxCloudPct: number;
    sort: string;
    limit: number;
  };
}

export type SentinelAreaData =
  | {
      status: "scene";
      query: SentinelQuerySummary;
      scene: SentinelScene;
      scenesSearched: SceneAttempt[];
      window: SentinelWindowInfo;
      pixels: SentinelPixelStats;
      thresholds: { waterNdwi: number; bloomNdci: number; sclClassesKept: number[] };
      bands: Record<string, string>;
      cap: typeof SENTINEL_CAPS;
      notes: string[];
    }
  | {
      status: "no_scene";
      query: SentinelQuerySummary;
      scenesSearched: SceneAttempt[];
      message: string;
      thresholds: { waterNdwi: number; bloomNdci: number; sclClassesKept: number[] };
      cap: typeof SENTINEL_CAPS;
      notes: string[];
    };

const KEPT_SCL_CLASSES = [2, 4, 5, 6, 7];

function assetHref(feature: any, key: string, bandName: string): string | null {
  const direct = feature?.assets?.[key]?.href;
  if (typeof direct === "string" && /^https?:\/\//.test(direct) && direct.endsWith(".tif")) return direct;
  for (const [assetKey, asset] of Object.entries<any>(feature?.assets ?? {})) {
    if (assetKey.includes("-jp2")) continue;
    const href = asset?.href;
    if (typeof href !== "string" || !href.startsWith("http") || !href.endsWith(".tif")) continue;
    const bands = Array.isArray(asset?.["eo:bands"]) ? asset["eo:bands"] : [];
    if (bands.length === 1 && bands[0]?.name === bandName) return href;
  }
  return null;
}

function toScene(feature: any, searchBox: BBox): SentinelScene {
  const props = feature?.properties ?? {};
  const epsg = typeof props["proj:epsg"] === "number" ? props["proj:epsg"] : null;
  const bbox = Array.isArray(feature?.bbox) && feature.bbox.length >= 4 ? (feature.bbox.slice(0, 4) as [number, number, number, number]) : null;
  const sceneBbox: BBox | null = bbox ? { west: bbox[0], south: bbox[1], east: bbox[2], north: bbox[3] } : null;
  const datetime = typeof props.datetime === "string" ? props.datetime : "";
  const assetUrls: Record<string, string> = {};
  for (const [key, band] of Object.entries(BANDS)) {
    const href = assetHref(feature, key, band.band);
    if (href) assetUrls[key] = href;
  }
  return {
    id: String(feature?.id ?? "unknown"),
    datetime,
    date: datetime.slice(0, 10),
    cloudPct: typeof props["eo:cloud_cover"] === "number" ? Math.round(props["eo:cloud_cover"] * 10) / 10 : null,
    platform: typeof props.platform === "string" ? props.platform : null,
    boaOffsetApplied: props["earthsearch:boa_offset_applied"] !== false,
    epsg,
    utmZone:
      epsg != null && epsg >= 32601 && epsg <= 32660
        ? epsg - 32600
        : epsg != null && epsg >= 32701 && epsg <= 32760
          ? epsg - 32700
          : null,
    utmHemisphere:
      epsg != null && epsg >= 32601 && epsg <= 32660 ? "N" : epsg != null && epsg >= 32701 && epsg <= 32760 ? "S" : null,
    tileId:
      typeof props["sentinel:utm_zone"] === "number"
        ? `${props["sentinel:utm_zone"]}${props["sentinel:latitude_band"] ?? ""}${props["sentinel:grid_square"] ?? ""}`
        : null,
    bbox,
    coveragePctOfSearchBox: sceneBbox ? Math.round(bboxOverlapFraction(searchBox, sceneBbox) * 1000) / 10 : 0,
    stacItemUrl: `https://earth-search.aws.element84.com/v1/collections/${COLLECTION}/items/${encodeURIComponent(String(feature?.id ?? ""))}`,
    thumbnailUrl: typeof feature?.assets?.thumbnail?.href === "string" ? feature.assets.thumbnail.href : null,
    visualUrl: assetHref(feature, "visual", "B04"),
    assetUrls,
  };
}

export interface SentinelQuery {
  bbox: BBox;
  /** YYYY-MM-DD, inclusive. Defaults to `to` minus 90 days. */
  from?: string | null;
  /** YYYY-MM-DD, inclusive. Defaults to today (UTC). */
  to?: string | null;
  maxCloudPct?: number;
}

export async function fetchSentinelArea(query: SentinelQuery): Promise<SourceResult<SentinelAreaData>> {
  const startedAt = Date.now();
  const fetchedAt = new Date().toISOString();
  const bbox = query.bbox;

  const to = isIsoDay(query.to) ? query.to : isoDay(new Date());
  const defaultFrom = isoDay(new Date(Date.parse(`${to}T00:00:00Z`) - SENTINEL_CAPS.defaultDays * 86_400_000));
  const from = isIsoDay(query.from) ? query.from : defaultFrom;
  const maxCloudPct = Math.max(1, Math.min(query.maxCloudPct ?? SENTINEL_CAPS.maxCloudPct, 100));

  const baseMeta = (cached: boolean, extraUrls?: string[]): SourceMeta => ({
    source: "sentinel2",
    label: "Sentinel-2 L2A via Element 84 Earth Search",
    url: STAC_SEARCH,
    extraUrls,
    fetchedAt,
    cached,
    ttlSeconds: SENTINEL_CAPS.ttlSeconds,
    durationMs: Date.now() - startedAt,
  });

  const span = bboxSpanDeg(bbox);
  if (span.lon > 20 || span.lat > 20) {
    return {
      ok: false,
      error: sourceError(
        "sentinel2",
        "invalid_input",
        `The searched box is ${span.lon.toFixed(1)}° × ${span.lat.toFixed(1)}°; one Sentinel-2 tile covers about 1.1° × 1.1°, so a box this large cannot be answered by a single scene. Search a smaller area.`,
      ),
      meta: baseMeta(false),
      warnings: [],
    };
  }

  const daysSearched = daysBetween(from, to);
  if (daysSearched == null || daysSearched < 0) {
    return {
      ok: false,
      error: sourceError("sentinel2", "invalid_input", "The date range must be two YYYY-MM-DD dates with `from` no later than `to`."),
      meta: baseMeta(false),
      warnings: [],
    };
  }
  if (daysSearched > SENTINEL_CAPS.maxDays) {
    return {
      ok: false,
      error: sourceError(
        "sentinel2",
        "invalid_input",
        `The date range is ${daysSearched} days; the Sentinel-2 search is capped at ${SENTINEL_CAPS.maxDays} days per call.`,
      ),
      meta: baseMeta(false),
      warnings: [],
    };
  }

  const querySummary: SentinelQuerySummary = {
    bbox,
    from,
    to,
    daysSearched,
    maxCloudPct,
    stacRequest: {
      collections: [COLLECTION],
      bbox: [bbox.west, bbox.south, bbox.east, bbox.north],
      datetime: `${from}T00:00:00Z/${to}T23:59:59Z`,
      maxCloudPct,
      sort: "properties.datetime descending (most recent first)",
      limit: SENTINEL_CAPS.candidateLimit,
    },
  };

  const cacheKey = `sentinel:${[bbox.west, bbox.south, bbox.east, bbox.north].join(",")}:${from}:${to}:${maxCloudPct}`;

  const cachedResult = await withCache<SourceResult<SentinelAreaData>>(cacheKey, SENTINEL_CAPS.ttlSeconds, async () => {
    const outcome = await fetchJson(STAC_SEARCH, {
      method: "POST",
      timeoutMs: SENTINEL_CAPS.timeoutMs,
      attempts: 2,
      headers: { "user-agent": "PhycoLens/1.0 Sentinel-2 STAC search" },
      body: {
        collections: [COLLECTION],
        bbox: [bbox.west, bbox.south, bbox.east, bbox.north],
        datetime: `${from}T00:00:00Z/${to}T23:59:59Z`,
        query: { "eo:cloud_cover": { lt: maxCloudPct } },
        sortby: [{ field: "properties.datetime", direction: "desc" }],
        limit: SENTINEL_CAPS.candidateLimit,
      },
    });

    if (!outcome.ok) {
      return {
        ok: false,
        error: errorFromFetch("sentinel2", outcome, "Earth Search STAC query"),
        meta: baseMeta(false),
        warnings: [],
      } satisfies SourceResult<SentinelAreaData>;
    }

    const features: any[] = Array.isArray(outcome.json?.features)
      ? outcome.json.features.slice(0, SENTINEL_CAPS.candidateLimit)
      : [];
    const matched = typeof outcome.json?.context?.matched === "number" ? outcome.json.context.matched : features.length;

    if (!features.length) {
      const data: SentinelAreaData = {
        status: "no_scene",
        query: querySummary,
        scenesSearched: [],
        message: `No Sentinel-2 L2A scene with cloud cover below ${maxCloudPct}% covers this box between ${from} and ${to} (${daysSearched} days searched).`,
        thresholds: { waterNdwi: SENTINEL_CAPS.waterNdwiThreshold, bloomNdci: SENTINEL_CAPS.bloomNdciThreshold, sclClassesKept: KEPT_SCL_CLASSES },
        cap: SENTINEL_CAPS,
        notes: [
          "Nothing was estimated or substituted. The date range can be widened (up to 365 days) or the cloud-cover limit raised.",
        ],
      };
      return { ok: true, data, meta: baseMeta(false), warnings: [] } satisfies SourceResult<SentinelAreaData>;
    }

    const scenes = features.map((feature) => toScene(feature, bbox));
    const tryOrder = [
      ...scenes.filter((scene) => scene.coveragePctOfSearchBox >= SENTINEL_CAPS.minBboxCoveragePct),
      ...scenes.filter((scene) => scene.coveragePctOfSearchBox < SENTINEL_CAPS.minBboxCoveragePct),
    ].slice(0, SENTINEL_CAPS.maxScenesTried);

    const attempts: SceneAttempt[] = [];
    const notes: string[] = [];
    let lastError: CogError | null = null;
    let readSucceeded = false;

    for (const scene of tryOrder) {
      if (scene.coveragePctOfSearchBox < SENTINEL_CAPS.minBboxCoveragePct) {
        attempts.push({
          id: scene.id,
          datetime: scene.datetime,
          cloudPct: scene.cloudPct,
          outcome: "skipped",
          reason: `covers only ${scene.coveragePctOfSearchBox}% of the searched box (minimum ${SENTINEL_CAPS.minBboxCoveragePct}%)`,
        });
        continue;
      }
      try {
        const read = await readSceneWindow(scene, bbox, {
          timeoutMs: SENTINEL_CAPS.timeoutMs,
          maxSamples: SENTINEL_CAPS.maxSamples,
          waterNdwi: SENTINEL_CAPS.waterNdwiThreshold,
          bloomNdci: SENTINEL_CAPS.bloomNdciThreshold,
        });
        readSucceeded = true;
        if (read.stats.valid === 0) {
          attempts.push({
            id: scene.id,
            datetime: scene.datetime,
            cloudPct: scene.cloudPct,
            outcome: "no_valid_pixels",
            reason: "no usable pixels after cloud masking",
          });
          continue;
        }
        attempts.push({ id: scene.id, datetime: scene.datetime, cloudPct: scene.cloudPct, outcome: "used", reason: null });

        if (!read.stats.sclAvailable) {
          notes.push("The scene classification layer (SCL) could not be read, so no cloud mask was applied; every finite pixel counts as valid.");
        }
        if (read.window.clippedToScene) {
          notes.push("The searched box extends past this scene's footprint, so the indices cover only the overlapping part.");
        }
        if (scene.coveragePctOfSearchBox < 100) notes.push(`This scene covers ${scene.coveragePctOfSearchBox}% of the searched box.`);
        notes.push(
          "NDWI and NDCI are optical indices on 10–20 m pixels, not measured chlorophyll. Mixed pixels, shallow water and suspended sediment shift them.",
        );
        notes.push(
          scene.boaOffsetApplied
            ? "Reflectance = DN × 0.0001; the STAC item reports earthsearch:boa_offset_applied = true, so the L2A BOA offset is already in the pixels. Nodata DN 0 is excluded."
            : "Reflectance = DN × 0.0001 − 0.1 (L2A BOA offset applied here because the STAC item does not report it as pre-applied). Nodata DN 0 is excluded.",
        );
        notes.push(
          `Pixels whose NDWI or NDCI denominator is below ${MIN_INDEX_DENOMINATOR} reflectance are skipped rather than divided by near-zero.`,
        );
        if (read.stats.ndciUnusable) notes.push(`${read.stats.ndciUnusable} water pixel(s) had no usable NDCI for that reason.`);

        const data: SentinelAreaData = {
          status: "scene",
          query: querySummary,
          scene,
          scenesSearched: attempts,
          window: read.window,
          pixels: read.stats,
          thresholds: { waterNdwi: SENTINEL_CAPS.waterNdwiThreshold, bloomNdci: SENTINEL_CAPS.bloomNdciThreshold, sclClassesKept: KEPT_SCL_CLASSES },
          bands: read.bands,
          cap: SENTINEL_CAPS,
          notes,
        };
        return {
          ok: true,
          data,
          meta: baseMeta(false, [scene.stacItemUrl, ...Object.values(read.bands).filter(Boolean).slice(0, 5)]),
          warnings: [],
        } satisfies SourceResult<SentinelAreaData>;
      } catch (err) {
        lastError = err instanceof CogError ? err : new CogError("format", err instanceof Error ? err.message : "unknown read failure");
        attempts.push({
          id: scene.id,
          datetime: scene.datetime,
          cloudPct: scene.cloudPct,
          outcome: "read_failed",
          reason: lastError.message,
        });
      }
    }

    if (!readSucceeded && lastError) {
      return {
        ok: false,
        error: sourceError(
          "sentinel2",
          lastError.kind === "unsupported" ? "unsupported" : "upstream",
          `Sentinel-2 scenes matched the search but their pixels could not be read: ${lastError.message}`,
        ),
        meta: baseMeta(false),
        warnings: attempts.map((a) => `${a.id}: ${a.reason ?? a.outcome}`),
      } satisfies SourceResult<SentinelAreaData>;
    }

    const data: SentinelAreaData = {
      status: "no_scene",
      query: querySummary,
      scenesSearched: attempts,
      message: `${matched} Sentinel-2 L2A scene(s) matched the search (cloud < ${maxCloudPct}%, ${from} to ${to}), but none produced usable pixels in this box.`,
      thresholds: { waterNdwi: SENTINEL_CAPS.waterNdwiThreshold, bloomNdci: SENTINEL_CAPS.bloomNdciThreshold, sclClassesKept: KEPT_SCL_CLASSES },
      cap: SENTINEL_CAPS,
      notes: [
        "A cloudy scene is reported as having no usable pixels rather than being scored as clear water.",
        "Widen the date range or raise the cloud-cover limit to find a clearer acquisition.",
      ],
    };
    return { ok: true, data, meta: baseMeta(false), warnings: [] } satisfies SourceResult<SentinelAreaData>;
  });

  if (!cachedResult.value.ok) clearSourceCache(cacheKey);

  const result = { ...cachedResult.value } as SourceResult<SentinelAreaData>;
  result.meta = {
    ...result.meta,
    cached: cachedResult.cached,
    durationMs: Date.now() - startedAt,
    fetchedAt: cachedResult.cached ? result.meta.fetchedAt : fetchedAt,
  };
  return result;
}

export { latLonToUtm, utmToLatLon } from "./sentinel2-crs";
export { BANDS, MIN_INDEX_DENOMINATOR, SCL_LABELS, VALID_SCL } from "./sentinel2-window";
export type { SentinelPixelStats, SentinelScene, SentinelWindowInfo } from "./sentinel2-window";
