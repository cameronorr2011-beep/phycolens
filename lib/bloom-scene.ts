/**
 * Sentinel-2 L2A NDCI over one supplied bounding box.
 *
 * The caller decides the box: the search result or the water body the reader
 * selected. This is still one dated scene, read from real COGs through HTTP
 * range requests. It is not a global bloom layer, not a time series, and not a
 * toxin measurement. NDCI = (B05 − B04)/(B05 + B04), a chlorophyll-a proxy.
 */
import { fromUrl } from "geotiff";
import proj4 from "proj4";
import { BLOOM_BBOX, BLOOM_COLLECTION, BLOOM_SIZE } from "./bloom";

export { BLOOM_BBOX, BLOOM_PLACE, BLOOM_COLLECTION, BLOOM_SIZE } from "./bloom";

const EARTH_SEARCH = "https://earth-search.aws.element84.com/v1/search";
const PIPELINE_TIMEOUT_MS = 75_000;

export interface BloomScene {
  id: string;
  datetime: string;
  cloudCover: number;
  collection: string;
  stacItemUrl: string;
  bbox: [number, number, number, number];
  assets: {
    red: string;
    redEdge: string;
    scl: string;
    visual: string | null;
    thumbnail: string | null;
  };
}

export interface BloomStats {
  waterPixels: number;
  validPixels: number;
  positivePixels: number;
  positiveShare: number;
  median: number;
  p90: number;
  max: number;
  mean: number;
  waterAreaKm2: number;
}

export interface BloomResult {
  scene: BloomScene;
  bbox: [number, number, number, number];
  size: number;
  imageDataUrl: string;
  stats: BloomStats;
  /** Water pixels drawn in the bloom palette. 0 means the map shows the wash. */
  colouredPixels: number;
  /** True when the map shows the neutral wash instead of bloom colours. */
  washed: boolean;
  loadedAt: string;
}

export type BloomStage = "scene" | "red" | "rededge" | "cloud" | "index";

export interface BloomOptions {
  /** W,S,E,N. Defaults to the historical western Lake Erie box. */
  bbox?: [number, number, number, number];
  /** Inclusive first day, YYYY-MM-DD. */
  from?: string;
  /** Inclusive last day, YYYY-MM-DD. */
  to?: string;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function timeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error(`${label} did not finish within ${Math.round(ms / 1000)} s`)),
      ms,
    );
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

interface StacFeature {
  id: string;
  bbox?: number[];
  properties: { datetime?: string; "eo:cloud_cover"?: number };
  assets: Record<string, { href?: string }>;
  links?: { rel?: string; href?: string }[];
}

function coversBox(feature: StacFeature, box: [number, number, number, number]): boolean {
  const b = feature.bbox;
  if (!b || b.length < 4) return false;
  const eps = 1e-4;
  return b[0] <= box[0] + eps && b[1] <= box[1] + eps && b[2] >= box[2] - eps && b[3] >= box[3] - eps;
}

async function searchScene(
  box: [number, number, number, number],
  from?: string,
  to?: string,
): Promise<BloomScene> {
  const now = new Date();
  const requestedRange = Boolean(from && to);
  let windows: [string, string][];
  if (requestedRange) {
    windows = [[from as string, to as string]];
  } else {
    // No explicit date range: prefer late-summer scenes, then fall back to the
    // last 365 days. The exact date is always shown in the panel.
    const seasonYear = now.getUTCMonth() >= 7 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    windows = [
      [`${seasonYear}-08-01`, `${seasonYear}-09-30`],
      [`${seasonYear - 1}-08-01`, `${seasonYear - 1}-09-30`],
    ];
    const start = new Date(now);
    start.setUTCDate(start.getUTCDate() - 365);
    windows.push([isoDay(start), isoDay(now)]);
  }

  let lastError = "no scene matched";
  for (const [windowFrom, windowTo] of windows) {
    const response = await fetch(EARTH_SEARCH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        collections: [BLOOM_COLLECTION],
        bbox: box,
        datetime: `${windowFrom}T00:00:00Z/${windowTo}T23:59:59Z`,
        query: { "eo:cloud_cover": { lt: 25 } },
        limit: 50,
        sortby: [{ field: "properties.datetime", direction: "desc" }],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      lastError = `Earth Search answered HTTP ${response.status}`;
      continue;
    }
    const payload = (await response.json()) as { features?: StacFeature[]; detail?: string };
    const candidates = (payload.features ?? [])
      .filter((feature) => coversBox(feature, box))
      .filter((feature) => feature.assets.red?.href && feature.assets.rededge1?.href && feature.assets.scl?.href)
      .sort((a, b) => {
        const ta = Date.parse(a.properties.datetime ?? "") || 0;
        const tb = Date.parse(b.properties.datetime ?? "") || 0;
        if (tb !== ta) return tb - ta;
        return (a.properties["eo:cloud_cover"] ?? 99) - (b.properties["eo:cloud_cover"] ?? 99);
      });
    const scene = candidates[0];
    if (!scene) {
      lastError = `No Sentinel-2 scene fully covers this box between ${windowFrom} and ${windowTo}`;
      continue;
    }
    const stacLink = scene.links?.find((link) => link.rel === "self")?.href;
    return {
      id: scene.id,
      datetime: scene.properties.datetime ?? `${windowFrom}T00:00:00Z`,
      cloudCover: Number(scene.properties["eo:cloud_cover"] ?? NaN),
      collection: BLOOM_COLLECTION,
      stacItemUrl:
        stacLink ??
        `https://earth-search.aws.element84.com/v1/collections/${BLOOM_COLLECTION}/items/${encodeURIComponent(scene.id)}`,
      bbox: [box[0], box[1], box[2], box[3]],
      assets: {
        red: scene.assets.red.href as string,
        redEdge: scene.assets.rededge1.href as string,
        scl: scene.assets.scl.href as string,
        visual: scene.assets.visual?.href ?? null,
        thumbnail: scene.assets.thumbnail?.href ?? null,
      },
    };
  }
  throw new Error(lastError);
}

interface BandRead {
  values: Uint16Array;
}

async function readBand(href: string, box: [number, number, number, number]): Promise<BandRead> {
  const tiff = await fromUrl(href);
  const image = await tiff.getImage();
  const width = image.getWidth();
  const height = image.getHeight();
  const origin = image.getOrigin();
  const resolution = image.getResolution();
  if (!origin || !resolution || resolution[0] === 0 || resolution[1] === 0) {
    throw new Error("COG has no usable georeferencing");
  }

  const key = Number((image.getGeoKeys() as Record<string, unknown>).ProjectedCSTypeGeoKey ?? 0);
  if (!key) throw new Error("COG does not declare a projected CRS");
  const toProjected = proj4("EPSG:4326", `EPSG:${key}`);
  const [w, s, e, n] = box;
  const topLeft = toProjected.forward([w, n]);
  const bottomRight = toProjected.forward([e, s]);

  let x0 = Math.round((topLeft[0] - origin[0]) / resolution[0]);
  let y0 = Math.round((topLeft[1] - origin[1]) / resolution[1]);
  let x1 = Math.round((bottomRight[0] - origin[0]) / resolution[0]);
  let y1 = Math.round((bottomRight[1] - origin[1]) / resolution[1]);
  if (x0 > x1) [x0, x1] = [x1, x0];
  if (y0 > y1) [y0, y1] = [y1, y0];
  x0 = Math.max(0, Math.min(x0, width - 2));
  y0 = Math.max(0, Math.min(y0, height - 2));
  x1 = Math.max(x0 + 1, Math.min(x1, width));
  y1 = Math.max(y0 + 1, Math.min(y1, height));

  const raster = await image.readRasters({
    window: [x0, y0, x1, y1],
    width: BLOOM_SIZE,
    height: BLOOM_SIZE,
    interleave: true,
    samples: [0],
  });
  const values = (Array.isArray(raster) ? raster[0] : raster) as unknown as Uint16Array;
  if (!values || values.length < BLOOM_SIZE * BLOOM_SIZE) {
    throw new Error(`COG window returned ${values?.length ?? 0} pixels, expected ${BLOOM_SIZE * BLOOM_SIZE}`);
  }
  return { values };
}

function percentile(sorted: number[], fraction: number): number {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
}

/** The low cut-off. Display only: this value is unchanged and feeds no score. */
const NDCI_LOW_CUTOFF = 0.05;

/**
 * Faint plain grey-blue, for water that was measured but sits at or below the
 * low cut-off. It is deliberately outside the bloom palette so a clear-water
 * result cannot be read as a bloom.
 */
const NEUTRAL_WASH: [number, number, number, number] = [110, 132, 152, 56];

function palette(ndci: number): [number, number, number, number] {
  if (ndci > 0.3) return [200, 35, 50, 224];
  if (ndci > 0.2) return [240, 120, 35, 208];
  if (ndci > 0.1) return [247, 190, 60, 184];
  return [250, 230, 120, 120];
}

export async function loadBloom(
  onStage: (stage: BloomStage, detail?: string) => void,
  signal?: AbortSignal,
  options: BloomOptions = {},
): Promise<BloomResult> {
  if (signal?.aborted) throw new Error("Bloom load cancelled");
  const box = options.bbox ?? BLOOM_BBOX;
  if (options.from && options.to && options.from > options.to) {
    throw new Error("The bloom date range is backwards; choose an earlier start date.");
  }
  onStage("scene", "Searching Element84 Earth Search for a clear scene in this area…");
  const scene = await timeout(searchScene(box, options.from, options.to), PIPELINE_TIMEOUT_MS / 3, "Scene search");
  onStage("red", `Reading B04 red from ${scene.id}…`);
  const red = await timeout(readBand(scene.assets.red, box), PIPELINE_TIMEOUT_MS / 2, "Red band read");
  onStage("rededge", "Reading B05 red-edge…");
  const redEdge = await timeout(readBand(scene.assets.redEdge, box), PIPELINE_TIMEOUT_MS / 2, "Red-edge band read");
  onStage("cloud", "Reading SCL water/cloud mask…");
  const scl = await timeout(readBand(scene.assets.scl, box), PIPELINE_TIMEOUT_MS / 2, "SCL mask read");

  onStage("index", "Computing NDCI and masking land/cloud…");
  const size = BLOOM_SIZE;
  const ndci = new Float32Array(size * size);
  const water = new Uint8Array(size * size);
  /** 1 where a real NDCI was computed, so the wash never covers unread water. */
  const measured = new Uint8Array(size * size);
  const values: number[] = [];
  let waterPixels = 0;

  for (let i = 0; i < ndci.length; i += 1) {
    if (scl.values[i] !== 6) continue; // 6 = water in the Sentinel-2 L2A SCL
    waterPixels += 1;
    water[i] = 1;
    const r = red.values[i];
    const re = redEdge.values[i];
    if (!(r + re > 0)) continue;
    const value = (re - r) / (re + r);
    if (!Number.isFinite(value) || value <= -1 || value >= 1) continue;
    ndci[i] = value;
    measured[i] = 1;
    values.push(value);
  }

  if (waterPixels < size * size * 0.01) {
    throw new Error("This box is mostly land in the SCL mask; refusing to paint a bloom layer over it");
  }
  if (values.length < 500) throw new Error("No valid water pixels survived the cloud/quality mask");

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is unavailable in this browser");
  values.sort((a, b) => a - b);
  let colouredPixels = 0;
  for (let i = 0; i < ndci.length; i += 1) {
    if (measured[i] && ndci[i] > NDCI_LOW_CUTOFF) colouredPixels += 1;
  }
  // A handful of single pixels above the cut-off in otherwise clear water is
  // noise, not a bloom. The wash is used when no pixel passes, and when the
  // scene's median reading is itself at or below the low cut-off.
  const washed = colouredPixels === 0 || percentile(values, 0.5) <= NDCI_LOW_CUTOFF;

  const image = ctx.createImageData(size, size);
  for (let i = 0; i < ndci.length; i += 1) {
    if (!measured[i]) continue;
    const value = ndci[i];
    let px: [number, number, number, number] | null = null;
    if (washed) px = NEUTRAL_WASH;
    else if (value > NDCI_LOW_CUTOFF) px = palette(value);
    if (!px) continue;
    image.data[i * 4] = px[0];
    image.data[i * 4 + 1] = px[1];
    image.data[i * 4 + 2] = px[2];
    image.data[i * 4 + 3] = px[3];
  }
  ctx.putImageData(image, 0, 0);

  const [w, s, e, n] = box;
  const meanLat = (s + n) / 2;
  const widthKm = (e - w) * 111.32 * Math.cos((meanLat * Math.PI) / 180);
  const heightKm = (n - s) * 110.574;
  const boxAreaKm2 = widthKm * heightKm;
  const positivePixels = values.filter((value) => value > 0.1).length;
  const stats: BloomStats = {
    waterPixels,
    validPixels: values.length,
    positivePixels,
    positiveShare: positivePixels / Math.max(1, values.length),
    median: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    max: values[values.length - 1] ?? NaN,
    mean: values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length),
    waterAreaKm2: (boxAreaKm2 * waterPixels) / (size * size),
  };

  return {
    scene,
    bbox: box,
    size,
    imageDataUrl: canvas.toDataURL("image/png"),
    stats,
    colouredPixels,
    washed,
    loadedAt: new Date().toISOString(),
  };
}
