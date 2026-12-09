/**
 * PRECOMPUTED ANSWERS, READ BEFORE ANY LIVE WORK.
 *
 * `public/precomputed/` holds one JSON file per box, produced ahead of time by
 * `scripts/precompute-regions.mjs`. Next serves those files as static assets, so
 * a request that a box already answers costs one file read: no GBIF pagination,
 * no USGS query, no Sentinel-2 COG range reads. That is what makes the deployed
 * site affordable under a daily request/CPU cap.
 *
 * Rules this module enforces:
 *  - A box only answers a request whose area it actually covers. A point must
 *    fall inside the box; a searched box must be almost entirely inside it.
 *    Nothing is extrapolated from a neighbouring box.
 *  - A precomputed answer states its own age. `freshness` carries the build
 *    time, each source's fetch time, the Sentinel-2 acquisition date, and
 *    whether the documented cadence (daily, stale after 10 days for optics)
 *    makes it stale. A stale answer is still served — but labelled, never
 *    presented as current.
 *  - A box whose last refresh failed keeps its old file and is marked stale
 *    here; a failure is never written over good data.
 *  - If the directory or manifest is missing (a fresh checkout, a test), every
 *    lookup returns null and the routes fall back to the live path unchanged.
 *  - Reading works on both targets: `node:fs` under `next dev`/`next start`, and
 *    the Cloudflare ASSETS binding under OpenNext, where `public/` is not on a
 *    filesystem the worker can read. The first that succeeds wins.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { bboxOverlapFraction, bboxSizeKm } from "./sources";
import type { BBox, SourceKey, SourceMeta, SourceResult } from "./sources";

/** Documented cadence and the age at which optics stop being presentable. */
export const FRESHNESS_RULES = {
  /** How often the boxes should be refreshed. */
  cadenceDays: 1,
  /** Minimum acceptable cadence; older than this is definitely stale. */
  minimumCadenceDays: 7,
  /** Sentinel-2 scene age at which the optical answer is stale. */
  staleAfterDays: 10,
  /** A box file older than this is stale even if its sources are younger. */
  boxStaleAfterHours: 24 * 7,
} as const;

/**
 * Cache-Control for precomputed responses. A fresh box is stable for minutes and
 * can sit in a CDN for an hour; a stale box is short-lived so the label cannot
 * outlive the refresh.
 */
export const CACHE_CONTROL = {
  fresh: "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
  stale: "public, max-age=30, s-maxage=60, stale-while-revalidate=300",
} as const;

export function cacheControlFor(freshness: Freshness): string {
  return freshness.stale ? CACHE_CONTROL.stale : CACHE_CONTROL.fresh;
}

// ---------------------------------------------------------------------------
// File shapes (produced by scripts/precompute-regions.mjs)
// ---------------------------------------------------------------------------

export interface PrecomputedSourceValues {
  key: string;
  label: string;
  value: number;
  unit: string;
  source: SourceKey;
  sourceLabel: string;
  observedAt: string | null;
}

export interface PrecomputedOccurrences {
  status: "records" | "no_records";
  count: number;
  matchedTotal: number;
  capped: boolean;
  capHit: string | null;
  datasetCount: number;
  earliestYear: number | null;
  latestYear: number | null;
  perTaxon: { name: string; matched: number }[];
  fetchedAt: string;
}

export interface PrecomputedWater {
  status: "measurements" | "gauge_no_parameters" | "no_gauge";
  message: string;
  gauges: { siteNo: string; name: string; distanceKm: number }[];
  measurements: {
    parameterCode: string;
    parameterName: string;
    value: number;
    unit: string;
    observedAt: string;
    stale: boolean;
    provisional: boolean;
    siteNo: string;
  }[];
  fetchedAt: string;
}

export interface PrecomputedSentinel {
  status?: "scene" | "no_scene";
  scene?: {
    id: string;
    datetime: string;
    date: string;
    cloudPct: number | null;
    epsg: number | null;
    coveragePctOfSearchBox: number | null;
  };
  pixels?: Record<string, number | boolean | null>;
  thresholds?: { waterNdwi: number; bloomNdci: number; sclClassesKept: number[] };
  window?: { resolutionM: number; width: number; height: number };
  message?: string;
  fetchedAt: string;
}

export interface PrecomputedBox {
  version: number;
  key: string;
  name: string;
  water: string;
  centroid: { lat: number; lon: number };
  bbox: BBox;
  bboxParam: string;
  generatedAt: string;
  command: string;
  refresh: { cadence: string; why: string; minimum: string; budget: string };
  summary: {
    answered: SourceKey[];
    missing: { source: SourceKey; reason: string }[];
    confidence: {
      score: number;
      maxScore: number;
      basis: string;
      parts: { source: SourceKey; weight: number; credit: number; reason: string }[];
    };
    values: PrecomputedSourceValues[];
    caps: { source: SourceKey; note: string }[];
    location: {
      lat: number;
      lon: number;
      bbox: BBox;
      bboxKm: { widthKm: number; heightKm: number };
      bboxSource: string;
      searchedAt: string;
    };
    occurrences: PrecomputedOccurrences;
    water: PrecomputedWater;
    sentinel2: PrecomputedSentinel;
  };
}

export interface PrecomputedManifestEntry {
  key: string;
  name: string;
  url?: string;
  generatedAt: string;
  bboxParam?: string;
  confidence?: number;
  answered?: SourceKey[];
  missing?: SourceKey[];
  occurrenceRecords?: number | null;
  waterMeasurements?: number | null;
  sentinelScene?: PrecomputedSentinel["scene"] | null;
  /** Set when the last refresh attempt failed and the old file was kept. */
  stale?: boolean;
  staleReason?: string;
  lastAttempt?: { at: string; ok: boolean; error?: string };
  failed?: boolean;
  error?: string;
}

export interface PrecomputedManifest {
  version: number;
  generatedAt: string;
  command: string;
  regionsSource: string;
  refresh: { cadence: string; why: string; minimum: string; budget: string };
  servedAt: string;
  boxCount: number;
  boxes: PrecomputedManifestEntry[];
  notes: string[];
}

// ---------------------------------------------------------------------------
// Freshness
// ---------------------------------------------------------------------------

export interface SourceFreshness {
  source: SourceKey;
  fetchedAt: string | null;
  /** Age of the oldest thing this source contributed, in days. */
  ageDays: number | null;
  stale: boolean;
  reason: string | null;
}

export interface Freshness {
  servedFrom: "precomputed" | "live";
  /** When the served data was produced (precomputed build, or live fetch). */
  builtAt: string | null;
  boxAgeHours: number | null;
  stale: boolean;
  staleReasons: string[];
  sources: SourceFreshness[];
  cadence: { recommended: string; minimum: string; staleAfterDays: number };
  note: string;
}

const DAY_MS = 86_400_000;

function ageDays(iso: string | null | undefined, now: number): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round(((now - ms) / DAY_MS) * 10) / 10);
}

/** Age of a whole box, including the failure marking from the last refresh. */
export function freshnessOf(box: PrecomputedBox, entry: PrecomputedManifestEntry | null, now = Date.now()): Freshness {
  const boxAgeHours = (() => {
    const ms = Date.parse(box.generatedAt);
    return Number.isFinite(ms) ? Math.round(((now - ms) / 3_600_000) * 10) / 10 : null;
  })();

  const sources: SourceFreshness[] = [];

  const occ = box.summary.occurrences;
  const occAge = ageDays(occ?.fetchedAt, now);
  sources.push({
    source: "gbif",
    fetchedAt: occ?.fetchedAt ?? null,
    ageDays: occAge,
    stale: false, // GBIF's record set changes slowly; the box age covers freshness
    reason: null,
  });

  const water = box.summary.water;
  const waterNewest = water?.measurements?.length
    ? water.measurements.map((m) => m.observedAt).sort().at(-1) ?? water.fetchedAt
    : water?.fetchedAt;
  const waterAge = ageDays(waterNewest, now);
  const waterStale = water?.status === "measurements" ? (waterAge ?? 0) > FRESHNESS_RULES.cadenceDays + 1 : false;
  sources.push({
    source: "usgs",
    fetchedAt: water?.fetchedAt ?? null,
    ageDays: waterAge,
    stale: waterStale,
    reason: waterStale
      ? `Newest USGS value is ${waterAge} day(s) old; in-situ values are meant to be re-read daily.`
      : water?.status === "no_gauge"
        ? "No USGS gauge covers this box, so no water value exists to age."
        : null,
  });

  const sentinel = box.summary.sentinel2;
  const sceneDate = sentinel?.scene?.date ?? null;
  const sentinelAge = ageDays(sceneDate, now);
  const sentinelStale = sentinel?.status === "scene" && (sentinelAge ?? 0) > FRESHNESS_RULES.staleAfterDays;
  sources.push({
    source: "sentinel2",
    fetchedAt: sentinel?.fetchedAt ?? null,
    ageDays: sentinelAge,
    stale: sentinelStale,
    reason: sentinelStale
      ? `Scene ${sentinel?.scene?.id ?? "?"} was acquired ${sentinelAge} day(s) ago; optical answers older than ${FRESHNESS_RULES.staleAfterDays} days are stale.`
      : sentinel?.status === "no_scene"
        ? (sentinel.message ?? "No qualifying scene in the searched range.")
        : null,
  });

  const staleReasons: string[] = [];
  if (boxAgeHours != null && boxAgeHours > FRESHNESS_RULES.boxStaleAfterHours) {
    staleReasons.push(`This box was built ${Math.round(boxAgeHours / 24)} day(s) ago; the documented cadence is daily and the hard limit is ${FRESHNESS_RULES.minimumCadenceDays} days.`);
  }
  for (const source of sources) if (source.stale && source.reason) staleReasons.push(source.reason);
  if (entry?.stale) {
    staleReasons.push(entry.staleReason ?? `The last refresh of this box failed${entry.lastAttempt?.at ? ` at ${entry.lastAttempt.at}` : ""}; the previous good file is being served.`);
  }

  const stale = staleReasons.length > 0;
  return {
    servedFrom: "precomputed",
    builtAt: box.generatedAt,
    boxAgeHours,
    stale,
    staleReasons,
    sources,
    cadence: {
      recommended: `refresh every ${FRESHNESS_RULES.cadenceDays} day(s)`,
      minimum: `refresh at least every ${FRESHNESS_RULES.minimumCadenceDays} day(s)`,
      staleAfterDays: FRESHNESS_RULES.staleAfterDays,
    },
    note: stale
      ? "STALE: this answer was precomputed and is older than the documented cadence. Do not present it as current water conditions."
      : "Precomputed and within the documented cadence. Each value still carries its own source fetch time.",
  };
}

/** Provenance block for a live call, so both paths answer "how fresh is this?". */
export function liveFreshness(
  parts: { source: SourceKey; fetchedAt: string | null; cached: boolean }[],
  builtAt: string,
): Freshness {
  return {
    servedFrom: "live",
    builtAt,
    boxAgeHours: 0,
    stale: false,
    staleReasons: [],
    sources: parts.map((p) => ({
      source: p.source,
      fetchedAt: p.fetchedAt,
      ageDays: ageDays(p.fetchedAt, Date.now()),
      stale: false,
      reason: p.cached ? "Served from this instance's in-memory cache of an earlier live call." : null,
    })),
    cadence: {
      recommended: `refresh every ${FRESHNESS_RULES.cadenceDays} day(s)`,
      minimum: `refresh at least every ${FRESHNESS_RULES.minimumCadenceDays} day(s)`,
      staleAfterDays: FRESHNESS_RULES.staleAfterDays,
    },
    note: "Fetched live for this request. Nothing here is precomputed.",
  };
}

// ---------------------------------------------------------------------------
// Loading and matching
// ---------------------------------------------------------------------------

const MANIFEST_TTL_MS = 60_000;
const BOX_TTL_MS = 300_000;

function directory(): string {
  return process.env.PHYCOLENS_PRECOMPUTED_DIR ?? join(process.cwd(), "public", "precomputed");
}

interface AssetsBinding {
  fetch: (request: Request) => Promise<Response>;
}

/**
 * Read a public asset through the Cloudflare ASSETS binding. This is the path
 * that works on the deployed Workers build: OpenNext serves `public/` as static
 * assets, and a worker has no `public/` directory to open. Returns null off
 * Cloudflare, where the caller's `fs` read has already succeeded or will fail
 * harmlessly.
 */
async function readFromAssets(assetPath: string): Promise<string | null> {
  try {
    const mod = (await import("@opennextjs/cloudflare")) as unknown as {
      getCloudflareContext?: (opts?: { async?: boolean }) => unknown;
    };
    if (typeof mod?.getCloudflareContext !== "function") return null;
    const context = (await mod.getCloudflareContext({ async: true })) as { env?: { ASSETS?: AssetsBinding } } | undefined;
    const assets = context?.env?.ASSETS;
    if (!assets || typeof assets.fetch !== "function") return null;
    const response = await assets.fetch(new Request(`https://phycolens.internal${assetPath}`));
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

type Entry = { expires: number; value: unknown };
const store = globalThis as unknown as { __phycolensPrecomputed?: Map<string, Entry> };
const cache: Map<string, Entry> = store.__phycolensPrecomputed ?? new Map();
store.__phycolensPrecomputed = cache;

async function readCached<T>(fileName: string, assetPath: string, ttlMs: number): Promise<T | null> {
  const key = `${fileName}|${assetPath}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  const fromDisk = await readFile(join(directory(), fileName), "utf8").catch(() => null);
  const text = fromDisk ?? (await readFromAssets(assetPath));
  if (text == null) {
    // Missing directory, missing file or a non-filesystem runtime: fall back.
    cache.set(key, { expires: Date.now() + 30_000, value: null });
    return null;
  }
  try {
    const value = JSON.parse(text) as T;
    cache.set(key, { expires: Date.now() + ttlMs, value });
    return value;
  } catch {
    cache.set(key, { expires: Date.now() + 30_000, value: null });
    return null;
  }
}

export async function loadManifest(): Promise<PrecomputedManifest | null> {
  return readCached<PrecomputedManifest>("index.json", "precomputed/index.json", MANIFEST_TTL_MS);
}

export async function loadBox(key: string): Promise<PrecomputedBox | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/i.test(key)) return null;
  return readCached<PrecomputedBox>(`${key}.json`, `precomputed/${key}.json`, BOX_TTL_MS);
}

export interface Coverage {
  kind: "point" | "bbox";
  /** True when the request's point lies inside the box. */
  pointInside: boolean;
  /** Share of the requested bbox that lies inside the box (null for points). */
  insideFraction: number | null;
}

export interface PrecomputedHit {
  box: PrecomputedBox;
  entry: PrecomputedManifestEntry;
  coverage: Coverage;
  freshness: Freshness;
}

/** Boxes a request may be answered from, smallest first, so the tightest box wins. */
function bySize(a: PrecomputedManifestEntry, b: PrecomputedManifestEntry): number {
  const size = (e: PrecomputedManifestEntry) => {
    const parts = (e.bboxParam ?? "").split(",").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return Number.MAX_SAFE_INTEGER;
    const [west, south, east, north] = parts;
    const km = bboxSizeKm({ west, south, east, north });
    return km.widthKm * km.heightKm;
  };
  return size(a) - size(b);
}

export interface PrecomputedQuery {
  /** Point to answer, when the route takes one. */
  lat?: number;
  lon?: number;
  /** Searched box to answer, when the route takes a bbox. */
  bbox?: BBox | null;
  /** Minimum share of the requested bbox that must sit inside the box. */
  minInsideFraction?: number;
}

/**
 * Find the precomputed box that covers this request, or null. A point request
 * needs containment; a bbox request needs at least `minInsideFraction` (default
 * 0.85) of the searched area inside the box, so a precomputed answer is never
 * stretched over water it did not measure.
 */
export async function lookupPrecomputed(query: PrecomputedQuery): Promise<PrecomputedHit | null> {
  const manifest = await loadManifest();
  if (!manifest?.boxes?.length) return null;
  const hits = manifest.boxes.filter((entry) => entry.url && !entry.failed).sort(bySize);

  if (query.bbox) {
    const min = query.minInsideFraction ?? 0.85;
    for (const entry of hits) {
      const box = await loadBox(entry.key);
      if (!box?.bbox) continue;
      const inside = bboxOverlapFraction(query.bbox, box.bbox);
      if (inside >= min) {
        return { box, entry, coverage: { kind: "bbox", pointInside: false, insideFraction: Math.round(inside * 1000) / 1000 }, freshness: freshnessOf(box, entry) };
      }
    }
    return null;
  }

  if (query.lat == null || query.lon == null) return null;
  for (const entry of hits) {
    const box = await loadBox(entry.key);
    if (!box?.bbox) continue;
    const { west, south, east, north } = box.bbox;
    if (query.lat >= south && query.lat <= north && query.lon >= west && query.lon <= east) {
      return { box, entry, coverage: { kind: "point", pointInside: true, insideFraction: null }, freshness: freshnessOf(box, entry) };
    }
  }
  return null;
}

/** Test/ops helper: which boxes exist right now. */
export async function availableBoxes(): Promise<string[]> {
  const manifest = await loadManifest();
  return (manifest?.boxes ?? []).filter((b) => b.url && !b.failed).map((b) => b.key);
}

/**
 * Wrap precomputed data in the same `SourceResult` envelope the live modules
 * return, so a route can swap one for the other without changing its shape.
 */
export function precomputedSourceResult<T>(source: SourceKey, label: string, data: T, fetchedAt: string, url: string): SourceResult<T> {
  const meta: SourceMeta = {
    source,
    label,
    url,
    fetchedAt,
    cached: true,
    ttlSeconds: 0,
    durationMs: 0,
  };
  return { ok: true, data, meta, warnings: ["Served from the precomputed box file; no live request was made."] };
}

/** `?fresh=1` (also `true`/`yes`) asks for a live call even when a box covers it. */
export function isFreshRequest(params: URLSearchParams): boolean {
  const value = (params.get("fresh") ?? "").toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

/** One line a client can print next to a precomputed number. */
export function describePrecomputed(hit: PrecomputedHit): string {
  const age = hit.freshness.boxAgeHours;
  const when = age == null ? hit.box.generatedAt : `${age} h ago`;
  const verdict = hit.freshness.stale ? ` — STALE: ${hit.freshness.staleReasons[0] ?? "outside the documented cadence"}` : "";
  return `Precomputed for ${hit.box.name} (built ${when})${verdict}.`;
}
