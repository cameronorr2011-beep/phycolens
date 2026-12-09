/**
 * Shared types for the water data layer.
 *
 * Design rule for this whole folder: a number is never returned without the
 * source it came from and the date it describes. Every observation below
 * carries its own `Provenance`, and the layer-level sources are listed in
 * `docs/water.md` with resolution, date range, licence and caps.
 */

export interface BBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Provenance for one value. `datasetDate` is the date the data describes;
 * `retrievedAt` is when we asked for it. They are not the same thing. */
export interface Provenance {
  source: string;
  sourceUrl: string;
  licence: string;
  /** ISO date/time range the dataset covers, e.g. "1984-03-01/2020-12-31". */
  dateRange: string | null;
  /** The moment the value describes (scene acquisition, epoch end, ...). */
  datasetDate: string | null;
  /** When our worker fetched it. */
  retrievedAt: string;
}

/** Classes that the underlying vector tiles actually publish. We do not
 * upgrade an OSM `lake` into a `reservoir`; `reservoir` only appears when the
 * tile source itself says so. */
export type WaterClass =
  | "ocean"
  | "lake"
  | "river"
  | "pond"
  | "reservoir"
  | "canal"
  | "stream"
  | "ditch"
  | "drain"
  | "unknown";

/** JRC Global Surface Water class. `ephemeral` is derived (see jrc.ts), not a
 * band in the dataset. */
export type SeasonClass = "permanent" | "seasonal" | "ephemeral" | "none";

export interface JrcObservation {
  /** Months of water in the JRC seasonality year (1–12), or 0 when the pixel
   * was never water in that year. */
  monthsOfWater: number;
  /** Percentage of the 1984–2020 record the pixel was water (0–100). */
  occurrencePct: number;
  /** Derived class, with the rule documented in docs/water.md. */
  seasonClass: SeasonClass;
  /** Window actually sampled, in pixels and metres, so a reader can judge it. */
  sample: { pixels: number; metres: number };
  yearRange: string;
  provenance: Provenance;
}

export type CurrentStatus = "holding-water" | "dry" | "unknown";

export interface CurrentObservation {
  status: CurrentStatus;
  /** Why the status is what it is, in words a reader can check. */
  reason: string;
  /** Share of usable pixels classified as water by NDWI (0–1). */
  waterShare: number | null;
  /** Share of the same window that the Sentinel-2 scene class layer (SCL)
   * labels as water (class 6), used as an independent cross-check. */
  sclWaterShare: number | null;
  ndwiMean: number | null;
  usablePixels: number;
  sceneId: string;
  collection: string;
  /** Scene acquisition date, ISO-8601. */
  acquiredAt: string;
  cloudCoverPct: number | null;
  provenance: Provenance;
}

export interface WaterBody {
  /** Stable key: tile layer + OSM id where the source publishes one. */
  id: string;
  name: string | null;
  waterClass: WaterClass;
  /** OSM `intermittent` flag — OSM's own seasonal/occasional marker. */
  intermittent: boolean;
  bbox: BBox;
  centroid: { lat: number; lon: number };
  /** Approximate geodesic area in km². Null for line water (rivers/canals). */
  areaKm2: number | null;
  /** Approximate length in km, only for line geometry from the waterway layer. */
  lengthKm: number | null;
  /** Where the body's geometry came from. */
  provenance: Provenance;
  jrc: JrcObservation | null;
  current: CurrentObservation | null;
  /** Set when a source could not answer for this body, and why. */
  notes: string[];
}

export interface CapReport {
  hit: boolean;
  kind: null | "bodies" | "tiles" | "enrichment";
  limit: number;
  returned: number;
  detail: string;
}

export interface WaterSourceSummary {
  id: string;
  name: string;
  role: string;
  resolutionM: number | null;
  dateRange: string;
  licence: string;
  url: string;
}

export interface WaterAtBBoxResult {
  bbox: BBox;
  zoom: number;
  tilesFetched: number;
  bodies: WaterBody[];
  cap: CapReport;
  /** Enrichment (JRC + Sentinel-2) applied to this many bodies. */
  enriched: number;
  sources: WaterSourceSummary[];
  /** Point probe at the bbox centre, used only when no OSM body exists there. */
  centerProbe?: {
    centroid: { lat: number; lon: number };
    jrc: JrcObservation | null;
    current: CurrentObservation | null;
    note: string;
  };
  /** Newest usable Sentinel-2 scene used for the `current` fields. */
  currentScene: {
    id: string;
    collection: string;
    acquiredAt: string;
    cloudCoverPct: number | null;
    url: string;
  } | null;
  notes: string[];
  generatedAt: string;
}
