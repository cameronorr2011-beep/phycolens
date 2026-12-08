#!/usr/bin/env node
/**
 * Build a committed occurrence snapshot for the regions in scripts/regions.mjs.
 *
 * Two files come out of every run, side by side in data/:
 *
 *   data/occurrence-snapshot.json       the records, trimmed to what the app uses
 *   data/occurrence-snapshot.meta.json  how the snapshot was made: endpoint, the
 *                                       exact filter set, the taxon keys, the
 *                                       per-region and per-taxon caps, per-region
 *                                       per-taxon counts, and the run date
 *
 * The counts are the point: `counts[region][taxon]` is GBIF's own count for the
 * same filter the live app uses (georeferenced, present, no geospatial issue),
 * so the snapshot can always be compared against a live number. Records are
 * capped per taxon per region — a snapshot is evidence, not a mirror of GBIF.
 *
 * Usage:
 *   node scripts/harvest-regions.mjs
 *   node scripts/harvest-regions.mjs --records 25     # tighter per-cell cap
 *
 * Re-run after `node scripts/resolve-target-taxa.mjs` if the taxon keys changed.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { REGIONS, regionBbox } from "./regions.mjs";
import { bboxWkt, countOccurrences, gbifJson, sleep } from "./gbif-resolve.mjs";

const FILE = "data/target-taxa.json";
const OUT_DATA = "data/occurrence-snapshot.json";
const OUT_META = "data/occurrence-snapshot.meta.json";
const GBIF = "https://api.gbif.org/v1";

const argRecords = (() => {
  const i = process.argv.indexOf("--records");
  const n = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(n, 300) : 3;
})();

/**
 * The snapshot stores a few records per cell, not the cell's whole population.
 * The per-cell counts are exact and live in the metadata; the records are the
 * examples that let a reader see what kind of dataset is behind a number.
 */
function slimOccurrence(raw) {
  if (typeof raw?.decimalLatitude !== "number" || typeof raw?.decimalLongitude !== "number") return null;
  return {
    key: raw.key ?? null,
    scientificName: raw.scientificName ?? null,
    lat: Math.round(raw.decimalLatitude * 1e5) / 1e5,
    lon: Math.round(raw.decimalLongitude * 1e5) / 1e5,
    year: raw.year ?? null,
    datasetKey: raw.datasetKey ?? null,
    datasetName: raw.datasetName ?? null,
  };
}

const CAP = {
  recordsPerTaxonPerRegion: argRecords,
  pageSize: 300,
  countQueriesPerRegionPerTaxon: 1,
};

/** Target names that the resolver marked resolved and that carry records. */
async function loadTaxa() {
  const raw = JSON.parse(await readFile(FILE, "utf8"));
  const taxa = [];
  for (const target of raw.taxa ?? []) {
    for (const entry of target.resolved ?? []) {
      if (entry.source !== "GBIF" || entry.status !== "resolved" || entry.usageKey == null) continue;
      if (!entry.total) continue; // nothing to harvest, and the resolver says so
      taxa.push({
        targetKey: target.key,
        label: target.label,
        name: entry.name,
        taxonKey: entry.usageKey,
        globalGeoreferenced: entry.total,
      });
    }
  }
  return { taxa, resolvedAt: raw.generatedAt };
}

async function fetchRecords(taxonKey, bbox, limit) {
  const params = new URLSearchParams({
    taxonKey: String(taxonKey),
    geometry: bboxWkt(bbox),
    hasCoordinate: "true",
    hasGeospatialIssue: "false",
    occurrenceStatus: "PRESENT",
    limit: String(Math.min(limit, CAP.pageSize)),
  });
  const url = `${GBIF}/occurrence/search?${params.toString()}`;
  const json = await gbifJson(url);
  if (!json || !Array.isArray(json.results)) return { url, records: [] };
  return { url, records: json.results.map(slimOccurrence).filter(Boolean) };
}

async function main() {
  await mkdir("data", { recursive: true });
  const { taxa, resolvedAt } = await loadTaxa();
  console.log(`Harvesting ${taxa.length} GBIF taxa across ${REGIONS.length} regions (cap ${CAP.recordsPerTaxonPerRegion} records per taxon per region)\n`);

  const queries = [];
  const counts = {};
  const records = [];
  const regionSummaries = [];

  for (const region of REGIONS) {
    const bbox = regionBbox(region);
    counts[region.key] = {};
    let regionRecords = 0;
    const datasets = new Set();

    for (const taxon of taxa) {
      const count = await countOccurrences(taxon.taxonKey, { bbox });
      queries.push(count.url);
      counts[region.key][taxon.name] = count.count;
      await sleep(90);

      if (!count.count) continue;
      const fetched = await fetchRecords(taxon.taxonKey, bbox, CAP.recordsPerTaxonPerRegion);
      queries.push(fetched.url);
      await sleep(90);
      for (const record of fetched.records.slice(0, CAP.recordsPerTaxonPerRegion)) {
        records.push({ region: region.key, targetKey: taxon.targetKey, taxonName: taxon.name, ...record });
        if (record.datasetKey) datasets.add(record.datasetKey);
        regionRecords += 1;
      }
    }

    regionSummaries.push({
      key: region.key,
      name: region.name,
      water: region.water,
      centroid: { lat: region.lat, lon: region.lon },
      bbox,
      counts: counts[region.key],
      countTotal: Object.values(counts[region.key]).reduce((sum, n) => sum + (n ?? 0), 0),
      recordsKept: regionRecords,
      datasetCount: datasets.size,
    });
    console.log(
      `  ${region.key.padEnd(10)} countTotal=${String(regionSummaries.at(-1).countTotal).padStart(5)} ` +
        `recordsKept=${String(regionRecords).padStart(4)} datasets=${datasets.size}`,
    );
  }

  const perTaxon = taxa.map((taxon) => {
    const byRegion = {};
    let total = 0;
    for (const region of REGIONS) {
      const n = counts[region.key][taxon.name] ?? 0;
      byRegion[region.key] = n;
      total += n;
    }
    return { targetKey: taxon.targetKey, name: taxon.name, taxonKey: taxon.taxonKey, byRegion, totalInRegions: total, globalGeoreferenced: taxon.globalGeoreferenced };
  });

  const generatedAt = new Date().toISOString();
  const regionTotal = perTaxon.reduce((sum, t) => sum + t.totalInRegions, 0);

  await writeFile(
    OUT_DATA,
    `${JSON.stringify({ generatedAt, regionCount: REGIONS.length, taxonCount: taxa.length, count: records.length, records }, null, 2)}\n`,
  );

  await writeFile(
    OUT_META,
    `${JSON.stringify(
      {
        generatedAt,
        command: `node scripts/harvest-regions.mjs --records ${argRecords}`,
        source: "GBIF occurrence API (keyless)",
        endpoints: {
          count: `${GBIF}/occurrence/search?taxonKey=<key>&geometry=<POLYGON>&limit=0&hasCoordinate=true&hasGeospatialIssue=false&occurrenceStatus=PRESENT`,
          records: `${GBIF}/occurrence/search?taxonKey=<key>&geometry=<POLYGON>&hasCoordinate=true&hasGeospatialIssue=false&occurrenceStatus=PRESENT&limit=<cap>`,
        },
        filters: ["hasCoordinate=true", "hasGeospatialIssue=false", "occurrenceStatus=PRESENT", "taxonKey = accepted genus key"],
        caps: CAP,
        taxonKeys: taxa.map((t) => ({ targetKey: t.targetKey, label: t.label, name: t.name, taxonKey: t.taxonKey, globalGeoreferenced: t.globalGeoreferenced })),
        taxaResolvedFrom: { file: FILE, generatedAt: resolvedAt },
        regions: regionSummaries.map(({ key, name, water, centroid, bbox, countTotal, recordsKept, datasetCount }) => ({
          key,
          name,
          water,
          centroid,
          bbox,
          countTotal,
          recordsKept,
          datasetCount,
        })),
        counts,
        perTaxon,
        totals: { recordsKept: records.length, countAcrossRegions: regionTotal, queryCount: queries.length },
        notes: [
          "counts[region][taxon] is GBIF's count for the same filter the live app uses; compare it to /api/occurrences for the same box.",
          "records are capped per taxon per region, so a region's recordsKept can be far below its count.",
          "A count of 0 here means GBIF holds no georeferenced record for that genus in that box; it is not a measurement that the organism is absent from the water.",
          "Every query used is listed in queries.json beside this file if --keep-queries was passed; otherwise the two templates above reproduce them.",
        ],
      },
      null,
      2,
    )}\n`,
  );

  if (process.argv.includes("--keep-queries")) {
    await writeFile("data/occurrence-snapshot.queries.json", `${JSON.stringify({ generatedAt, queries }, null, 0)}\n`);
  }

  // ---- console report ------------------------------------------------------
  const header = ["taxon".padEnd(16), ...REGIONS.map((r) => r.key.slice(0, 8).padStart(9))].join("");
  console.log(`\nCounts per taxon per region (GBIF, georeferenced + present)\n${header}`);
  for (const t of perTaxon) {
    console.log(t.name.padEnd(16) + REGIONS.map((r) => String(t.byRegion[r.key]).padStart(9)).join(""));
  }
  console.log("\nGlobal georeferenced totals:");
  for (const t of perTaxon) console.log(`  ${t.name.padEnd(16)} ${String(t.globalGeoreferenced).padStart(7)}`);

  console.log(`\nWrote ${OUT_DATA} (${records.length} records) and ${OUT_META} (${queries.length} queries, ${regionTotal} counted occurrences)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
