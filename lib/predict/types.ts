/**
 * The prediction payload served by /api/predict and rendered by PredictPanel.
 *
 * Every number here traces to one input, and every input carries its own
 * freshness and state. Nothing in this shape is a free-floating confidence: the
 * available weight is shown, the missing weight is shown, and the score is
 * computed only from what exists.
 */

import type { DensityReadout } from "./density";

export type InputState = "measured" | "modelled" | "derived" | "proxy" | "inferred" | "missing";

export type WaterStatus = "on-water" | "near-water" | "no-water" | "incomplete";

export interface WaterCheck {
  id: "jrc" | "osm-reverse" | "water-near";
  label: string;
  /** What the check found, in one line, with a real number when it has one. */
  status: "water" | "no-water" | "no-coverage" | "failed" | "not-run";
  detail: string;
  /** ISO time of the underlying reading, or null when the check did not run. */
  observedAt: string | null;
  source: string | null;
  url: string | null;
}

export interface NearestWater {
  name: string | null;
  kind: string;
  distanceKm: number;
  lat: number;
  lon: number;
  osmUrl: string;
  source: string;
}

export interface WaterSection {
  status: WaterStatus;
  /** "on water" | "near water (2.4 km)" | "no water found" | "water check incomplete" */
  label: string;
  summary: string;
  checks: WaterCheck[];
  nearest: NearestWater | null;
  /** JRC occurrence percentage at the point, or null. */
  occurrencePct: number | null;
  /** JRC months of water, or null. */
  months: number | null;
  waterClass: "permanent" | "seasonal" | "rare" | "not-water" | "unknown";
  jumpLink: string | null;
}

export interface HabitatInput {
  key: string;
  label: string;
  /** Human-readable value, e.g. "18.4 °C" or "not available". */
  display: string;
  /** Machine value used in the score, or null when missing. */
  value: number | string | null;
  unit: string | null;
  weight: number;
  state: InputState;
  source: string;
  url: string | null;
  observedAt: string | null;
  note: string;
  /** 0..1 normalised sub-score, or null when this input has no sub-score. */
  sub: number | null;
}

export interface MissingInput {
  key: string;
  label: string;
  weight: number;
  /** Why it is missing — a fact about the lookup, never a guess. */
  reason: string;
}

export interface PriorTaxonRecord {
  name: string;
  records: number;
  nearestKm: number | null;
}

export interface PriorSection {
  radiusKm: number;
  totalRecords: number;
  taxa: PriorTaxonRecord[];
  clusters: number;
  generatedAt: string;
  source: string;
  fraction: { within25Km: number; within100Km: number; within250Km: number };
  note: string;
}

export interface TaxaPrediction {
  name: string;
  gbifKey: number | null;
  targetKey: string | null;
  /** profiled = a written, cited profile exists; catalogue-only = scored without one. */
  status: "profiled" | "catalogue-only";
  score10: number;
  score100: number;
  reasons: string[];
  /** Which inputs fed this taxon's score, and their weights. */
  basis: { prior: number | null; salinity: number | null; temperature: number | null; habitat: number | null };
  /** Why a component was unavailable for this taxon, if it was. */
  gaps: string[];
}

export interface HabitatScore {
  score10: number | null;
  score100: number | null;
  band: "exceptional" | "high" | "moderate" | "low" | "none";
  /** "8.1/10 index — ...". The number is an index, never a probability. */
  sentence: string;
  /** Name of the 0–10 number. It is a weighted heuristic, not a calibrated probability. */
  indexLabel: string;
  indexNote: string;
  /** The three numbers that must be read beside the index. */
  indices: {
    environment: IndexSummary;
    occurrence: IndexSummary;
    confidence: IndexSummary;
  };
  /** Sum of weights that had a real value. */
  availableWeight: number;
  totalWeight: number;
  confidence: "high" | "medium" | "low" | "none";
  confidenceNote: string;
}

/** One of the three separate numbers. 0–10 for environment and occurrence, 0–100 for confidence. */
export interface IndexSummary {
  key: "environment" | "occurrence" | "confidence";
  label: string;
  index: number | null;
  scale: 10 | 100;
  note: string;
  parts: { label: string; value: string; state: InputState }[];
}

export interface TaxaSection {
  ranked: TaxaPrediction[];
  profiledCount: number;
  catalogueOnlyCount: number;
  note: string;
}

/** Four fixed NDCI bands. Every cut point is a draft pending human review. */
export type BloomBand = "none" | "low" | "moderate" | "high";

/**
 * BLOOM NOW: the current Sentinel-2 NDCI at the clicked point, the scene it
 * came from, and the four-week trend. A missing value is missing, never zero.
 */
export interface BloomNowSection {
  status: "measured" | "no-scene" | "no-water-pixels" | "incomplete" | "skipped";
  band: BloomBand | null;
  /** Median NDCI over the water pixels, or null when no band is shown. */
  ndci: number | null;
  scene: {
    id: string;
    date: string;
    ageDays: number;
    cloudPct: number | null;
    tileId: string | null;
    stacItemUrl: string;
    /** Full pass timestamp, when the reader has it. */
    datetime?: string | null;
    /** STAC collection, when the reader has it. */
    collection?: string | null;
  } | null;
  trend: {
    direction: "rising" | "falling" | "flat" | "unknown";
    delta: number | null;
    previousNdci: number | null;
    previousDate: string | null;
    previousAgeDays: number | null;
    gapDays: number | null;
  };
  windowKm: number;
  /** 20 m sampled pixels whose JRC mask pixel is water. */
  waterPixels: number;
  /** 20 m sampled pixels with finite B04, B05 and B08. */
  validPixels: number;
  /** Water pixels that produced a finite NDCI. */
  observedPixels: number;
  lastClearScene: { date: string; ageDays: number; cloudPct: number | null } | null;
  thresholds: { low: number; moderate: number; high: number };
  draft: true;
  summary: string;
  safety: string;
  notes: string[];
}

/**
 * BLOOM HISTORY for one body of water: every dated scene read, the counts that
 * follow from them, and a probability only when the sample is big enough. The
 * counts and the line are computed in lib/bloom-history-stats.ts; a model never
 * writes or changes a number here.
 */
export interface BloomHistoryMonth {
  /** YYYY-MM */
  month: string;
  status: "measured" | "no-scene" | "no-water-pixels" | "incomplete";
  date: string | null;
  ndci: number | null;
  cloudPct: number | null;
  error: string | null;
}

export interface BloomHistorySection {
  status: "measured" | "thin" | "not-water" | "incomplete";
  waterName: string | null;
  waterKind: string | null;
  /** True when the point is water with no OSM water-body name (open sea). */
  openSea: boolean;
  /** Months the archive was asked for. */
  windowMonths: number;
  period: { from: string; to: string };
  monthsTried: number;
  /** Month windows that returned a scene and were read. */
  scenesTried: number;
  clearScenes: number;
  elevatedScenes: number;
  elevatedShare: number | null;
  medianNdci: number | null;
  maxNdci: number | null;
  strongest: { label: string; kind: "month" | "season"; meanNdci: number; scenes: number } | null;
  lastElevated: { date: string; ndci: number } | null;
  probability: { text: string; oneIn: number | null } | null;
  summary: string;
  safety: string;
  thresholds: { low: number; moderate: number; high: number };
  cachedAt: string | null;
  fromCache: boolean;
  readout: PredictionReadout;
  notes: string[];
  months: BloomHistoryMonth[];
}

/**
 * The short written readout. `source: "groq"` means a model wrote the words;
 * `"template"` means the deterministic text was used because AI mode is off, no
 * key was set, the hourly limit was hit, or the call failed. `cause` says which.
 * The numbers beside it are always computed in code.
 */
export interface PredictionReadout {
  text: string;
  source: "groq" | "template";
  model: string | null;
  cause?: "ai-off" | "no-key" | "call-failed" | "rate-limited" | null;
}

export interface Prediction {
  ok: true;
  point: { lat: number; lon: number; checkedAt: string; label: string | null };
  water: WaterSection;
  /** Photosynthetically active radiation used for the light term. Modelled, never UV. */
  par: {
    valueWm2: number | null;
    valueUmol: number | null;
    peakWm2: number | null;
    state: "modelled" | "missing";
    method: "nasa-power" | "shortwave-fraction" | "none";
    source: string;
    url: string | null;
    observedAt: string | null;
    note: string;
  };
  habitat: HabitatScore;
  inputs: HabitatInput[];
  missing: MissingInput[];
  prior: PriorSection | null;
  taxa: TaxaSection;
  /** Modelled bloom density band and algal kind. Computed in code, never by Groq. */
  density: DensityReadout;
  notes: string[];
  methodology: { version: string; weights: { key: string; label: string; weight: number }[]; docUrl: string };
  /** Absent when the caller asked for text=0. Never contains a score of its own. */
  readout?: PredictionReadout | null;
}

export interface PredictionError {
  ok: false;
  error: string;
  point: { lat: number; lon: number };
  checks?: WaterCheck[];
}

/**
 * One keyless science source read for a click. The fields match WaterCheck on
 * purpose: a reader sees the same id, label, status, detail, source and url
 * shape. `elapsedMs` is the measured time the source took to answer.
 */
export type SourceStatus = "read" | "no-value" | "not-read" | "failed";

export interface SourceCheck {
  id: "chla" | "gebco" | "inat";
  label: string;
  status: SourceStatus;
  detail: string;
  observedAt: string | null;
  source: string;
  url: string | null;
  elapsedMs: number;
}

export interface SourceSection {
  point: { lat: number; lon: number };
  checkedAt: string;
  checks: SourceCheck[];
  summary: string;
  note: string;
}

export interface ResolvedTaxon {
  query: string;
  status: "profiled" | "catalogue-only" | "unresolvable";
  match: {
    scientificName: string | null;
    canonicalName: string | null;
    rank: string | null;
    key: number | null;
    kingdom: string | null;
    phylum: string | null;
    confidence: number | null;
    note: string | null;
    url: string | null;
  } | null;
  message: string;
}
