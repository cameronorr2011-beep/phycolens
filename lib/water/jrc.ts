/**
 * Seasonal / ephemeral water from JRC Global Surface Water (30 m, Landsat).
 *
 * How it is read without an account: Planetary Computer publishes the dataset
 * as cloud-optimised GeoTIFFs (10°×10° tiles, 40000×40000 px) in a public Azure
 * container. The container needs a SAS query string, and Planetary Computer
 * hands one out to anonymous callers from a token endpoint — no login, no key,
 * no signup. That is the whole trick:
 *
 *   GET https://planetarycomputer.microsoft.com/api/sas/v1/token/jrc-gsw   → 200 {"token": "..."}
 *   GET https://ai4edataeuwest.blob.core.windows.net/jrcglobalwater/seasonality/seasonality_30E_0Nv1_3_2020cog.tif?<token>
 *       Range: bytes=0-1023                                                → 206 (11 MB raster)
 *
 * The bands we use:
 *   seasonality  1–12 = months of water in the seasonality year, 0 = not water
 *   occurrence   0–100 = share of the 1984–2020 record that was water
 *
 * Class rule (derived here, not a JRC band — documented in docs/water.md):
 *   12 months                    → permanent
 *   1–11 months                  → seasonal
 *   0 months but occurrence > 0  → ephemeral (water in the 37-year record, but
 *                                  not in the seasonality year)
 */
import { growBBox } from "./bbox";
import { bboxToPixelWindow, readCogMeta, readCogWindow, type CogMeta } from "./cog";
import type { JrcObservation, Provenance, SeasonClass } from "./types";

export const JRC_GSW = {
  name: "JRC Global Surface Water (seasonality + occurrence)",
  collection: "jrc-gsw",
  stacUrl: "https://planetarycomputer.microsoft.com/api/stac/v1",
  tokenUrl: "https://planetarycomputer.microsoft.com/api/sas/v1/token/jrc-gsw",
  resolutionM: 30,
  licence:
    "Produced under the Copernicus Programme; free of charge without restriction of use, attribution 'Source: EC JRC/Google' required",
  citation: "Pekel et al. 2016, Nature 540, 418–422 (doi:10.1038/nature20584)",
} as const;

interface SasToken {
  token: string;
  expiresAt: number;
}
let tokenCache: SasToken | null = null;

/** Anonymous SAS token for the jrc-gsw container, cached until shortly before it expires. */
export async function getSasToken(): Promise<string> {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) return tokenCache.token;
  const res = await fetch(JRC_GSW.tokenUrl, {
    headers: { "user-agent": "PhycoLens/1.0 water JRC reader" },
  });
  if (!res.ok) throw new Error(`Planetary Computer SAS token endpoint returned HTTP ${res.status}`);
  const json: any = await res.json();
  const token = typeof json?.token === "string" ? json.token : "";
  if (!token) throw new Error("Planetary Computer SAS token endpoint returned no token");
  const se = /(?:^|&)se=([^&]+)/.exec(token);
  const expiresAt = se ? Date.parse(decodeURIComponent(se[1])) : Date.now() + 10 * 60_000;
  tokenCache = { token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 10 * 60_000 };
  return token;
}

export interface JrcItem {
  id: string;
  startDatetime: string | null;
  endDatetime: string | null;
  seasonalityUrl: string;
  occurrenceUrl: string;
  stacUrl: string;
}

const itemCache = new Map<string, { value: JrcItem; expires: number }>();

/** Finds the 10° tile item covering a point (items never change; cache for a day). */
export async function findJrcItem(lat: number, lon: number): Promise<JrcItem | null> {
  const key = `${Math.floor(lat / 10)}:${Math.floor(lon / 10)}`;
  const hit = itemCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const body = {
    collections: [JRC_GSW.collection],
    bbox: [lon - 0.001, lat - 0.001, lon + 0.001, lat + 0.001],
    limit: 1,
  };
  const res = await fetch(`${JRC_GSW.stacUrl}/search`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "PhycoLens/1.0 water JRC reader" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`JRC STAC search returned HTTP ${res.status}`);
  const json: any = await res.json();
  const feature = json?.features?.[0];
  if (!feature) return null;
  const seasonality: string | undefined = feature.assets?.seasonality?.href;
  const occurrence: string | undefined = feature.assets?.occurrence?.href;
  if (!seasonality || !occurrence) throw new Error("JRC item is missing seasonality/occurrence assets");
  const value: JrcItem = {
    id: String(feature.id),
    startDatetime: feature.properties?.start_datetime ?? null,
    endDatetime: feature.properties?.end_datetime ?? null,
    seasonalityUrl: seasonality,
    occurrenceUrl: occurrence,
    stacUrl: `${JRC_GSW.stacUrl}/collections/${JRC_GSW.collection}/items/${feature.id}`,
  };
  itemCache.set(key, { value, expires: Date.now() + 24 * 60 * 60 * 1000 });
  return value;
}

const metaCache = new Map<string, CogMeta>();

/** Cached by the unsigned URL: the SAS token rotates, the raster does not. */
async function metaFor(signedUrl: string): Promise<CogMeta> {
  const base = signedUrl.split("?")[0];
  const hit = metaCache.get(base);
  if (hit) return hit.url === signedUrl ? hit : { ...hit, url: signedUrl };
  const meta = await readCogMeta(signedUrl);
  metaCache.set(base, meta);
  return meta;
}

export interface JrcSampleOptions {
  /** Half-width of the sampled box in metres (default 150 m → 9×9 px at 30 m). */
  radiusM?: number;
  maxPixels?: number;
}

/**
 * Samples seasonality + occurrence around a point. Uses the maximum over the
 * window, so a lake whose centroid falls on a small island still reports the
 * water around it. Zero-area windows (all nodata) return null.
 */
export async function sampleJrc(lat: number, lon: number, opts: JrcSampleOptions = {}): Promise<JrcObservation | null> {
  const maxPixels = opts.maxPixels ?? 32;
  const item = await findJrcItem(lat, lon);
  if (!item) return null;
  const token = await getSasToken();
  const [seasonMeta, occMeta] = await Promise.all([
    metaFor(`${item.seasonalityUrl}?${token}`),
    metaFor(`${item.occurrenceUrl}?${token}`),
  ]);

  // Shrink the sampled box until it fits the pixel cap. A degree of longitude is
  // shorter than a degree of latitude away from the equator, so a 600 m radius
  // can need a wider-than-tall window; measure it instead of guessing.
  const point = { west: lon, south: lat, east: lon, north: lat };
  let radiusM = opts.radiusM ?? 150;
  let box = growBBox(point, radiusM);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const win = bboxToPixelWindow(seasonMeta, box);
    if (!win || (win.width <= maxPixels && win.height <= maxPixels)) break;
    radiusM *= 0.8;
    box = growBBox(point, radiusM);
  }

  const [seasonality, occurrence] = await Promise.all([
    readCogWindow(seasonMeta, box, maxPixels),
    readCogWindow(occMeta, box, maxPixels),
  ]);

  const seasonValues: number[] = [];
  if (seasonality) {
    for (let i = 0; i < seasonality.data.length; i += 1) {
      const v = seasonality.data[i];
      if (v === 255) continue; // documented "no data"
      if (v <= 12) seasonValues.push(v);
    }
  }
  const occurrenceValues: number[] = [];
  if (occurrence) {
    for (let i = 0; i < occurrence.data.length; i += 1) {
      const v = occurrence.data[i];
      if (v === 255) continue;
      if (v <= 100) occurrenceValues.push(v);
    }
  }
  if (!seasonValues.length && !occurrenceValues.length) return null;

  const monthsOfWater = seasonValues.length ? Math.max(...seasonValues) : 0;
  const occurrencePct = occurrenceValues.length ? Math.max(...occurrenceValues) : 0;
  const seasonClass: SeasonClass =
    monthsOfWater >= 12 ? "permanent" : monthsOfWater >= 1 ? "seasonal" : occurrencePct > 0 ? "ephemeral" : "none";

  const yearRange =
    item.startDatetime && item.endDatetime
      ? `${item.startDatetime.slice(0, 10)}/${item.endDatetime.slice(0, 10)}`
      : "1984/2020";

  const provenance: Provenance = {
    source: JRC_GSW.name,
    sourceUrl: item.stacUrl,
    licence: JRC_GSW.licence,
    dateRange: yearRange,
    datasetDate: item.endDatetime,
    retrievedAt: new Date().toISOString(),
  };

  return {
    monthsOfWater,
    occurrencePct,
    seasonClass,
    sample: {
      pixels: seasonality ? seasonality.width * seasonality.height : 0,
      metres: Math.round(Math.min(seasonality?.width ?? 0, seasonality?.height ?? 0) * JRC_GSW.resolutionM),
    },
    yearRange,
    provenance,
  };
}
