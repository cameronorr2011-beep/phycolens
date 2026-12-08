/**
 * Shared plumbing for PhycoLens's live, keyless source modules.
 *
 * These rules are enforced here once and mirrored by every module that uses
 * this file (lib/gbif-live.ts, lib/usgs-water.ts, lib/sentinel2.ts,
 * lib/habitat-evidence.ts):
 *
 *  - A source that fails returns a typed error. It never returns an empty
 *    success, because "nothing here" and "we could not ask" are different
 *    facts and the UI must be able to tell them apart.
 *  - Every result carries provenance: the URL actually requested, when it was
 *    fetched, and whether it came from the in-memory cache.
 *  - Every cap (records, radius, samples, cloud cover, date window) is part of
 *    the returned payload so the UI can print it next to the number.
 *  - Nothing is interpolated, averaged into existence or carried over from a
 *    neighbouring point: a missing value stays missing.
 */

export type SourceKey = "gbif" | "usgs" | "sentinel2";

export const SOURCE_LABELS: Record<SourceKey, string> = {
  gbif: "GBIF occurrence API",
  usgs: "USGS Water Services (NWIS)",
  sentinel2: "Sentinel-2 L2A via Element 84 Earth Search",
};

export type SourceErrorKind = "invalid_input" | "timeout" | "rate_limited" | "upstream" | "network" | "unsupported";

const ERROR_STATUS: Record<SourceErrorKind, number> = {
  invalid_input: 400,
  timeout: 504,
  rate_limited: 429,
  upstream: 502,
  network: 502,
  unsupported: 422,
};

export interface SourceError {
  kind: SourceErrorKind;
  message: string;
  source: SourceKey;
  /** HTTP status this error should become when it reaches an API route. */
  status: number;
  upstreamStatus?: number;
  retryAfterSeconds?: number;
}

export function sourceError(
  source: SourceKey,
  kind: SourceErrorKind,
  message: string,
  extra?: { upstreamStatus?: number; retryAfterSeconds?: number },
): SourceError {
  return { kind, message, source, status: ERROR_STATUS[kind], ...extra };
}

export interface SourceMeta {
  source: SourceKey;
  label: string;
  /** The primary URL requested, for attribution and debugging. */
  url: string;
  /** Further URLs requested in the same call (paginated or per-gauge). */
  extraUrls?: string[];
  fetchedAt: string;
  cached: boolean;
  ttlSeconds: number;
  durationMs: number;
}

export type SourceResult<T> =
  | { ok: true; data: T; meta: SourceMeta; warnings: string[] }
  | { ok: false; error: SourceError; meta: SourceMeta; warnings: string[] };

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export type FetchOutcome =
  | { ok: true; status: number; json: any }
  | {
      ok: false;
      kind: "timeout" | "network" | "http";
      status: number | null;
      message: string;
      retryAfterSeconds: number | null;
    };

export interface FetchOptions {
  timeoutMs?: number;
  method?: "GET" | "POST";
  body?: unknown;
  headers?: Record<string, string>;
  /** Total attempts. 2 means one retry on 429/502/503/timeout. */
  attempts?: number;
}

/**
 * JSON fetch with a hard timeout and bounded retries. Rate limits (429) and
 * transient 5xx are retried once, honouring a small Retry-After; everything
 * else is returned immediately as a typed outcome.
 */
export async function fetchJson(url: string, opts: FetchOptions = {}): Promise<FetchOutcome> {
  const attempts = Math.max(1, opts.attempts ?? 2);
  let last: Extract<FetchOutcome, { ok: false }> | null = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const headers: Record<string, string> = { accept: "application/json", ...(opts.headers ?? {}) };
      if (opts.body !== undefined) headers["content-type"] = "application/json";
      const res = await fetch(url, {
        method: opts.method ?? "GET",
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });

      if (res.ok) {
        const json = await res.json().catch(() => null);
        if (json == null) {
          return { ok: false, kind: "http", status: res.status, message: "Response was not valid JSON", retryAfterSeconds: null };
        }
        return { ok: true, status: res.status, json };
      }

      const retryAfterHeader = Number(res.headers.get("retry-after"));
      last = {
        ok: false,
        kind: "http",
        status: res.status,
        message: `HTTP ${res.status}`,
        retryAfterSeconds: Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader : null,
      };
      const retryable = res.status === 429 || res.status === 502 || res.status === 503;
      if (!retryable || attempt === attempts) return last;
      await sleep(Math.min(4000, (last.retryAfterSeconds ?? 0.8 * attempt) * 1000));
    } catch (err) {
      const aborted = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      last = {
        ok: false,
        kind: aborted ? "timeout" : "network",
        status: null,
        message: aborted ? "no answer before the timeout" : err instanceof Error ? err.message : "request failed",
        retryAfterSeconds: null,
      };
      if (attempt === attempts) return last;
      await sleep(300 * attempt);
    }
  }

  return last ?? { ok: false, kind: "network", status: null, message: "request failed", retryAfterSeconds: null };
}

/** Map a failed fetch onto the module's typed error, with a readable cause. */
export function errorFromFetch(source: SourceKey, outcome: Extract<FetchOutcome, { ok: false }>, what: string): SourceError {
  if (outcome.kind === "timeout") {
    return sourceError(source, "timeout", `${what}: the source did not answer before the timeout.`);
  }
  if (outcome.kind === "network") {
    return sourceError(source, "network", `${what}: network error (${outcome.message}).`);
  }
  if (outcome.status === 429) {
    return sourceError(source, "rate_limited", `${what}: rate limited by the upstream service. Try again shortly.`, {
      upstreamStatus: 429,
      retryAfterSeconds: outcome.retryAfterSeconds ?? undefined,
    });
  }
  if (outcome.status === 400 || outcome.status === 404) {
    return sourceError(source, "invalid_input", `${what}: the upstream service rejected the request (${outcome.message}).`, {
      upstreamStatus: outcome.status ?? undefined,
    });
  }
  return sourceError(source, "upstream", `${what}: upstream returned ${outcome.message}.`, {
    upstreamStatus: outcome.status ?? undefined,
  });
}

// ---------------------------------------------------------------------------
// Cache (per isolate, best effort — documented in the module headers)
// ---------------------------------------------------------------------------

type CacheEntry = { expires: number; value: unknown };
const globalCache = globalThis as unknown as { __phycolensSourceCache?: Map<string, CacheEntry> };
const cache: Map<string, CacheEntry> = globalCache.__phycolensSourceCache ?? new Map();
globalCache.__phycolensSourceCache = cache;

/**
 * Serve a value from the in-memory cache when fresh, otherwise run `load` and
 * cache the successful result. Failures are never cached, so one bad minute
 * upstream does not stick.
 */
export async function withCache<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<{ value: T; cached: boolean }> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return { value: hit.value as T, cached: true };
  const value = await load();
  cache.set(key, { expires: Date.now() + ttlSeconds * 1000, value });
  return { value, cached: false };
}

export function clearSourceCache(prefix?: string): number {
  let removed = 0;
  for (const key of [...cache.keys()]) {
    if (prefix && !key.startsWith(prefix)) continue;
    cache.delete(key);
    removed += 1;
  }
  return removed;
}

// ---------------------------------------------------------------------------
// Bounding boxes
// ---------------------------------------------------------------------------

export interface BBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Accepts "w,s,e,n", a four-number array, or a BBox-shaped object. */
export function parseBBox(raw: unknown): { ok: true; bbox: BBox } | { ok: false; message: string } {
  let values: unknown[] | null = null;
  if (typeof raw === "string") {
    values = raw.split(",").map((part) => part.trim());
  } else if (Array.isArray(raw)) {
    values = raw;
  } else if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    values = [o.west, o.south, o.east, o.north];
  }
  if (!values || values.length !== 4) {
    return { ok: false, message: 'Expected a bounding box as "west,south,east,north" (four numbers).' };
  }
  const nums = values.map((v) => (typeof v === "string" ? Number(v) : v));
  if (!nums.every(isNum)) return { ok: false, message: "Bounding-box coordinates must all be numbers." };
  const [west, south, east, north] = nums as number[];
  if (Math.abs(south) > 85 || Math.abs(north) > 85) return { ok: false, message: "Latitudes in the bounding box must be within ±85°." };
  if (Math.abs(west) > 180 || Math.abs(east) > 180) return { ok: false, message: "Longitudes in the bounding box must be within ±180°." };
  if (south >= north) return { ok: false, message: "Bounding-box south must be less than north." };
  if (west >= east) {
    return { ok: false, message: "Bounding-box west must be less than east; boxes that cross the antimeridian must be split into two queries." };
  }
  return { ok: true, bbox: { west, south, east, north } };
}

export function bboxAround(lat: number, lon: number, halfSpanDeg: number): BBox {
  const west = Math.max(-180, lon - halfSpanDeg);
  const east = Math.min(180, lon + halfSpanDeg);
  return {
    west,
    south: Math.max(-85, lat - halfSpanDeg),
    east,
    north: Math.min(85, lat + halfSpanDeg),
  };
}

export function bboxSpanDeg(bbox: BBox): { lon: number; lat: number } {
  return { lon: bbox.east - bbox.west, lat: bbox.north - bbox.south };
}

export function bboxSizeKm(bbox: BBox): { widthKm: number; heightKm: number } {
  const midLat = (bbox.south + bbox.north) / 2;
  const widthKm = (bbox.east - bbox.west) * 111.32 * Math.max(0.02, Math.cos((midLat * Math.PI) / 180));
  const heightKm = (bbox.north - bbox.south) * 110.57;
  return { widthKm, heightKm };
}

export function bboxAreaKm2(bbox: BBox): number {
  const { widthKm, heightKm } = bboxSizeKm(bbox);
  return widthKm * heightKm;
}

export function bboxCenter(bbox: BBox): { lat: number; lon: number } {
  return { lat: (bbox.south + bbox.north) / 2, lon: (bbox.west + bbox.east) / 2 };
}

/** WKT polygon for GBIF's `geometry` parameter (counter-clockwise is not required). */
export function bboxPolygonWkt(bbox: BBox): string {
  const { west, south, east, north } = bbox;
  return `POLYGON((${west} ${south},${east} ${south},${east} ${north},${west} ${north},${west} ${south}))`;
}

/** Share of `inner` that lies inside `outer`, by area, in lon/lat space. */
export function bboxOverlapFraction(inner: BBox, outer: BBox): number {
  const west = Math.max(inner.west, outer.west);
  const east = Math.min(inner.east, outer.east);
  const south = Math.max(inner.south, outer.south);
  const north = Math.min(inner.north, outer.north);
  if (east <= west || north <= south) return 0;
  const innerArea = (inner.east - inner.west) * (inner.north - inner.south);
  if (innerArea <= 0) return 0;
  return ((east - west) * (north - south)) / innerArea;
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

/** Small concurrency pool, used to keep paginated upstream calls quick without flooding them. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        results[index] = await fn(items[index]);
      }
    }),
  );
  return results;
}

/** ISO day (YYYY-MM-DD) from a Date. */
export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Whole days between two YYYY-MM-DD dates; null when either is unparseable. */
export function daysBetween(fromDay: string, toDay: string): number | null {
  const from = Date.parse(`${fromDay}T00:00:00Z`);
  const to = Date.parse(`${toDay}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / 86_400_000);
}

export const isIsoDay = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
