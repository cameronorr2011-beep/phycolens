import clusterFile from "@/data/occurrence-clusters.json";
import { haversineKm } from "./geo";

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
}

const file = clusterFile as unknown as {
  generatedAt: string;
  clusterRadiusKm: number;
  count: number;
  clusters: EvidenceCluster[];
};

export const EVIDENCE: EvidenceCluster[] = file.clusters;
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
