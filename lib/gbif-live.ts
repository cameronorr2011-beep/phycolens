/**
 * LIVE GBIF OCCURRENCES FOR A SEARCHED AREA.
 *
 * The committed snapshot in data/gbif-raw-occurrences.json is what the map
 * ships; this module asks api.gbif.org the same question for an arbitrary box
 * at request time. No key, no signup: GBIF's public occurrence API.
 *
 * What it does, exactly:
 *  - Reads the ten target genera from data/target-taxa.json and uses the GBIF
 *    taxon keys that harvest already resolved (data/target-taxa.json is itself
 *    produced by scripts/fetch-occurrences.mjs).
 *  - Asks GBIF for every occurrence with coordinates, no geospatial issue and
 *    occurrenceStatus=PRESENT inside the box, restricted to those keys. It does
 *    not rank, sample, cluster or filter the records further: the records come
 *    back in GBIF's own order, one pass per taxon.
 *  - Paginates at GBIF's maximum page size (300) until GBIF says it is done, the
 *    record cap (1000) is reached, or the request budget (16) is spent. Whichever
 *    of those stopped it is named in `capHit` and repeated in `cap.note`, so the
 *    UI can say "showing 1000 of 4,812 matches" instead of pretending to be full.
 *  - Caches successes for 10 minutes; a failure is never cached and never
 *    returned as an empty success.
 *
 * GBIF rate-limits anonymous callers; 429 and transient 5xx are retried once by
 * lib/sources.ts, then surfaced as a typed `rate_limited` / `upstream` error.
 */

import targetTaxaFile from "../data/target-taxa.json";
import {
  bboxAreaKm2,
  bboxCenter,
  bboxPolygonWkt,
  bboxSizeKm,
  bboxSpanDeg,
  clearSourceCache,
  errorFromFetch,
  fetchJson,
  mapLimit,
  sourceError,
  withCache,
} from "./sources";
import type { BBox, SourceError, SourceMeta, SourceResult } from "./sources";

const GBIF_SEARCH = "https://api.gbif.org/v1/occurrence/search";

export const GBIF_CAPS = {
  /** Hard cap on occurrences returned by one call. */
  maxRecords: 1000,
  /** GBIF's maximum page size for occurrence/search. */
  pageSize: 300,
  /** Hard cap on upstream requests, so one large box cannot turn into a proxy. */
  maxRequests: 16,
  /** Boxes larger than this are rejected rather than silently truncated. */
  maxBboxSpanDeg: 15,
  timeoutMs: 15_000,
  ttlSeconds: 600,
} as const;

interface TargetTaxaFile {
  generatedAt: string;
  taxa: {
    key: string;
    label: string;
    resolved: {
      source: string;
      name: string;
      usageKey: number | null;
      rank?: string;
      total?: number | null;
      datasetCount?: number | null;
    }[];
  }[];
}

export interface LiveTaxon {
  /** Genus id used across the app (e.g. "dunaliella"). */
  targetKey: string;
  label: string;
  /** Scientific name the key was resolved from. */
  name: string;
  taxonKey: number;
  /** GBIF's global georeferenced count for this key when the file was built. */
  gbifGlobalCount: number;
}

export interface SkippedTaxon {
  targetKey: string;
  label: string;
  name: string;
  taxonKey: number | null;
  reason: string;
}

export interface GbifOccurrence {
  key: number | null;
  taxonKey: number | null;
  targetKey: string;
  scientificName: string | null;
  genus: string | null;
  /** GBIF taxonRank, used by lib/occurrence-quality.ts to drop coarse records. */
  taxonRank: string | null;
  /** GBIF issue codes, when GBIF returns them. */
  issues: string[] | null;
  lat: number;
  lon: number;
  eventDate: string | null;
  year: number | null;
  country: string | null;
  datasetKey: string | null;
  datasetName: string | null;
  basisOfRecord: string | null;
  url: string;
}

export interface GbifTaxonSummary {
  targetKey: string;
  label: string;
  name: string;
  taxonKey: number;
  /** GBIF's count for this taxon inside the box. */
  matched: number;
  /** How many of those this call actually returned. */
  returned: number;
  error: string | null;
}

export interface GbifAreaResult {
  status: "records" | "no_records";
  bbox: BBox;
  bboxKm: { widthKm: number; heightKm: number; areaKm2: number };
  years: { from: number | null; to: number | null } | null;
  records: GbifOccurrence[];
  count: number;
  /** Sum of GBIF's per-taxon counts for the same query — may exceed `count`. */
  matchedTotal: number;
  perTaxon: GbifTaxonSummary[];
  skippedTaxa: SkippedTaxon[];
  datasetCount: number;
  earliestYear: number | null;
  latestYear: number | null;
  capped: boolean;
  capHit: "maxRecords" | "requestBudget" | null;
  requestCount: number;
  cap: {
    maxRecords: number;
    pageSize: number;
    maxRequests: number;
    maxBboxSpanDeg: number;
    ttlSeconds: number;
    note: string;
  };
  order: string;
  portalUrl: string;
  taxaFileGeneratedAt: string;
}

function loadTargets(): { taxa: LiveTaxon[]; skipped: SkippedTaxon[]; generatedAt: string } {
  const file = targetTaxaFile as unknown as TargetTaxaFile;
  const taxa: LiveTaxon[] = [];
  const skipped: SkippedTaxon[] = [];
  const seen = new Set<number>();

  for (const target of file.taxa ?? []) {
    for (const resolved of target.resolved ?? []) {
      if (resolved.source !== "GBIF") continue;
      const usageKey = resolved.usageKey;
      if (usageKey == null) {
        skipped.push({
          targetKey: target.key,
          label: target.label,
          name: resolved.name,
          taxonKey: null,
          reason: "No GBIF backbone key was resolved for this name.",
        });
        continue;
      }
      if (seen.has(usageKey)) continue;
      const total = resolved.total ?? 0;
      if (total <= 0) {
        skipped.push({
          targetKey: target.key,
          label: target.label,
          name: resolved.name,
          taxonKey: usageKey,
          reason: "GBIF reports 0 georeferenced records for this key, so it is not queried.",
        });
        continue;
      }
      seen.add(usageKey);
      taxa.push({
        targetKey: target.key,
        label: target.label,
        name: resolved.name,
        taxonKey: usageKey,
        gbifGlobalCount: total,
      });
    }
  }

  return { taxa, skipped, generatedAt: file.generatedAt };
}

/** The taxa a live call will actually query, and the ones it deliberately will not. */
export function liveTaxa(): { taxa: LiveTaxon[]; skipped: SkippedTaxon[]; generatedAt: string } {
  return loadTargets();
}

function occurrenceUrl(taxonKey: number, bbox: BBox, offset: number, years: { from: number | null; to: number | null } | null): string {
  const params = new URLSearchParams();
  params.set("taxonKey", String(taxonKey));
  params.set("geometry", bboxPolygonWkt(bbox));
  params.set("hasCoordinate", "true");
  params.set("hasGeospatialIssue", "false");
  params.set("occurrenceStatus", "PRESENT");
  params.set("limit", String(GBIF_CAPS.pageSize));
  params.set("offset", String(offset));
  const nowYear = new Date().getUTCFullYear();
  if (years && (years.from != null || years.to != null)) {
    params.set("year", `${years.from ?? 1000},${years.to ?? nowYear}`);
  }
  return `${GBIF_SEARCH}?${params.toString()}`;
}

function toOccurrence(raw: any, targetKey: string): GbifOccurrence | null {
  const lat = typeof raw?.decimalLatitude === "number" ? raw.decimalLatitude : null;
  const lon = typeof raw?.decimalLongitude === "number" ? raw.decimalLongitude : null;
  if (lat == null || lon == null) return null;
  return {
    key: typeof raw.key === "number" ? raw.key : null,
    taxonKey: typeof raw.taxonKey === "number" ? raw.taxonKey : null,
    targetKey,
    scientificName: typeof raw.scientificName === "string" ? raw.scientificName : null,
    genus: typeof raw.genus === "string" ? raw.genus : null,
    taxonRank: typeof raw.taxonRank === "string" ? raw.taxonRank : null,
    issues: Array.isArray(raw.issues) ? raw.issues.filter((issue: unknown) => typeof issue === "string") : null,
    lat,
    lon,
    eventDate: typeof raw.eventDate === "string" ? raw.eventDate : null,
    year: typeof raw.year === "number" ? raw.year : null,
    country: typeof raw.country === "string" ? raw.country : typeof raw.countryCode === "string" ? raw.countryCode : null,
    datasetKey: typeof raw.datasetKey === "string" ? raw.datasetKey : null,
    datasetName: typeof raw.datasetName === "string" ? raw.datasetName : null,
    basisOfRecord: typeof raw.basisOfRecord === "string" ? raw.basisOfRecord : null,
    url: typeof raw.key === "number" ? `https://gbif.org/occurrence/${raw.key}` : "https://www.gbif.org",
  };
}

interface PageResult {
  ok: boolean;
  count: number;
  endOfRecords: boolean;
  results: any[];
  url: string;
  error: SourceError | null;
}

async function fetchPage(taxonKey: number, bbox: BBox, offset: number, years: { from: number | null; to: number | null } | null): Promise<PageResult> {
  const url = occurrenceUrl(taxonKey, bbox, offset, years);
  const outcome = await fetchJson(url, { timeoutMs: GBIF_CAPS.timeoutMs, attempts: 2, headers: { "user-agent": "PhycoLens/1.0 live occurrence query" } });
  if (!outcome.ok) {
    return { ok: false, count: 0, endOfRecords: true, results: [], url, error: errorFromFetch("gbif", outcome, "GBIF occurrence search") };
  }
  const json = outcome.json;
  const results = Array.isArray(json?.results) ? json.results : [];
  return {
    ok: true,
    count: typeof json?.count === "number" ? json.count : results.length,
    endOfRecords: json?.endOfRecords !== false,
    results,
    url,
    error: null,
  };
}

export interface GbifLiveQuery {
  bbox: BBox;
  /** Optional year filter, inclusive. GBIF's `year` parameter. */
  years?: { from?: number | null; to?: number | null } | null;
  /** Lower it for a cheaper call; never above GBIF_CAPS.maxRecords. */
  maxRecords?: number;
}

export async function fetchGbifOccurrences(query: GbifLiveQuery): Promise<SourceResult<GbifAreaResult>> {
  const startedAt = Date.now();
  const fetchedAt = new Date().toISOString();
  const bbox = query.bbox;
  const years = query.years ? { from: query.years.from ?? null, to: query.years.to ?? null } : null;
  const recordCap = Math.max(1, Math.min(query.maxRecords ?? GBIF_CAPS.maxRecords, GBIF_CAPS.maxRecords));

  const baseMeta = (url: string, cached: boolean, extraUrls?: string[]): SourceMeta => ({
    source: "gbif",
    label: "GBIF occurrence API",
    url,
    extraUrls,
    fetchedAt,
    cached,
    ttlSeconds: GBIF_CAPS.ttlSeconds,
    durationMs: Date.now() - startedAt,
  });

  const span = bboxSpanDeg(bbox);
  if (span.lon > GBIF_CAPS.maxBboxSpanDeg || span.lat > GBIF_CAPS.maxBboxSpanDeg) {
    const error = sourceError(
      "gbif",
      "invalid_input",
      `The searched box is ${span.lon.toFixed(1)}° × ${span.lat.toFixed(1)}°; the live GBIF query is capped at ${GBIF_CAPS.maxBboxSpanDeg}° per side. Zoom in or split the box.`,
    );
    return { ok: false, error, meta: baseMeta(GBIF_SEARCH, false), warnings: [] };
  }

  const targetFile = loadTargets();
  const cacheKey = `gbif:${[bbox.west, bbox.south, bbox.east, bbox.north].join(",")}:${years?.from ?? ""}-${years?.to ?? ""}:${recordCap}:${targetFile.generatedAt}`;

  type TaxState = {
    taxon: LiveTaxon;
    matched: number;
    returned: number;
    endOfRecords: boolean;
    error: string | null;
    records: GbifOccurrence[];
  };

  const state: TaxState[] = targetFile.taxa.map((taxon) => ({
    taxon,
    matched: 0,
    returned: 0,
    endOfRecords: false,
    error: null,
    records: [],
  }));

  let requestCount = 0;
  const requestUrls: string[] = [];

  const runPage = async (tax: TaxState): Promise<void> => {
    if (requestCount >= GBIF_CAPS.maxRequests) return;
    requestCount += 1;
    const page = await fetchPage(tax.taxon.taxonKey, bbox, tax.returned, years);
    requestUrls.push(page.url);
    if (!page.ok) {
      tax.error = page.error?.message ?? "GBIF request failed.";
      tax.endOfRecords = true;
      return;
    }
    tax.matched = page.count;
    tax.endOfRecords = page.endOfRecords;
    for (const raw of page.results) {
      const record = toOccurrence(raw, tax.taxon.targetKey);
      if (!record) continue;
      tax.records.push(record);
      tax.returned += 1;
    }
    if (page.results.length === 0) tax.endOfRecords = true;
  };

  const cachedResult = await withCache<SourceResult<GbifAreaResult>>(cacheKey, GBIF_CAPS.ttlSeconds, async () => {
    // First pass: one page per taxon, four at a time.
    await mapLimit(state, 4, (tax) => runPage(tax));

    // Follow-up pages for taxa that have more records, most-remaining first.
    let rounds = 0;
    while (rounds < 6) {
      rounds += 1;
      const total = state.reduce((sum, tax) => sum + tax.returned, 0);
      if (total >= recordCap || requestCount >= GBIF_CAPS.maxRequests) break;
      const pending = state
        .filter((tax) => !tax.error && !tax.endOfRecords && tax.matched > tax.returned)
        .sort((a, b) => b.matched - b.returned - (a.matched - a.returned));
      if (!pending.length) break;
      const batch = pending.slice(0, 4);
      await mapLimit(batch, 4, (tax) => runPage(tax));
    }

    const records: GbifOccurrence[] = [];
    for (const tax of state) {
      for (const record of tax.records) {
        if (records.length >= recordCap) break;
        records.push(record);
      }
    }

    const matchedTotal = state.reduce((sum, tax) => sum + tax.matched, 0);
    const failed = state.filter((tax) => tax.error);
    const perTaxon: GbifTaxonSummary[] = state.map((tax) => ({
      targetKey: tax.taxon.targetKey,
      label: tax.taxon.label,
      name: tax.taxon.name,
      taxonKey: tax.taxon.taxonKey,
      matched: tax.matched,
      returned: tax.records.length,
      error: tax.error,
    }));

    if (records.length === 0 && failed.length > 0) {
      const first = failed[0].error ?? "GBIF request failed.";
      return {
        ok: false,
        error: sourceError("gbif", "upstream", `GBIF did not answer for the searched box: ${first}`),
        meta: baseMeta(GBIF_SEARCH, true, requestUrls.slice(0, 10)),
        warnings: failed.map((tax) => `${tax.taxon.name}: ${tax.error}`),
      } satisfies SourceResult<GbifAreaResult>;
    }

    const datasetKeys = new Set<string>();
    let earliestYear: number | null = null;
    let latestYear: number | null = null;
    for (const record of records) {
      if (record.datasetKey) datasetKeys.add(record.datasetKey);
      if (record.year != null) {
        if (earliestYear == null || record.year < earliestYear) earliestYear = record.year;
        if (latestYear == null || record.year > latestYear) latestYear = record.year;
      }
    }

    const capped = records.length >= recordCap || matchedTotal > records.length;
    const capHit: GbifAreaResult["capHit"] =
      records.length >= recordCap ? "maxRecords" : requestCount >= GBIF_CAPS.maxRequests && matchedTotal > records.length ? "requestBudget" : null;

    const km = bboxSizeKm(bbox);
    const center = bboxCenter(bbox);
    const data: GbifAreaResult = {
      status: records.length ? "records" : "no_records",
      bbox,
      bboxKm: { widthKm: Math.round(km.widthKm * 10) / 10, heightKm: Math.round(km.heightKm * 10) / 10, areaKm2: Math.round(bboxAreaKm2(bbox)) },
      years,
      records,
      count: records.length,
      matchedTotal,
      perTaxon,
      skippedTaxa: targetFile.skipped,
      datasetCount: datasetKeys.size,
      earliestYear,
      latestYear,
      capped,
      capHit,
      requestCount,
      cap: {
        maxRecords: recordCap,
        pageSize: GBIF_CAPS.pageSize,
        maxRequests: GBIF_CAPS.maxRequests,
        maxBboxSpanDeg: GBIF_CAPS.maxBboxSpanDeg,
        ttlSeconds: GBIF_CAPS.ttlSeconds,
        note: capped
          ? capHit === "maxRecords"
            ? `Cap hit: GBIF matched ${matchedTotal} records and this call returns the first ${records.length}. No ranking or taxon filtering beyond the ten target genera.`
            : `Request budget hit: GBIF matched ${matchedTotal} records and ${records.length} were fetched within ${GBIF_CAPS.maxRequests} requests.`
          : `Every matching record was returned (${records.length} of ${matchedTotal}).`,
      },
      order: "GBIF's own order, one pass per taxon. Records are not ranked, clustered or sampled.",
      portalUrl: `https://www.gbif.org/occurrence/search?has_coordinate=true&has_geospatial_issue=false&geometry=${encodeURIComponent(bboxPolygonWkt(bbox))}`,
      taxaFileGeneratedAt: targetFile.generatedAt,
    };

    const warnings: string[] = [];
    if (failed.length) warnings.push(`GBIF failed for ${failed.length} of ${state.length} target taxa; those counts are missing, not zero.`);
    if (records.length === 0 && state.length === 0) warnings.push("No GBIF taxon key in data/target-taxa.json carries records, so nothing was queried.");
    if (data.skippedTaxa.length) warnings.push(`${data.skippedTaxa.length} resolved name(s) were not queried (see skippedTaxa).`);
    warnings.push(`Bounding-box centre for reference: ${center.lat.toFixed(3)}, ${center.lon.toFixed(3)}.`);

    return {
      ok: true,
      data,
      meta: baseMeta(requestUrls[0] ?? GBIF_SEARCH, true, requestUrls.slice(1, 10)),
      warnings,
    } satisfies SourceResult<GbifAreaResult>;
  });

  // Failures are never cached: evict the entry the loader just wrote.
  if (!cachedResult.value.ok) clearSourceCache(cacheKey);

  const result = { ...cachedResult.value } as SourceResult<GbifAreaResult>;
  result.meta = { ...result.meta, cached: cachedResult.cached, durationMs: Date.now() - startedAt, fetchedAt: cachedResult.cached ? result.meta.fetchedAt : fetchedAt };
  return result;
}
