import type { SamplingEffort } from "./occurrence-quality";

export type SiteKind = "data" | "editorial" | "community";

/**
 * Cleaned occurrence evidence for a site or cluster: the cell and its eight
 * neighbours, after duplicate, coordinate and coarse-rank removal.
 * `rawRecords` is the uncleaned count in the same window, kept for display.
 */
export type OccurrenceQuality = SamplingEffort & {
  rawRecords: number;
  /** Cleaned records of each genus assigned to this cluster, when the build supplies it. */
  genusCounts?: Record<string, number>;
};

export type WaterType =
  | "marine"
  | "brackish"
  | "hypersaline"
  | "alkaline"
  | "freshwater"
  | "hot spring"
  | "meltwater"
  | "unknown";

/**
 * How a value reached the score.
 * measured  — an instrument or an observation says so.
 * modelled  — a published model produces it (PAR, sea-surface temperature).
 * inferred  — derived from mapped context, not a measurement of this variable.
 * proxy     — a stand-in for a variable nobody measured.
 * missing   — there is no value, and nothing was invented to replace it.
 */
export type EvidenceKind = "measured" | "modelled" | "inferred" | "proxy" | "missing";

export interface SourceRef {
  label: string;
  url: string;
}

/** The editable content of a site. Revisions store a full snapshot of this. */
export interface SitePayload {
  name: string;
  kind: SiteKind;
  lat: number;
  lon: number;
  radiusKm?: number | null;
  habitat?: string | null;
  description?: string | null;
  waterType?: WaterType | string | null;
  country?: string | null;
  region?: string | null;
  genera?: Record<string, number>;
  records?: number;
  recordSources?: Record<string, number>;
  datasetCount?: number;
  /** Cleaned, effort-corrected evidence from lib/occurrence-quality.ts. */
  quality?: OccurrenceQuality | null;
  firstYear?: number | null;
  latestYear?: number | null;
  observedSalinityPsu?: number | null;
  salinityObs?: number;
  observedTempC?: number | null;
  tempObs?: number;
  salinityMinPsu?: number | null;
  salinityMaxPsu?: number | null;
  salinityTypicalPsu?: number | null;
  salinityBasis?: string | null;
  tempMinC?: number | null;
  tempMaxC?: number | null;
  phMin?: number | null;
  phMax?: number | null;
  sources?: SourceRef[];
  links?: SourceRef[];
  photos?: string[];
  speciesObserved?: string | null;
  editorialNote?: string | null;
  editor?: string | null;
  seedKey?: string | null;
  unreviewed?: boolean;
  /** True when a public edit is live but still waiting for a moderator. */
  reviewPending?: boolean;
  reviewPendingRevision?: number | null;
  reviewPendingAt?: string | null;
}

export interface SiteListItem {
  slug: string;
  name: string;
  kind: SiteKind;
  lat: number;
  lon: number;
  records: number;
  waterType: string;
  habitat: string | null;
  primaryGenus: string | null;
  confidence: { model: number; community: number; overall: number };
  unreviewed: boolean;
}

export interface ConfidencePart {
  key: string;
  label: string;
  weight: number;
  value: number;
  contribution: number;
  detail: string;
}

export interface Confidence {
  model: number;
  community: number;
  overall: number;
  modelParts: ConfidencePart[];
  communityParts: ConfidencePart[];
  capNote: string | null;
}

export interface RatingSummary {
  raters: number;
  plausibilityMean: number | null;
  strainMean: number | null;
  agreement: number | null;
  dispersion: number | null;
}

export interface Site extends SitePayload {
  slug: string;
  status: "published" | "hidden";
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  currentRevision: number;
  revisionCount: number;
  confidence: Confidence;
  ratings: RatingSummary;
  id: string;
}

export interface EnvironmentCurrent {
  airTempC: number | null;
  waterTempC: number | null;
  waveHeightM: number | null;
  windKph: number | null;
  windDirDeg: number | null;
  precipMm: number | null;
  humidityPct: number | null;
  cloudPct: number | null;
  /** Weather reading only. It is never used as the light input for algae. */
  uvIndex: number | null;
  shortwaveWm2: number | null;
  pressureHpa: number | null;
}

export interface EnvironmentSnapshot {
  lat: number;
  lon: number;
  fetchedAt: string;
  observedAt: string | null;
  /** Seconds east of UTC used by Open-Meteo for observedAt. */
  utcOffsetSeconds: number | null;
  timezone: string | null;
  timezoneAbbr: string | null;
  current: EnvironmentCurrent;
  today: {
    sunrise: string | null;
    sunset: string | null;
    daylightHours: number | null;
    /** Weather reading only. It is never used as the light input for algae. */
    uvMax: number | null;
    tMaxC: number | null;
    tMinC: number | null;
    precipSumMm: number | null;
    sunshineHours: number | null;
  } | null;
  history: {
    time: string[];
    airTempC: (number | null)[];
    waterTempC: (number | null)[];
  } | null;
  riverDischargeM3s: number | null;
  marineAvailable: boolean;
  sources: SourceRef[];
  notes: string[];
}

export interface ScorePart {
  key: string;
  label: string;
  weight: number;
  share: number;
  raw: string;
  sub: number;
  contribution: number;
  evidence: EvidenceKind;
  note: string;
}

export interface ScoreLane {
  key: "location" | "strain";
  label: string;
  weight: number;
  score: number;
  parts: ScorePart[];
}

/** One row of the provenance table: what the number is, where it came from, and how much it counts. */
export interface ProvenanceRow {
  variable: string;
  value: string;
  unit: string;
  source: string;
  state: EvidenceKind;
  /** ISO time of the observation, fetch or record date; null when the source gives none. */
  timestamp: string | null;
  /** Points this variable carries in the 0–100 weighted index. 0 = reported, not scored. */
  weight: number;
  note: string;
}

/**
 * One of the three numbers shown beside each other. They are never multiplied
 * into a single headline: a perfect habitat can have no records, and a
 * well-sampled place can be poor right now.
 */
export interface SuitabilityIndex {
  key: "environment" | "occurrence" | "confidence";
  label: string;
  /** 0–10 for environment and occurrence; 0–100 for confidence. */
  index: number | null;
  scale: 10 | 100;
  /** Short statement of what the number means, including what it is not. */
  note: string;
  parts: { label: string; value: string; state: EvidenceKind }[];
}

export interface SuitabilitySplit {
  environment: SuitabilityIndex;
  occurrence: SuitabilityIndex;
  confidence: SuitabilityIndex;
}

export interface StrainCandidate {
  genusId: string;
  label: string;
  score: number;
  band: "strong" | "possible" | "unlikely";
  reasons: string[];
  niche: {
    salinity: [number, number];
    temp: [number, number];
    ph: [number, number];
  };
}

export interface RiskItem {
  key: string;
  title: string;
  severity: "low" | "moderate" | "high";
  detail: string;
  basis: string;
}

export interface AssessmentResponse {
  assessment: Assessment;
  site: Site | null;
  environment: EnvironmentSnapshot | null;
  environmentError: string | null;
}

export interface Assessment {
  lat: number;
  lon: number;
  /**
   * The Exploratory Habitat Suitability Index: a weighted heuristic on a 0–10
   * scale. It is not a probability and no percentage should be read from it.
   */
  score: number;
  indexLabel: string;
  indexNote: string;
  verdict: string;
  summary: string;
  location: ScoreLane;
  strain: ScoreLane;
  /** The three numbers that must be read beside the index. */
  suitability: SuitabilitySplit;
  provenance: ProvenanceRow[];
  candidates: StrainCandidate[];
  risks: RiskItem[];
  caveats: string[];
  evidenceConfidence: Confidence;
  evidence: {
    distanceKm: number | null;
    /** Records kept by the cleaner, not the raw count. */
    records: number;
    /** Raw records in the same cell window, before cleaning. */
    rawRecords: number;
    duplicatesRemoved: number;
    datasets: number;
    genera: number;
    latestYear: number | null;
    label: string;
    /** Sampling effort behind the occurrence evidence, or null when unavailable. */
    effort: SamplingEffort | null;
  } | null;
  /** PAR used for the light term, or the missing reading that replaced it. */
  par: {
    valueWm2: number | null;
    valueUmol: number | null;
    peakWm2: number | null;
    state: EvidenceKind;
    method: string;
    source: string;
    observedAt: string | null;
    note: string;
  };
  inputs: {
    salinityPsu: number | null;
    salinitySource: string;
    temperatureC: number | null;
    temperatureSource: string;
    /** Always null: no pH dataset is connected, so pH is not scored. */
    ph: number | null;
    phSource: string;
    elevationM: number | null;
    waterType: string;
  };
  methodologyVersion: string;
  narrative: string | null;
}

export interface RevisionSummary {
  revision: number;
  editor: string;
  summary: string | null;
  createdAt: string;
  status: string;
}
