#!/usr/bin/env node
/**
 * Derives the map/seed dataset from the raw GBIF+OBIS harvest.
 *
 *   data/gbif-raw-occurrences.json  (input, from fetch-occurrences.mjs)
 *   data/editorial-sites.json       (input, hand-curated with citations)
 *   data/occurrence-clusters.json   (output: compact evidence index for the finder)
 *   data/sites.json                 (output: seeded map sites + editorial sites)
 *
 * Nothing here invents occurrences. Cluster geometry, record counts, dataset
 * counts and years are all direct aggregates of the harvest.
 */
import { readFile, writeFile } from "node:fs/promises";
import { cleanOccurrences, countInWindow, effortAround } from "../lib/occurrence-quality.ts";

const CLUSTER_KM = 55;
const MAP_SITE_MIN_RECORDS = 4;

const CLUSTER_LABEL = {
  arthrospira: "Arthrospira / Spirulina",
  chlorella: "Chlorella",
  nannochloropsis: "Nannochloropsis",
  dunaliella: "Dunaliella",
  haematococcus: "Haematococcus",
  porphyridium: "Porphyridium",
  tetraselmis: "Tetraselmis",
  tisochrysis: "Tisochrysis / Isochrysis",
  botryococcus: "Botryococcus",
  scenedesmus: "Scenedesmus",
};

function haversineKm(aLat, aLon, bLat, bLon) {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

const slugify = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 70);

function shortHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 5);
}

const topEntry = (counts) => {
  let best = null;
  for (const [k, v] of Object.entries(counts || {})) if (!best || v > best[1]) best = [k, v];
  return best;
};

const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)] * 10) / 10;
};

/** Reject station codes and over-long locality strings as place names. */
function cleanRegion(region) {
  if (!region || typeof region !== "string") return null;
  const r = region.trim();
  if (r.length < 3 || r.length > 34) return null;
  if (/\d{2,}/.test(r)) return null;
  if (/(surface|station|point|transect|_bio|station)/i.test(r)) return null;
  if (!/[a-zA-Z]/.test(r)) return null;
  return r.replace(/\s+/g, " ");
}

const COUNTRY_FIX = {
  "United States of America": "United States",
  "United Kingdom of Great Britain and Northern Ireland": "United Kingdom",
  "Russian Federation": "Russia",
  "Korea (the Republic of)": "South Korea",
  "Viet Nam": "Vietnam",
  "Iran (Islamic Republic of)": "Iran",
};
const fixCountry = (c) => COUNTRY_FIX[c] ?? c;

/** Water type from measured salinity first, then the dominant genus' known habitat. */
const FRESHWATER_GENERA = new Set(["chlorella", "haematococcus", "botryococcus", "scenedesmus"]);
const MARINE_GENERA = new Set(["nannochloropsis", "tisochrysis", "porphyridium", "tetraselmis", "dunaliella"]);
function inferWaterType(c, primaryGenus) {
  if (c.salinityPsu != null) {
    if (c.salinityPsu >= 70) return "hypersaline";
    if (c.salinityPsu >= 27) return "marine";
    if (c.salinityPsu >= 5) return "brackish";
    return "freshwater";
  }
  if (c.marineShare != null && c.marineShare > 0.5) return "marine";
  if (FRESHWATER_GENERA.has(primaryGenus)) return "freshwater";
  if (MARINE_GENERA.has(primaryGenus)) return "marine";
  return "unknown";
}

const raw = JSON.parse(await readFile("data/gbif-raw-occurrences.json", "utf8"));
const editorial = JSON.parse(await readFile("data/editorial-sites.json", "utf8"));
const records = raw.records;
console.log(`Raw records: ${records.length} (generated ${raw.generatedAt})`);

// Position of each raw record, so a cleaned record can be traced back to the
// cluster it belongs to. Clustering itself still runs on the raw records.
records.forEach((record, index) => {
  record.sourceIndex = index;
});

// --- occurrence-data quality, one shared pass -------------------------------
// Every cluster and site below is scored from this cleaned set: coordinate
// problems and genus-only records removed, then one record per taxon-cell-day.
// Clustering still runs on the raw records so cluster geometry, names and site
// slugs stay stable; the cleaned effort travels beside the raw counts.
const cleaned = cleanOccurrences(records);
const qualityReport = cleaned.report;
console.log(
  `Cleaned: kept ${qualityReport.kept} of ${qualityReport.input} — ` +
    `${qualityReport.dropped.coordinate} coordinate problems, ${qualityReport.dropped.coarseRank} genus-or-higher, ` +
    `${qualityReport.dropped.duplicate} duplicates in ${qualityReport.duplicateGroups} taxon-cell-day groups`,
);

// --- greedy spatial clustering on the densest cells first -------------------
const buckets = new Map();
for (const r of records) {
  const key = `${Math.round(r.lat / 2)},${Math.round(r.lon / 2)}`;
  if (!buckets.has(key)) buckets.set(key, []);
  buckets.get(key).push(r);
}
const ordered = [...buckets.values()].sort((a, b) => b.length - a.length).flat();

const clusters = [];
for (const rec of ordered) {
  let hit = null;
  let bestD = Infinity;
  for (const c of clusters) {
    const d = haversineKm(c.lat, c.lon, rec.lat, rec.lon);
    if (d <= CLUSTER_KM && d < bestD) {
      bestD = d;
      hit = c;
    }
  }
  if (!hit) {
    clusters.push({
      lat: rec.lat,
      lon: rec.lon,
      records: 0,
      genera: {},
      members: [],
      countries: {},
      regions: {},
      datasets: {},
      bases: {},
      latestYear: null,
      earliestYear: null,
      maxDistKm: 0,
      sources: {},
      salinity: [],
      waterTemp: [],
      marineVotes: 0,
      brackishVotes: 0,
    });
    hit = clusters[clusters.length - 1];
  }
  hit.records += 1;
  hit.members.push(rec.sourceIndex);
  hit.genera[rec.genus] = (hit.genera[rec.genus] || 0) + 1;
  if (rec.country) hit.countries[rec.country] = (hit.countries[rec.country] || 0) + 1;
  const cr = cleanRegion(rec.region);
  if (cr) hit.regions[cr] = (hit.regions[cr] || 0) + 1;
  if (rec.datasetKey) hit.datasets[rec.datasetKey] = 1;
  if (rec.basis) hit.bases[rec.basis] = (hit.bases[rec.basis] || 0) + 1;
  hit.sources[rec.src] = (hit.sources[rec.src] || 0) + 1;
  if (rec.year) {
    if (hit.latestYear == null || rec.year > hit.latestYear) hit.latestYear = rec.year;
    if (hit.earliestYear == null || rec.year < hit.earliestYear) hit.earliestYear = rec.year;
  }
  if (typeof rec.salinity === "number" && Number.isFinite(rec.salinity)) hit.salinity.push(rec.salinity);
  if (typeof rec.waterTemp === "number" && Number.isFinite(rec.waterTemp)) hit.waterTemp.push(rec.waterTemp);
  if (rec.marine === true) hit.marineVotes += 1;
  if (rec.brackish === true) hit.brackishVotes += 1;
  const d = haversineKm(hit.lat, hit.lon, rec.lat, rec.lon);
  if (d > hit.maxDistKm) hit.maxDistKm = d;
  hit.lat += (rec.lat - hit.lat) / hit.records;
  hit.lon += (rec.lon - hit.lon) / hit.records;
}

const evidence = clusters
  .filter((c) => c.records >= 2)
  .map((c) => {
    const country = topEntry(c.countries)?.[0] ?? null;
    const region = topEntry(c.regions)?.[0] ?? null;
    const genusCounts = Object.fromEntries(Object.entries(c.genera).sort((a, b) => b[1] - a[1]));
    const primaryGenus = Object.keys(genusCounts)[0];
    const datasetIds = Object.keys(c.datasets);
    // Cleaned records that belong to this cluster. Each raw record sits in one
    // cluster, so summing these per-genus counts across nearby clusters does not
    // count a record twice; the raw `genera` map stays for the map dots.
    const members = new Set(c.members);
    const cleanedGenus = {};
    for (const record of cleaned.records) {
      if (!members.has(record.index)) continue;
      cleanedGenus[record.genus] = (cleanedGenus[record.genus] || 0) + 1;
    }
    const cleanedGenusCounts = Object.fromEntries(Object.entries(cleanedGenus).sort((a, b) => b[1] - a[1]));
    // Effort in this cluster's cell and its eight neighbours, over cleaned records.
    const effort = effortAround(cleaned.records, c.lat, c.lon);
    return {
      lat: Math.round(c.lat * 1e4) / 1e4,
      lon: Math.round(c.lon * 1e4) / 1e4,
      records: c.records,
      quality: { ...effort, rawRecords: countInWindow(records, c.lat, c.lon), genusCounts: cleanedGenusCounts },
      radiusKm: Math.max(1, Math.round(c.maxDistKm)),
      genera: genusCounts,
      primaryGenus,
      country,
      region,
      datasetCount: datasetIds.length,
      datasetIds: datasetIds.slice(0, 4),
      sources: c.sources,
      latestYear: c.latestYear,
      earliestYear: c.earliestYear,
      salinityPsu: median(c.salinity),
      salinityObs: c.salinity.length,
      waterTempC: median(c.waterTemp),
      waterTempObs: c.waterTemp.length,
      marineShare: c.records ? c.marineVotes / c.records : null,
      brackishShare: c.records ? c.brackishVotes / c.records : null,
      kind: "data",
    };
  })
  .sort((a, b) => b.records - a.records);

await writeFile(
  "data/occurrence-clusters.json",
  JSON.stringify(
    { generatedAt: new Date().toISOString(), clusterRadiusKm: CLUSTER_KM, count: evidence.length, quality: qualityReport, clusters: evidence },
    null,
    0,
  ),
);
console.log(`Evidence clusters: ${evidence.length}`);

// --- named map sites --------------------------------------------------------
const usedNames = new Set();
const sites = evidence
  .filter((c) => c.records >= MAP_SITE_MIN_RECORDS)
  .map((c) => {
    const genusLabel = CLUSTER_LABEL[c.primaryGenus] ?? c.primaryGenus;
    const country = fixCountry(c.country);
    const place = c.region && c.region !== country ? (country ? `${c.region}, ${country}` : c.region) : country;
    let name = place ? `${place} · ${genusLabel}` : genusLabel;
    if (usedNames.has(name)) name = `${name} (${c.lat.toFixed(2)}, ${c.lon.toFixed(2)})`;
    usedNames.add(name);

    const topGenera = Object.entries(c.genera).slice(0, 4);
    const genusList = topGenera.map(([g, n]) => `${CLUSTER_LABEL[g] ?? g} (${n})`).join(", ");
    const sourceLinks = [];
    if (c.sources.GBIF) {
      sourceLinks.push({
        label: `GBIF occurrence search (${c.sources.GBIF} records)`,
        url: `https://www.gbif.org/occurrence/search?has_coordinate=true&has_geospatial_issue=false&q=${encodeURIComponent(genusLabel.split(" / ")[0])}&latitude=${c.lat.toFixed(2)}&longitude=${c.lon.toFixed(2)}&radius=60`,
      });
    }
    if (c.sources.OBIS) {
      sourceLinks.push({
        label: `OBIS occurrence search (${c.sources.OBIS} records)`,
        url: `https://obis.org/explore/#/map?taxonname=${encodeURIComponent(genusLabel.split(" / ")[0])}&latitude=${c.lat.toFixed(2)}&longitude=${c.lon.toFixed(2)}&zoom=6`,
      });
    }

    const waterType = inferWaterType(c, c.primaryGenus);

    return {
      slug: `${slugify(name)}-${shortHash(`${c.lat.toFixed(3)},${c.lon.toFixed(3)}`)}`,
      name,
      kind: "data",
      lat: c.lat,
      lon: c.lon,
      radiusKm: c.radiusKm,
      habitat: `${genusLabel} recorded in ${c.datasetCount} dataset${c.datasetCount === 1 ? "" : "s"} over ${c.radiusKm} km${c.latestYear ? `, most recently ${c.latestYear}` : ""}`,
      waterType,
      genera: c.genera,
      records: c.records,
      recordSources: c.sources,
      datasetCount: c.datasetCount,
      // The per-genus cleaned counts are read from the cluster index only, so a
      // site copy would ship kilobytes nobody reads.
      quality: { ...c.quality, genusCounts: undefined },
      firstYear: c.earliestYear,
      latestYear: c.latestYear,
      observedSalinityPsu: c.salinityPsu,
      salinityObs: c.salinityObs,
      observedTempC: c.waterTempC,
      tempObs: c.waterTempObs,
      country,
      region: c.region,
      sources: sourceLinks,
      editor: "GBIF + OBIS harvest",
      seedKey: `cluster-${c.lat.toFixed(3)},${c.lon.toFixed(3)}`,
      description: `Spatial cluster of ${c.records} georeferenced ${c.records === 1 ? "record" : "records"} within about ${c.radiusKm} km, dominated by ${genusList}. Aggregated by PhycoLens from GBIF and OBIS; the cluster centre is not a single sampling station.`,
    };
  });

for (const e of editorial) {
  sites.push({
    ...e,
    seedKey: `editorial-${e.slug}`,
    genera: e.genera ?? {},
    recordSources: {},
    datasetCount: 0,
    records: 0,
  });
}

await writeFile("data/sites.json", JSON.stringify({ generatedAt: new Date().toISOString(), count: sites.length, sites }, null, 0));
console.log(`Map sites written: ${sites.length} (${sites.filter((s) => s.kind === "data").length} data-derived, ${sites.filter((s) => s.kind === "editorial").length} editorial)`);
console.log(`Top: ${sites.slice(0, 5).map((s) => `${s.name} [${s.records}]`).join(" | ")}`);
