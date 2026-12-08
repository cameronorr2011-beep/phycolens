/**
 * SENTINEL-2 WINDOW SAMPLING: NDWI water mask and NDCI bloom index.
 *
 * Given a STAC scene whose COG asset URLs are known, this reads just the window
 * covering the searched bbox (through lib/cog.ts, with HTTP range requests) and
 * turns those pixels into:
 *
 *   NDWI = (B03 − B08) / (B03 + B08)      water mask, threshold > 0
 *   NDCI = (B05 − B04) / (B05 + B04)      chlorophyll-a proxy, threshold ≥ 0.05
 *
 * using BOA reflectance, cloud-masked with the scene's SCL band (classes 2, 4, 5,
 * 6, 7 kept; cloud, shadow, cirrus, snow and saturated pixels dropped).
 *
 * Thresholds, sample size and timeout are passed in by the caller so this module
 * holds no policy of its own and no import cycles with lib/sentinel2.ts.
 *
 * Honesty rules kept here:
 *  - Nodata (DN 0, per the COG's GDAL_NODATA) and cloud-masked pixels are counted
 *    separately from valid ones and never treated as water or as zero bloom.
 *  - A ratio is only formed when its denominator is at least
 *    MIN_INDEX_DENOMINATOR reflectance; otherwise the pixel is skipped and
 *    counted, rather than divided by near-zero and reported as a huge index.
 *  - A missing band is an error, not a zero.
 */

import { readCogWindow, windowSampler, CogError } from "./cog";
import { bboxSizeKm } from "./sources";
import type { BBox } from "./sources";
import { latLonToUtm } from "./sentinel2-crs";

/** SCL classes kept as usable ground/water pixels. */
export const VALID_SCL = new Set([2, 4, 5, 6, 7]);

export const SCL_LABELS: Record<number, string> = {
  0: "no data",
  1: "saturated or defective",
  2: "dark area",
  3: "cloud shadow",
  4: "vegetation",
  5: "bare soil",
  6: "water",
  7: "unclassified",
  8: "cloud medium probability",
  9: "cloud high probability",
  10: "thin cirrus",
  11: "snow or ice",
};

export const BANDS = {
  green: { band: "B03", label: "Green" },
  nir: { band: "B08", label: "NIR" },
  red: { band: "B04", label: "Red" },
  rededge1: { band: "B05", label: "Red edge 1" },
  scl: { band: "SCL", label: "Scene classification" },
} as const;

export interface SentinelScene {
  id: string;
  datetime: string;
  date: string;
  cloudPct: number | null;
  platform: string | null;
  /**
   * Earth Search applies the L2A BOA offset to the pixel values before serving
   * the COGs (`earthsearch:boa_offset_applied`). When true, reflectance is
   * DN × 0.0001; when false it is DN × 0.0001 − 0.1.
   */
  boaOffsetApplied: boolean;
  epsg: number | null;
  utmZone: number | null;
  utmHemisphere: "N" | "S" | null;
  tileId: string | null;
  bbox: [number, number, number, number] | null;
  coveragePctOfSearchBox: number;
  stacItemUrl: string;
  thumbnailUrl: string | null;
  visualUrl: string | null;
  assetUrls: Record<string, string>;
}

export interface SentinelPixelStats {
  sampled: number;
  valid: number;
  validPctOfSampled: number;
  cloudMasked: number;
  water: number;
  waterPctOfValid: number;
  bloom: number;
  bloomPctOfWater: number;
  bloomPctOfValid: number;
  meanNdwiWater: number | null;
  meanNdciWater: number | null;
  maxNdciWater: number | null;
  /** Water pixels whose NDCI denominator was too close to zero to form a ratio. */
  ndciUnusable: number;
  sclAvailable: boolean;
}

export interface SentinelWindowInfo {
  resolutionM: number;
  width: number;
  height: number;
  /** UTM extent actually covered (the intersection of the box and the scene). */
  utm: { minX: number; minY: number; maxX: number; maxY: number; epsg: number };
  clippedToScene: boolean;
}

interface SceneGeometry {
  zone: number;
  hemisphere: "N" | "S";
  epsg: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Smallest index denominator we will divide by; below it a ratio is noise. */
export const MIN_INDEX_DENOMINATOR = 0.01;

const pct = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

const mean = (values: number[]): number | null =>
  values.length ? Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 1000) / 1000 : null;

export interface SentinelWindowOptions {
  /** Request timeout for each range request. */
  timeoutMs: number;
  /** Longest side of the sampled grid, in pixels. */
  maxSamples: number;
  /** NDWI above this is water. */
  waterNdwi: number;
  /** NDCI at or above this is counted as a bloom signal. */
  bloomNdci: number;
}

function chooseResolution(bbox: BBox, maxSamples: number): number {
  const { widthKm, heightKm } = bboxSizeKm(bbox);
  const spanM = Math.max(widthKm, heightKm) * 1000;
  for (const res of [20, 40, 80, 160, 320, 640, 1280]) {
    if (spanM / res <= maxSamples) return res;
  }
  return 1280;
}

function sceneGeometry(bbox: BBox, scene: SentinelScene, zone: number, hemisphere: "N" | "S"): SceneGeometry {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i <= 4; i += 1) {
    for (let j = 0; j <= 4; j += 1) {
      const lat = bbox.south + ((bbox.north - bbox.south) * j) / 4;
      const lon = bbox.west + ((bbox.east - bbox.west) * i) / 4;
      const utm = latLonToUtm(lat, lon, zone);
      // latLonToUtm reports the hemisphere of the *point*; a scene has one
      // hemisphere for its whole tile. Near the equator those differ — a Lake
      // Victoria box (lat −0.85…−0.05) can sit in a northern-zone scene — so the
      // northing is converted explicitly instead of assumed. Getting this wrong
      // puts the window 10 000 km from the raster and every read fails with
      // "window does not intersect".
      const northing =
        utm.hemisphere === hemisphere
          ? utm.northing
          : hemisphere === "N"
            ? utm.northing - 10_000_000
            : utm.northing + 10_000_000;
      if (utm.easting < minX) minX = utm.easting;
      if (utm.easting > maxX) maxX = utm.easting;
      if (northing < minY) minY = northing;
      if (northing > maxY) maxY = northing;
    }
  }
  return {
    zone,
    hemisphere,
    epsg: scene.epsg ?? (hemisphere === "N" ? 32600 + zone : 32700 + zone),
    minX,
    minY,
    maxX,
    maxY,
  };
}

export interface WindowRead {
  stats: SentinelPixelStats;
  window: SentinelWindowInfo;
  bands: Record<string, string>;
  resolutionM: number;
}

export async function readSceneWindow(
  scene: SentinelScene,
  bbox: BBox,
  opts: SentinelWindowOptions,
): Promise<WindowRead> {
  if (scene.utmZone == null || scene.utmHemisphere == null || scene.epsg == null) {
    throw new CogError(
      "unsupported",
      `scene ${scene.id} is not in a UTM CRS (proj:epsg ${scene.epsg ?? "missing"}), which this reader does not handle`,
    );
  }
  const missing = (Object.keys(BANDS) as (keyof typeof BANDS)[]).filter((key) => key !== "scl" && !scene.assetUrls?.[key]);
  if (missing.length) {
    throw new CogError("unsupported", `scene ${scene.id} is missing required band(s): ${missing.map((k) => BANDS[k].band).join(", ")}`);
  }

  const geom = sceneGeometry(bbox, scene, scene.utmZone, scene.utmHemisphere);
  const resolution = chooseResolution(bbox, opts.maxSamples);
  const request = {
    minX: geom.minX,
    minY: geom.minY,
    maxX: geom.maxX,
    maxY: geom.maxY,
    targetRes: resolution,
    maxSamples: opts.maxSamples,
    timeoutMs: opts.timeoutMs,
  };

  const greenHref = scene.assetUrls.green;
  const nirHref = scene.assetUrls.nir;
  const redHref = scene.assetUrls.red;
  const rededgeHref = scene.assetUrls.rededge1;
  const sclHref = scene.assetUrls.scl;

  const [green, nir, red, rededge, scl] = await Promise.all([
    readCogWindow(greenHref, request),
    readCogWindow(nirHref, request),
    readCogWindow(redHref, request),
    readCogWindow(rededgeHref, request),
    sclHref ? readCogWindow(sclHref, request).catch(() => null) : Promise.resolve(null),
  ]);

  const sampleGreen = windowSampler(green);
  const sampleNir = windowSampler(nir);
  const sampleRed = windowSampler(red);
  const sampleRededge = windowSampler(rededge);
  const sampleScl = scl ? windowSampler(scl) : null;

  const nx = Math.max(1, Math.min(opts.maxSamples, Math.ceil((geom.maxX - geom.minX) / resolution)));
  const ny = Math.max(1, Math.min(opts.maxSamples, Math.ceil((geom.maxY - geom.minY) / resolution)));
  const stepX = (geom.maxX - geom.minX) / nx;
  const stepY = (geom.maxY - geom.minY) / ny;

  // Earth Search writes the L2A BOA offset into the pixels (the STAC item says
  // `earthsearch:boa_offset_applied: true`), so reflectance is DN × 0.0001 there.
  // Subtracting the offset again would push dark water reflectance far negative
  // and invert NDWI, which is exactly the bug this flag prevents.
  const toReflectance = (dn: number): number => dn * 0.0001 - (scene.boaOffsetApplied ? 0 : 0.1);

  let sampled = 0;
  let valid = 0;
  let cloudMasked = 0;
  let water = 0;
  let bloom = 0;
  let ndciUnusable = 0;
  const ndwiWater: number[] = [];
  const ndciWater: number[] = [];

  for (let j = 0; j < ny; j += 1) {
    const y = geom.minY + (j + 0.5) * stepY;
    for (let i = 0; i < nx; i += 1) {
      const x = geom.minX + (i + 0.5) * stepX;
      sampled += 1;

      if (sampleScl) {
        const sclValue = sampleScl(x, y);
        if (!Number.isFinite(sclValue)) {
          cloudMasked += 1;
          continue;
        }
        if (!VALID_SCL.has(sclValue)) {
          cloudMasked += 1;
          continue;
        }
      }

      const g = sampleGreen(x, y);
      const n = sampleNir(x, y);
      const r = sampleRed(x, y);
      const re = sampleRededge(x, y);
      if (!Number.isFinite(g) || !Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(re)) continue;

      const greenRef = toReflectance(g);
      const nirRef = toReflectance(n);
      const redRef = toReflectance(r);
      const rededgeRef = toReflectance(re);

      const ndwiDen = greenRef + nirRef;
      if (Math.abs(ndwiDen) < MIN_INDEX_DENOMINATOR) continue;
      const ndwi = (greenRef - nirRef) / ndwiDen;

      valid += 1;
      if (ndwi > opts.waterNdwi) {
        water += 1;
        ndwiWater.push(ndwi);
        const ndciDen = rededgeRef + redRef;
        if (Math.abs(ndciDen) >= MIN_INDEX_DENOMINATOR) {
          const ndci = (rededgeRef - redRef) / ndciDen;
          ndciWater.push(ndci);
          if (ndci >= opts.bloomNdci) bloom += 1;
        } else {
          ndciUnusable += 1;
        }
      }
    }
  }

  const stats: SentinelPixelStats = {
    sampled,
    valid,
    validPctOfSampled: pct(valid, sampled),
    cloudMasked,
    water,
    waterPctOfValid: pct(water, valid),
    bloom,
    bloomPctOfWater: pct(bloom, water),
    bloomPctOfValid: pct(bloom, valid),
    meanNdwiWater: mean(ndwiWater),
    meanNdciWater: mean(ndciWater),
    maxNdciWater: ndciWater.length ? Math.round(Math.max(...ndciWater) * 1000) / 1000 : null,
    ndciUnusable,
    sclAvailable: Boolean(scl),
  };

  return {
    stats,
    resolutionM: resolution,
    window: {
      resolutionM: resolution,
      width: nx,
      height: ny,
      utm: { minX: geom.minX, minY: geom.minY, maxX: geom.maxX, maxY: geom.maxY, epsg: geom.epsg },
      clippedToScene: green.clipped || nir.clipped || red.clipped || rededge.clipped,
    },
    bands: {
      green: greenHref,
      nir: nirHref,
      red: redHref,
      rededge1: rededgeHref,
      scl: sclHref ?? "",
    },
  };
}
