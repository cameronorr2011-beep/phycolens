#!/usr/bin/env node
/**
 * PhycoLens occurrence harvester.
 *
 * Pulls real, keyless occurrence records for target microalgae genera from
 * GBIF (api.gbif.org) and OBIS (api.obis.org), clusters them spatially, and
 * writes two JSON caches into ./data:
 *
 *   data/gbif-raw-occurrences.json  full trimmed record set (provenance, not bundled)
 *   data/occurrence-clusters.json   compact spatial clusters used by the app
 *   data/target-taxa.json           resolved taxon keys + GBIF total counts
 *
 * Every number the app displays as "records" comes from this file; nothing is
 * synthesised. Re-run with: npm run fetch:data
 */
import { mkdir, writeFile } from "node:fs/promises";

const OUT = "data";
const UA = "PhycoLens/0.1 (microalgae habitat research; https://orrbiologicals.com)";
const GBIF = "https://api.gbif.org/v1";
const OBIS = "https://api.obis.org/v3";
const PAGES = 2; // 2 x 300 records per taxon per source
const PAGE_SIZE = 300;
const CLUSTER_KM = 55; // greedy spatial radius for a cluster
const MIN_CLUSTER_RECORDS = 2; // keep tiny clusters in the evidence index
const MAP_SITE_MIN_RECORDS = 4; // only clusters this big become map sites

const TARGETS = [
  { key: "arthrospira", label: "Arthrospira / Spirulina", gbif: ["Arthrospira", "Spirulina"], obis: ["Arthrospira"] },
  { key: "chlorella", label: "Chlorella", gbif: ["Chlorella"], obis: ["Chlorella"] },
  { key: "nannochloropsis", label: "Nannochloropsis", gbif: ["Nannochloropsis"], obis: ["Nannochloropsis"] },
  { key: "dunaliella", label: "Dunaliella", gbif: ["Dunaliella"], obis: ["Dunaliella"] },
  { key: "haematococcus", label: "Haematococcus", gbif: ["Haematococcus"], obis: ["Haematococcus"] },
  { key: "porphyridium", label: "Porphyridium", gbif: ["Porphyridium"], obis: ["Porphyridium"] },
  { key: "tetraselmis", label: "Tetraselmis", gbif: ["Tetraselmis"], obis: ["Tetraselmis"] },
  { key: "tisochrysis", label: "Tisochrysis / Isochrysis", gbif: ["Tisochrysis", "Isochrysis"], obis: ["Isochrysis", "Tisochrysis"] },
  { key: "botryococcus", label: "Botryococcus", gbif: ["Botryococcus"], obis: ["Botryococcus"] },
  { key: "scenedesmus", label: "Scenedesmus", gbif: ["Scenedesmus"], obis: ["Scenedesmus"] },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 3) {
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
      if (res.status === 204) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.json();
    } catch (err) {
      if (attempt === tries) {
        console.warn(`  ! failed: ${err.message}`);
        return null;
      }
      await sleep(600 * attempt);
    }
  }
  return null;
}

function haversineKm(aLat, aLon, bLat, bLon) {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function slugify(s) {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 70);
}

function shortHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 5);
}

function topEntry(counts) {
  let best = null;
  for (const [k, v] of Object.entries(counts)) if (!best || v > best[1]) best = [k, v];
  return best ? best[0] : null;
}

const records = [];
const taxa = [];

/**
 * Resolve a genus name to the GBIF taxon key that actually carries records.
 * Backbone matching and plain name search both return homonyms and empty
 * synonym taxa, so every candidate is probed with a count query and the one
 * with the most georeferenced occurrences wins.
 */
async function resolveGbifGenus(name) {
  const candidates = new Map();
  const match = await getJson(`${GBIF}/species/match?name=${encodeURIComponent(name)}`);
  if (match?.usageKey) {
    candidates.set(match.usageKey, { key: match.usageKey, rank: match.rank, scientificName: match.scientificName || name });
  }
  const found = await getJson(`${GBIF}/species/search?q=${encodeURIComponent(name)}&rank=GENUS&limit=8`);
  for (const r of found?.results || []) {
    if ((r.canonicalName || r.genus || "").toLowerCase() === name.toLowerCase()) {
      candidates.set(r.key, { key: r.key, rank: r.rank, scientificName: r.canonicalName || name });
    }
  }
  let best = null;
  for (const c of candidates.values()) {
    const probe = await getJson(`${GBIF}/occurrence/search?taxonKey=${c.key}&limit=0&hasCoordinate=true&hasGeospatialIssue=false`);
    const total = probe?.count ?? 0;
    if (!best || total > best.total) best = { ...c, total };
    await sleep(150);
  }
  return best ? { usageKey: best.key, rank: best.rank, scientificName: best.scientificName, total: best.total } : null;
}

async function harvestGbif(target, name) {
  const match = await resolveGbifGenus(name);
  if (!match || !match.usageKey) {
    console.warn(`  ! no GBIF match for ${name}`);
    return null;
  }
  const facet = await getJson(
    `${GBIF}/occurrence/search?taxonKey=${match.usageKey}&limit=0&hasCoordinate=true&hasGeospatialIssue=false&occurrenceStatus=PRESENT&facet=datasetKey&facetLimit=20`,
  );
  const total = facet?.count ?? 0;
  const datasets = facet?.facets?.[0]?.counts?.length ?? 0;
  console.log(`  GBIF ${name}: usageKey=${match.usageKey} (${match.rank}) total=${total} topDatasets=${datasets}`);

  for (let page = 0; page < PAGES; page++) {
    const url =
      `${GBIF}/occurrence/search?taxonKey=${match.usageKey}` +
      `&hasCoordinate=true&hasGeospatialIssue=false&occurrenceStatus=PRESENT` +
      `&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`;
    const data = await getJson(url);
    await sleep(320);
    if (!data?.results?.length) break;
    for (const r of data.results) {
      if (typeof r.decimalLatitude !== "number" || typeof r.decimalLongitude !== "number") continue;
      records.push({
        src: "GBIF",
        genus: target.key,
        taxon: r.genus || r.scientificName?.split(" ")[0] || name,
        scientificName: r.scientificName || null,
        lat: Math.round(r.decimalLatitude * 1e5) / 1e5,
        lon: Math.round(r.decimalLongitude * 1e5) / 1e5,
        year: r.year ?? null,
        month: r.month ?? null,
        country: r.country || r.countryCode || null,
        region: r.stateProvince || r.locality || null,
        datasetKey: r.datasetKey || null,
        datasetName: r.datasetName || null,
        basis: r.basisOfRecord || null,
        recordedBy: r.recordedBy || null,
        depth: r.depth ?? null,
        url: `https://gbif.org/occurrence/${r.key}`,
        key: r.key,
      });
    }
    console.log(`    page ${page + 1}: +${data.results.length} (offset ${page * PAGE_SIZE})`);
  }
  return { name, usageKey: match.usageKey, rank: match.rank, total, datasetCount: datasets };
}

async function harvestObis(target, name) {
  // NB: the OBIS v3 field is `scientificname`; `taxonname` is silently ignored and
  // returns the whole archive (mostly fish). Always verify the returned genus.
  const url = `${OBIS}/occurrence?scientificname=${encodeURIComponent(name)}&size=${PAGE_SIZE}`;
  const data = await getJson(url);
  await sleep(320);
  if (!data?.results?.length) {
    console.log(`  OBIS ${name}: no records returned${data?.total != null ? ` (total ${data.total})` : ""}`);
    return { name, total: data?.total ?? 0, usageKey: null, rank: "genus", datasetCount: 0 };
  }
  const wanted = name.toLowerCase();
  let used = 0;
  for (const r of data.results) {
    const lat = r.decimalLatitude ?? r.lat;
    const lon = r.decimalLongitude ?? r.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;
    const genus = String(r.genus || r.scientificName || "").split(" ")[0].toLowerCase();
    if (genus !== wanted) continue; // guard against loose name matching
    const year = r.date_year ?? (r.eventDate ? Number(String(r.eventDate).slice(0, 4)) : null);
    let salinity = typeof r.sss === "number" ? r.sss : null;
    let waterTemp = typeof r.sst === "number" ? r.sst : null;
    const remarks = typeof r.occurrenceRemarks === "string" ? r.occurrenceRemarks : "";
    const sm = remarks.match(/salinity\s*(?:in\s*ppt|in\s*psu)?\s*[=:]\s*(-?\d+(?:\.\d+)?)/i);
    const tm = remarks.match(/temperature\s*(?:in\s*deg\s*c)?\s*[=:]\s*(-?\d+(?:\.\d+)?)/i);
    if (sm) salinity = Number(sm[1]);
    if (tm) waterTemp = Number(tm[1]);
    records.push({
      src: "OBIS",
      genus: target.key,
      taxon: r.genus || name,
      scientificName: r.scientificName || null,
      lat: Math.round(lat * 1e5) / 1e5,
      lon: Math.round(lon * 1e5) / 1e5,
      year: Number.isFinite(year) ? year : null,
      month: r.date_month ?? null,
      country: r.country ?? null,
      region: r.locality || r.locationID || null,
      datasetKey: r.dataset_id || null,
      datasetName: r.datasetName || null,
      basis: r.basisOfRecord || null,
      recordedBy: r.identified_by || r.recordedBy || null,
      depth: typeof r.depth === "number" ? r.depth : null,
      salinity,
      waterTemp,
      marine: typeof r.marine === "boolean" ? r.marine : null,
      brackish: typeof r.brackish === "boolean" ? r.brackish : null,
      url: r.id ? `https://obis.org/occurrence/${r.id}` : "https://obis.org",
      key: r.id,
    });
    used++;
  }
  console.log(`  OBIS ${name}: +${used} genus-matching records of ${data.total ?? "?"} total`);
  return { name, total: data.total ?? 0, usageKey: null, rank: "genus", datasetCount: 0 };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  console.log("PhycoLens harvest: GBIF + OBIS target genera\n");

  for (const target of TARGETS) {
    console.log(`* ${target.label}`);
    const resolved = [];
    for (const name of target.gbif) {
      const t = await harvestGbif(target, name);
      if (t?.usageKey) resolved.push({ source: "GBIF", ...t });
      await sleep(200);
    }
    for (const name of target.obis) {
      const t = await harvestObis(target, name);
      if (t) resolved.push({ source: "OBIS", ...t });
    }
    taxa.push({ key: target.key, label: target.label, resolved });
  }

  console.log(`\nHarvested ${records.length} records. Clustering at ${CLUSTER_KM} km ...`);

  // Greedy spatial clustering: densest areas seed clusters first.
  const byCell = new Map();
  for (const r of records) {
    const key = `${Math.round(r.lat / 2)},${Math.round(r.lon / 2)}`;
    if (!byCell.has(key)) byCell.set(key, []);
    byCell.get(key).push(r);
  }
  const ordered = [...byCell.values()].sort((a, b) => b.length - a.length).flat();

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
      });
      hit = clusters[clusters.length - 1];
    }
    hit.records += 1;
    hit.genera[rec.genus] = (hit.genera[rec.genus] || 0) + 1;
    if (rec.country) hit.countries[rec.country] = (hit.countries[rec.country] || 0) + 1;
    if (rec.region) hit.regions[rec.region] = (hit.regions[rec.region] || 0) + 1;
    if (rec.datasetKey) hit.datasets[rec.datasetKey] = 1;
    if (rec.basis) hit.bases[rec.basis] = (hit.bases[rec.basis] || 0) + 1;
    hit.sources[rec.src] = (hit.sources[rec.src] || 0) + 1;
    if (rec.year) {
      if (hit.latestYear == null || rec.year > hit.latestYear) hit.latestYear = rec.year;
      if (hit.earliestYear == null || rec.year < hit.earliestYear) hit.earliestYear = rec.year;
    }
    if (typeof rec.salinity === "number" && Number.isFinite(rec.salinity)) hit.salinity.push(rec.salinity);
    if (typeof rec.waterTemp === "number" && Number.isFinite(rec.waterTemp)) hit.waterTemp.push(rec.waterTemp);
    const d = haversineKm(hit.lat, hit.lon, rec.lat, rec.lon);
    if (d > hit.maxDistKm) hit.maxDistKm = d;
    // incremental centroid
    hit.lat += (rec.lat - hit.lat) / hit.records;
    hit.lon += (rec.lon - hit.lon) / hit.records;
  }

  const compact = clusters
    .filter((c) => c.records >= MIN_CLUSTER_RECORDS)
    .map((c) => {
      const country = topEntry(c.countries);
      const region = topEntry(c.regions);
      const primaryGenus = topEntry(c.genera);
      const genusLabel = TARGETS.find((t) => t.key === primaryGenus)?.label ?? primaryGenus;
      const place = region && region !== country ? region : country;
      const name = place ? `${place} · ${genusLabel}` : genusLabel;
      const datasetIds = Object.keys(c.datasets);
      const median = (arr) => {
        if (!arr.length) return null;
        const s = [...arr].sort((a, b) => a - b);
        return Math.round(s[Math.floor(s.length / 2)] * 10) / 10;
      };
      return {
        id: `occ-${shortHash(`${c.lat.toFixed(2)},${c.lon.toFixed(2)},${primaryGenus}`)}`,
        slug: `${slugify(name)}-${shortHash(`${c.lat.toFixed(3)},${c.lon.toFixed(3)}`)}`,
        name,
        kind: "data",
        lat: Math.round(c.lat * 1e4) / 1e4,
        lon: Math.round(c.lon * 1e4) / 1e4,
        radiusKm: Math.max(2, Math.round(c.maxDistKm)),
        records: c.records,
        genera: c.genera,
        primaryGenus,
        countries: Object.keys(c.countries),
        region: region ?? null,
        datasetCount: datasetIds.length,
        datasetIds: datasetIds.slice(0, 4),
        basis: c.bases,
        sourceCounts: c.sources,
        earliestYear: c.earliestYear,
        latestYear: c.latestYear,
        salinityPsu: median(c.salinity),
        salinityObsCount: c.salinity.length,
        waterTempC: median(c.waterTemp),
        waterTempObsCount: c.waterTemp.length,
      };
    })
    .sort((a, b) => b.records - a.records);

  const sites = compact.filter((c) => c.records >= MAP_SITE_MIN_RECORDS);

  await writeFile(`${OUT}/gbif-raw-occurrences.json`, JSON.stringify({ generatedAt: new Date().toISOString(), count: records.length, records }, null, 0));
  await writeFile(
    `${OUT}/occurrence-clusters.json`,
    JSON.stringify({ generatedAt: new Date().toISOString(), clusterRadiusKm: CLUSTER_KM, count: compact.length, clusters: compact }, null, 0),
  );
  await writeFile(`${OUT}/target-taxa.json`, JSON.stringify({ generatedAt: new Date().toISOString(), taxa }, null, 2));

  console.log(`\nClusters kept: ${compact.length} (>=${MIN_CLUSTER_RECORDS} records); map sites: ${sites.length} (>=${MAP_SITE_MIN_RECORDS}).`);
  console.log(`Top clusters:`);
  for (const s of sites.slice(0, 12)) console.log(`  ${String(s.records).padStart(4)}  ${s.name}  (${s.lat}, ${s.lon})`);
  console.log(`\nWrote ${OUT}/gbif-raw-occurrences.json (${records.length} records), ${OUT}/occurrence-clusters.json, ${OUT}/target-taxa.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
