import clusterFile from "@/data/occurrence-clusters.json";
import { haversineKm } from "./geo";
import type { SamplingEffort } from "./occurrence-quality";

/**
 * Cleaned effort for a cluster: the cell and its eight neighbours, after
 * duplicate, genus-only and bad-coordinate records were removed. `rawRecords`
 * is the uncleaned count in the same window.
 */
export type ClusterQuality = SamplingEffort & {
  rawRecords: number;
  /** Cleaned records of each genus assigned to this cluster (no window, no double count). */
  genusCounts?: Record<string, number>;
};

export interface EvidenceCluster {
  lat: number;
  lon: number;
  records: number;
  radiusKm: number;
  genera: Record<string, number>;
  primaryGenus: string;
  country: string | null;
  region: string | null;
  datasetCount: number;
  datasetIds: string[];
  sources: Record<string, number>;
  latestYear: number | null;
  earliestYear: number | null;
  salinityPsu: number | null;
  salinityObs: number;
  waterTempC: number | null;
  waterTempObs: number;
  marineShare: number | null;
  brackishShare: number | null;
  kind: "data";
  /** Present on clusters rebuilt after the cleaning pass; older files lack it. */
  quality?: ClusterQuality | null;
}

/** Whole-harvest cleaning totals, written by scripts/build-sites.mjs. */
export interface EvidenceQualityMeta {
  input: number;
  kept: number;
  dropped: { coordinate: number; coarseRank: number; duplicate: number };
  duplicateGroups: number;
  cells: number;
  datasets: number;
  genera: number;
  method: string;
}

const file = clusterFile as unknown as {
  generatedAt: string;
  clusterRadiusKm: number;
  count: number;
  clusters: EvidenceCluster[];
  quality?: EvidenceQualityMeta | null;
};

export const EVIDENCE: EvidenceCluster[] = file.clusters;
export const EVIDENCE_QUALITY: EvidenceQualityMeta | null = file.quality ?? null;
export const EVIDENCE_META = {
  generatedAt: file.generatedAt,
  clusterRadiusKm: file.clusterRadiusKm,
  count: file.count,
  totalRecords: EVIDENCE.reduce((s, c) => s + c.records, 0),
};

/** Nearest recorded cluster, bounded by `maxKm` so far-away data is not implied. */
export function nearestEvidence(
  lat: number,
  lon: number,
  maxKm = 300,
): { cluster: EvidenceCluster; distanceKm: number } | null {
  let best: { cluster: EvidenceCluster; distanceKm: number } | null = null;
  for (const cluster of EVIDENCE) {
    const d = haversineKm(lat, lon, cluster.lat, cluster.lon);
    if (d > maxKm) continue;
    if (!best || d < best.distanceKm) best = { cluster, distanceKm: d };
  }
  return best;
}

/** All clusters within `maxKm`, for counting evidence around a point. */
export function evidenceWithin(lat: number, lon: number, maxKm: number): { cluster: EvidenceCluster; distanceKm: number }[] {
  const out: { cluster: EvidenceCluster; distanceKm: number }[] = [];
  for (const cluster of EVIDENCE) {
    const d = haversineKm(lat, lon, cluster.lat, cluster.lon);
    if (d <= maxKm) out.push({ cluster, distanceKm: d });
  }
  return out.sort((a, b) => a.distanceKm - b.distanceKm);
}
