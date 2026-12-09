/**
 * "Microalgae from other cultures": the same genus, recorded in other countries.
 *
 * The source is the committed GBIF + OBIS cluster index (data/occurrence-clusters.json),
 * not a new lookup. Each entry names the country, the record source and the
 * latest year the data has. A country with no record is not invented; the
 * caller gets an empty list and says so.
 *
 * This file has no imports so the unit test can run it directly with Node.
 */

export interface CultureCluster {
  lat: number;
  lon: number;
  country: string | null;
  region: string | null;
  genera: Record<string, number>;
  sources: Record<string, number>;
  latestYear: number | null;
  earliestYear: number | null;
  records: number;
}

export interface CultureRecord {
  country: string;
  region: string | null;
  /** "GBIF", "OBIS" or "GBIF + OBIS". */
  source: string;
  /** Latest year in that cluster's records, or null when none is stored. */
  latestYear: number | null;
  earliestYear: number | null;
  /** Records of this genus in that cluster. */
  records: number;
}

export interface OtherCultures {
  /** The genus the clicked cluster is mostly made of. */
  genus: string;
  /** Every country with at least one record of it, in the index. */
  countries: string[];
  entries: CultureRecord[];
  /** Number of matching cluster records before the display limit. */
  total: number;
  /** True when the origin itself has no country, so no comparison is possible. */
  originUnknown: boolean;
}

function dominantGenus(genera: Record<string, number>): string | null {
  let best: string | null = null;
  let count = -1;
  for (const [genus, value] of Object.entries(genera)) {
    if (value > count) {
      best = genus;
      count = value;
    }
  }
  return best;
}

function sourceLabel(sources: Record<string, number>): string {
  const keys = Object.keys(sources).sort();
  return keys.length ? keys.join(" + ") : "record source not stored";
}

/**
 * All clusters in every other country that hold this genus. Sorted by the
 * number of records, then by country name, so the strongest comparison is first.
 */
export function otherCountryRecords(origin: CultureCluster, clusters: CultureCluster[], limit = 12): OtherCultures {
  const genus = dominantGenus(origin.genera);
  if (!genus) {
    return { genus: "", countries: [], entries: [], total: 0, originUnknown: false };
  }
  if (!origin.country) {
    return { genus, countries: [], entries: [], total: 0, originUnknown: true };
  }

  const entries: CultureRecord[] = [];
  for (const cluster of clusters) {
    if (cluster === origin) continue;
    if (!cluster.country || cluster.country === origin.country) continue;
    const records = cluster.genera[genus];
    if (records == null || records <= 0) continue;
    entries.push({
      country: cluster.country,
      region: cluster.region,
      source: sourceLabel(cluster.sources),
      latestYear: cluster.latestYear,
      earliestYear: cluster.earliestYear,
      records,
    });
  }

  entries.sort((a, b) => b.records - a.records || a.country.localeCompare(b.country));
  const countries = Array.from(new Set(entries.map((entry) => entry.country))).sort();
  return {
    genus,
    countries,
    entries: entries.slice(0, Math.max(1, limit)),
    total: entries.length,
    originUnknown: false,
  };
}
