/**
 * The empirical prior: cached occurrence clusters, weighted by distance.
 *
 * The index is built at build time by scripts/fetch-occurrences.mjs and shipped
 * as data/occurrence-clusters.json: 476 clusters of GBIF/OBIS records for the
 * target genera, each with a per-genus count and a generation date. The prior
 * reads the cleaned per-genus counts (duplicate taxon-cell-day rows,
 * genus-or-higher records and bad coordinates removed by
 * lib/occurrence-quality.ts), not the raw harvest that the map dots show. A click
 * does not call GBIF at all — it reads this file, so ranking stays inside the
 * time budget and the same point always gives the same answer.
 *
 * Records measure sampling effort as much as abundance. Every consumer of this
 * module has to say so, and this one says it in `note`.
 */
import { EVIDENCE, EVIDENCE_META } from "@/lib/evidence";
import { haversineKm } from "@/lib/geo";
import type { PriorSection } from "./types";

export const PRIOR_RADII_KM = [25, 100, 250] as const;

export interface PriorTaxon {
  targetKey: string;
  records: number;
  nearestKm: number | null;
}

export interface PriorResult {
  section: PriorSection;
  byTarget: Record<string, PriorTaxon>;
  total: number;
}

export function priorFor(lat: number, lon: number, names: Record<string, string>): PriorResult {
  const byTarget: Record<string, PriorTaxon> = {};
  const fraction = { within25Km: 0, within100Km: 0, within250Km: 0 };
  let total = 0;

  for (const cluster of EVIDENCE) {
    const distanceKm = haversineKm(lat, lon, cluster.lat, cluster.lon);
    if (distanceKm > 250) continue;
    fraction.within250Km += 1;
    if (distanceKm <= 100) fraction.within100Km += 1;
    if (distanceKm <= 25) fraction.within25Km += 1;

    for (const [targetKey, records] of Object.entries(cluster.quality?.genusCounts ?? cluster.genera ?? {})) {
      if (!records) continue;
      const entry = byTarget[targetKey] ?? { targetKey, records: 0, nearestKm: null };
      entry.records += records;
      entry.nearestKm = entry.nearestKm == null ? distanceKm : Math.min(entry.nearestKm, distanceKm);
      byTarget[targetKey] = entry;
      total += records;
    }
  }

  const taxa = Object.values(byTarget)
    .sort((a, b) => b.records - a.records)
    .map((entry) => ({
      name: names[entry.targetKey] ?? entry.targetKey,
      records: entry.records,
      nearestKm: entry.nearestKm == null ? null : Number(entry.nearestKm.toFixed(1)),
    }));

  return {
    byTarget,
    total,
    section: {
      radiusKm: 250,
      totalRecords: total,
      taxa,
      clusters: EVIDENCE.length,
      generatedAt: EVIDENCE_META.generatedAt,
      source: "GBIF and OBIS occurrence records, clustered at build time (data/occurrence-clusters.json)",
      fraction,
      note: `The prior reads ${EVIDENCE.length} cached clusters globally and counts the cleaned target-genus records inside 25, 100 and 250 km. Cleaning removes duplicate taxon-cell-day rows, genus-or-higher records and records with coordinate problems, so these numbers are lower than the raw harvest counts on the map dots. It is a sampling-effort map, not an abundance map, and it covers the ten genera in lib/genera.ts — a genus with no cleaned record has no prior here, which is shown as a gap rather than scored as zero.`,
    },
  };
}
