/**
 * OCCURRENCE-DATA QUALITY — one shared cleaner and sampling-effort correction.
 *
 * A raw GBIF or OBIS record list is not evidence on its own. It contains
 * repeated records of the same taxon at the same place on the same day, records
 * identified only to genus, records flagged with coordinate problems, and it
 * counts a well-sampled bay many times over. This module is the only place that
 * turns such a list into evidence, and every index that uses occurrence records
 * goes through it.
 *
 * THREE CLEANING RULES (in this order):
 *  1. Coordinate problems are dropped: a record flagged by the publisher, a GBIF
 *     issue code that means the position cannot be used, a non-finite or
 *     out-of-range latitude/longitude. A record with no datum supplied
 *     (GEODETIC_DATUM_ASSUMED_WGS84) or a rounded coordinate is kept: those
 *     flags say nothing about whether the position is usable.
 *  2. Genus-or-higher records are dropped unless the caller sets `allowGenus`.
 *     A record with no rank field is treated as species-level only when its
 *     scientific name carries a real specific epithet ("Dunaliella salina").
 *     "Dunaliella", "Dunaliella sp." and "cf." names are coarse and are dropped.
 *  3. Duplicates are dropped: the same taxon, in the same rounded cell, on the
 *     same day keeps one record. The finest date available is used, so a
 *     year-only record deduplicates at one per taxon-cell-year. "Undated"
 *     records deduplicate at one per taxon-cell. The first record in input
 *     order is kept, and the number dropped is counted.
 *
 * SAMPLING EFFORT — the method, in full:
 *   A point is judged in its own cell and the eight cells around it (a 3 × 3
 *   window of 0.5° cells, about 55 km across at the equator). A record 200 km
 *   away is outside the window and never counts.
 *   Inside the window we count: records, occupied cells, distinct datasets,
 *   records per cell, datasets per cell, the largest single-cell share of
 *   records (dominance), and Good–Turing coverage 1 − f1 / n, where f1 is the
 *   number of genera seen exactly once. Coverage estimates how completely the
 *   local genus list has been sampled.
 *   These combine into one published effort factor, 0.25–1.0:
 *
 *     diversity = min(1, datasets / 4)
 *     evenness  = 1 − 0.75 × max(0, dominance − 0.34) / 0.66
 *     raw       = 0.40 × diversity + 0.35 × coverage + 0.25 × evenness
 *     factor    = 0.25 + 0.75 × raw        (0 when the window has no records)
 *
 *   A window with one dataset, one cell and one record therefore scores about
 *   0.37, while four datasets spread evenly over eight cells scores about 0.95.
 *   The factor multiplies the occurrence-evidence subscore and the record and
 *   dataset parts of evidence confidence. It only ever discounts: a thin sample
 *   cannot earn full marks by repeating itself.
 *
 * LIMITS you must assume:
 *  - 0.5° is coarse: two genuinely separate bays can share a cell, and one bay
 *    can span several. The window is a sampling neighbourhood, not a habitat.
 *  - Deduplication at cell-day level removes repeated visits, and it also
 *    removes real repeat sampling within a day. It is a deliberate trade: a
 *    count of records is not a count of organisms either way.
 *  - Good–Turing coverage is built for presence/absence of taxa, not for ten
 *    target genera with very different record volumes.
 *  - Datasets are not fully independent: one publisher can run many projects.
 *  - The factor is a discount from a published formula, not a fitted
 *    correction. No detection probability is estimated and no occupancy model
 *    is fitted.
 *
 * This file has no imports, so it runs in a build script, a route and a test
 * alike.
 */

/** Side of the rounded cell used for deduplication and effort, in degrees. */
export const QUALITY_CELL_DEG = 0.5;

/** Distinct datasets that earn full marks for dataset diversity. */
export const DATASETS_FOR_FULL_MARKS = 4;

/** Largest single-cell share of records allowed before evenness is discounted. */
export const DOMINANCE_FREE_SHARE = 0.34;

/** Lowest possible effort factor; only a window with no records scores 0. */
export const MIN_EFFORT_FACTOR = 0.25;

/**
 * GBIF issue codes that mean the coordinates cannot be used. An assumed WGS84
 * datum, a rounded coordinate and a reprojected coordinate are all usable and
 * are deliberately absent: GBIF returns GEODETIC_DATUM_ASSUMED_WGS84 on almost
 * every record that supplied no datum, so treating it as a fault would drop
 * nearly every live record.
 */
export const COORDINATE_ISSUE_CODES = [
  "ZERO_COORDINATE",
  "COORDINATE_OUT_OF_RANGE",
  "COORDINATE_INVALID",
  "COUNTRY_COORDINATE_MISMATCH",
  "GEODETIC_DATUM_INVALID",
] as const;

const COORDINATE_ISSUES = new Set<string>(COORDINATE_ISSUE_CODES.map((code) => code.toUpperCase()));

const RANKS_AT_SPECIES_OR_FINER = new Set([
  "species",
  "subspecies",
  "variety",
  "form",
  "forma",
  "morph",
  "infraspecies",
  "infraspecificname",
  "strain",
  "cultivar",
]);

const RANKS_AT_GENUS_OR_COARSER = new Set([
  "genus",
  "subgenus",
  "family",
  "subfamily",
  "superfamily",
  "tribe",
  "subtribe",
  "order",
  "suborder",
  "class",
  "subclass",
  "phylum",
  "division",
  "kingdom",
  "domain",
  "section",
  "subsection",
  "series",
  "complex",
  "clade",
  "highertaxon",
]);

const NON_EPITHETS = new Set(["sp", "spp", "cf", "aff", "x", "indet", "uncultured", "environmental", "sensu", "lato"]);

/** The fields this module reads. GBIF and OBIS payloads both fit it. */
export interface OccurrenceRecord {
  /** "GBIF" or "OBIS" when known. */
  src?: string | null;
  /** Target-genus key used across the app, e.g. "dunaliella". */
  genus: string;
  /** GBIF taxonRank, when the source supplies it. */
  taxonRank?: string | null;
  scientificName?: string | null;
  lat: number | null;
  lon: number | null;
  year?: number | null;
  month?: number | null;
  day?: number | null;
  eventDate?: string | null;
  datasetKey?: string | null;
  /** Set by a source that already knows the coordinates are unusable. */
  coordinateProblem?: boolean;
  /** GBIF issue codes. */
  issues?: readonly string[] | null;
}

/** A record that passed every cleaning rule. */
export interface CleanOccurrence {
  /** Position in the input list, so a build script can trace a kept record back. */
  index: number;
  genus: string;
  lat: number;
  lon: number;
  /** [row, column] of the rounded cell. */
  cell: [number, number];
  /** Date key used for deduplication: YYYY-MM-DD, YYYY-MM, YYYY or "undated". */
  day: string;
  datasetKey: string | null;
  year: number | null;
  src: string | null;
}

export interface CleaningDrops {
  /** Coordinate problems and unusable coordinates. */
  coordinate: number;
  /** Records identified only to genus or a coarser rank. */
  coarseRank: number;
  /** Repeated taxon-cell-day records. */
  duplicate: number;
}

export interface CleaningReport {
  input: number;
  kept: number;
  dropped: CleaningDrops;
  /** Same value as `dropped.duplicate`, named for display. */
  duplicatesRemoved: number;
  /** How many taxon-cell-day groups had more than one record. */
  duplicateGroups: number;
  cells: number;
  datasets: number;
  genera: number;
  method: string;
}

export interface SamplingEffort {
  /** Cell of the judged point. */
  cell: [number, number];
  /** Occupied cells inside the 3 × 3 window. */
  cells: number;
  records: number;
  datasets: number;
  genera: number;
  recordsPerCell: number;
  datasetsPerCell: number;
  /** Largest single-cell share of the window's records, 0–1. */
  dominance: number;
  /** Good–Turing coverage from repeated genera, 0–1. */
  coverage: number;
  /** Published effort factor, 0–1. */
  factor: number;
  method: string;
  limits: string[];
}

export interface CleanResult {
  records: CleanOccurrence[];
  report: CleaningReport;
}

export interface CleaningOptions {
  cellDeg?: number;
  /** Keep genus-level records. Only pass this when the score allows genus. */
  allowGenus?: boolean;
  /** Turn off taxon-cell-day deduplication. */
  dedupe?: boolean;
}

const clamp01 = (value: number): number => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** Rounded cell of a coordinate. Cells are half-open, so a border is not shared. */
export function cellIndex(lat: number, lon: number, cellDeg: number = QUALITY_CELL_DEG): [number, number] {
  const row = Math.min(Math.floor((90 + lat) / cellDeg), Math.ceil(180 / cellDeg) - 1);
  const col = Math.min(Math.floor((180 + lon) / cellDeg), Math.ceil(360 / cellDeg) - 1);
  return [Math.max(0, row), Math.max(0, col)];
}

const cellKey = (cell: [number, number]): string => `${cell[0]}:${cell[1]}`;

/** The finest date the record carries, used for deduplication. */
export function dayKey(record: Pick<OccurrenceRecord, "eventDate" | "year" | "month" | "day">): string {
  const event = (record.eventDate ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(event)) return event.slice(0, 10);
  const year = typeof record.year === "number" && Number.isFinite(record.year) ? record.year : null;
  const month = typeof record.month === "number" && record.month >= 1 && record.month <= 12 ? record.month : null;
  const day = typeof record.day === "number" && record.day >= 1 && record.day <= 31 ? record.day : null;
  if (year != null && month != null && day != null) return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (year != null && month != null) return `${year}-${String(month).padStart(2, "0")}`;
  if (year != null) return `${year}`;
  return "undated";
}

/**
 * Species-level or coarse. A rank field wins. Without one, a second word that
 * is a real specific epithet ("salina") means species; a bare genus name,
 * "sp.", "cf." or "aff." means coarse.
 */
export function taxonomicResolution(record: Pick<OccurrenceRecord, "taxonRank" | "scientificName">): "species" | "coarse" {
  const rank = (record.taxonRank ?? "").trim().toLowerCase().replace(/[^a-z]/g, "");
  if (rank && RANKS_AT_SPECIES_OR_FINER.has(rank)) return "species";
  if (rank && RANKS_AT_GENUS_OR_COARSER.has(rank)) return "coarse";
  const parts = (record.scientificName ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const epithet = parts[1].toLowerCase().replace(/[^a-z]/g, "");
    if (epithet.length >= 3 && !NON_EPITHETS.has(epithet)) return "species";
  }
  return "coarse";
}

/** True when the record carries a coordinate problem the module can see. */
export function hasCoordinateProblem(record: Pick<OccurrenceRecord, "lat" | "lon" | "coordinateProblem" | "issues">): boolean {
  if (record.coordinateProblem === true) return true;
  for (const issue of record.issues ?? []) {
    if (COORDINATE_ISSUES.has(String(issue).toUpperCase())) return true;
  }
  const lat = record.lat;
  const lon = record.lon;
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) return true;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return true;
  return false;
}

/** Clean a raw GBIF/OBIS record list. Never reorders the kept records. */
export function cleanOccurrences(records: readonly OccurrenceRecord[], options: CleaningOptions = {}): CleanResult {
  const cellDeg = options.cellDeg ?? QUALITY_CELL_DEG;
  const allowGenus = options.allowGenus === true;
  const dedupe = options.dedupe !== false;

  const dropped: CleaningDrops = { coordinate: 0, coarseRank: 0, duplicate: 0 };
  const clean: CleanOccurrence[] = [];
  const groups = new Map<string, number>();
  const cells = new Set<string>();
  const datasets = new Set<string>();
  const genera = new Set<string>();
  let input = 0;

  for (const record of records) {
    input += 1;
    if (hasCoordinateProblem(record)) {
      dropped.coordinate += 1;
      continue;
    }
    if (!allowGenus && taxonomicResolution(record) === "coarse") {
      dropped.coarseRank += 1;
      continue;
    }
    const genus = (record.genus ?? "").trim().toLowerCase();
    if (!genus) {
      dropped.coarseRank += 1;
      continue;
    }
    const cell = cellIndex(record.lat as number, record.lon as number, cellDeg);
    const day = dayKey(record);
    const key = `${genus}|${cellKey(cell)}|${day}`;
    const seen = groups.get(key) ?? 0;
    groups.set(key, seen + 1);
    if (dedupe && seen > 0) {
      dropped.duplicate += 1;
      continue;
    }
    clean.push({
      index: input - 1,
      genus,
      lat: record.lat as number,
      lon: record.lon as number,
      cell,
      day,
      datasetKey: record.datasetKey ?? null,
      year: typeof record.year === "number" ? record.year : null,
      src: record.src ?? null,
    });
    cells.add(cellKey(cell));
    if (record.datasetKey) datasets.add(record.datasetKey);
    genera.add(genus);
  }

  const duplicateGroups = [...groups.values()].filter((count) => count > 1).length;
  return {
    records: clean,
    report: {
      input,
      kept: clean.length,
      dropped,
      duplicatesRemoved: dropped.duplicate,
      duplicateGroups,
      cells: cells.size,
      datasets: datasets.size,
      genera: genera.size,
      method:
        "Dropped coordinate problems and genus-or-higher records, then kept one record per taxon-cell-day at " +
        `${cellDeg}° cells. Effort is counted in the cell and its eight neighbours.`,
    },
  };
}

/** Raw records inside the 3 × 3 window around a point, before cleaning. */
export function countInWindow(
  records: readonly Pick<OccurrenceRecord, "lat" | "lon">[],
  lat: number,
  lon: number,
  cellDeg: number = QUALITY_CELL_DEG,
): number {
  const allowed = windowKeys(lat, lon, cellDeg);
  let count = 0;
  for (const record of records) {
    if (typeof record.lat !== "number" || typeof record.lon !== "number") continue;
    if (!Number.isFinite(record.lat) || !Number.isFinite(record.lon)) continue;
    if (allowed.has(cellKey(cellIndex(record.lat, record.lon, cellDeg)))) count += 1;
  }
  return count;
}

function windowKeys(lat: number, lon: number, cellDeg: number): Set<string> {
  const [row, col] = cellIndex(lat, lon, cellDeg);
  const keys = new Set<string>();
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      keys.add(`${row + dr}:${col + dc}`);
    }
  }
  return keys;
}

/**
 * Sampling effort for one point: its cell and the eight around it.
 * Spatial validation lives here, so no caller can widen the window by accident.
 */
export function effortAround(
  clean: readonly Pick<CleanOccurrence, "lat" | "lon" | "genus" | "datasetKey">[],
  lat: number,
  lon: number,
  options: { cellDeg?: number } = {},
): SamplingEffort {
  const cellDeg = options.cellDeg ?? QUALITY_CELL_DEG;
  const cell = cellIndex(lat, lon, cellDeg);
  const allowed = windowKeys(lat, lon, cellDeg);

  const perCell = new Map<string, number>();
  const datasets = new Set<string>();
  const genusCounts = new Map<string, number>();
  let records = 0;

  for (const record of clean) {
    const key = cellKey(cellIndex(record.lat, record.lon, cellDeg));
    if (!allowed.has(key)) continue;
    records += 1;
    perCell.set(key, (perCell.get(key) ?? 0) + 1);
    if (record.datasetKey) datasets.add(record.datasetKey);
    genusCounts.set(record.genus, (genusCounts.get(record.genus) ?? 0) + 1);
  }

  const cells = perCell.size;
  const datasetCount = datasets.size;
  const dominance = records ? Math.max(...perCell.values()) / records : 0;
  const singletons = [...genusCounts.values()].filter((count) => count === 1).length;
  const coverage = records ? 1 - singletons / records : 0;
  const diversity = Math.min(1, datasetCount / DATASETS_FOR_FULL_MARKS);
  const evenness = Math.min(1, Math.max(0, 1 - (0.75 * Math.max(0, dominance - DOMINANCE_FREE_SHARE)) / (1 - DOMINANCE_FREE_SHARE)));
  const raw = 0.4 * diversity + 0.35 * clamp01(coverage) + 0.25 * clamp01(evenness);
  const factor = records ? MIN_EFFORT_FACTOR + (1 - MIN_EFFORT_FACTOR) * raw : 0;

  return {
    cell,
    cells,
    records,
    datasets: datasetCount,
    genera: genusCounts.size,
    recordsPerCell: cells ? round3(records / cells) : 0,
    datasetsPerCell: cells ? round3(datasetCount / cells) : 0,
    dominance: round3(dominance),
    coverage: round3(coverage),
    factor: round3(factor),
    method:
      `3 × 3 window of ${cellDeg}° cells: 0.40 × min(1, datasets / ${DATASETS_FOR_FULL_MARKS}) + ` +
      `0.35 × Good–Turing coverage + 0.25 × evenness of records across cells, scaled to ` +
      `${MIN_EFFORT_FACTOR}–1. 0 when the window has no records.`,
    limits: [
      "Effort is counted in the point's cell and its eight neighbours only; a record further away is not counted.",
      "Datasets are not fully independent: one publisher can run many projects.",
      "Good–Turing coverage counts repeated genera, not repeated sampling stations.",
      "The factor discounts a score. It never adds evidence.",
    ],
  };
}

/**
 * Apply the effort factor to a 0–1 subscore. Used by evidence confidence for
 * its record and dataset halves, so the discount has one implementation.
 * A null factor means no cleaned effort is available and changes nothing.
 */
export function effortAdjustedValue(value01: number, effortFactor?: number | null): number {
  const value = clamp01(value01);
  if (effortFactor == null) return value;
  return value * clamp01(effortFactor);
}

export interface OccurrenceSubscoreInput {
  /** Clean records in the window, after deduplication. */
  records: number;
  /** Distinct datasets in the window. */
  datasets: number;
  latestYear?: number | null;
  /** Defaults to the current UTC year. */
  nowYear?: number;
  /** Distance to the judged cluster or site, km. Null means at the point. */
  distanceKm?: number | null;
  /** From effortAround. Null means no effort correction is available. */
  effortFactor?: number | null;
  /** Set when the caller allows genus-level records. */
  allowGenus?: boolean;
}

/**
 * The occurrence-evidence subscore, 0–1. Published in lib/scoring.ts and on
 * /methodology. Cleaning and effort enter twice on purpose: the counts are
 * already deduplicated, and the effort factor discounts a thin or over-sampled
 * window.
 */
export function occurrenceEvidenceSubscore(input: OccurrenceSubscoreInput): number {
  const records = Math.max(0, input.records);
  if (records === 0) return 0;
  const nowYear = input.nowYear ?? new Date().getUTCFullYear();
  const factor = input.effortFactor == null ? 1 : clamp01(input.effortFactor);
  const recordScore = clamp01(Math.log10(1 + records) / Math.log10(121));
  const datasetScore = clamp01(Math.max(0, input.datasets) / DATASETS_FOR_FULL_MARKS);
  const recency = input.latestYear == null ? 0 : clamp01(1 - Math.max(0, nowYear - input.latestYear) / 20);
  const proximity =
    input.distanceKm == null ? 1 : Math.min(1, Math.max(0.12, 1 - Math.max(0, input.distanceKm) / 300));
  const base = 0.58 * recordScore + 0.27 * datasetScore + 0.15 * recency;
  return clamp01(base * (0.45 + 0.55 * proximity) * factor);
}
