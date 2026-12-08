export type SiteKind = "data" | "editorial" | "community";

export type WaterType =
  | "marine"
  | "brackish"
  | "hypersaline"
  | "alkaline"
  | "freshwater"
  | "hot spring"
  | "meltwater"
  | "unknown";

export type EvidenceKind = "measured" | "inferred" | "proxy" | "missing";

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
  uvIndex: number | null;
  shortwaveWm2: number | null;
  pressureHpa: number | null;
}

export interface EnvironmentSnapshot {
  lat: number;
  lon: number;
  fetchedAt: string;
  observedAt: string | null;
  timezone: string | null;
  timezoneAbbr: string | null;
  current: EnvironmentCurrent;
  today: {
    sunrise: string | null;
    sunset: string | null;
    daylightHours: number | null;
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
  score: number;
  verdict: string;
  summary: string;
  location: ScoreLane;
  strain: ScoreLane;
  candidates: StrainCandidate[];
  risks: RiskItem[];
  caveats: string[];
  evidenceConfidence: Confidence;
  evidence: {
    distanceKm: number | null;
    records: number;
    datasets: number;
    genera: number;
    latestYear: number | null;
    label: string;
  } | null;
  inputs: {
    salinityPsu: number | null;
    salinitySource: string;
    temperatureC: number | null;
    temperatureSource: string;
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
