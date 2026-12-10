#!/usr/bin/env node
/**
 * Occurrence-data quality tests. No network call is made.
 *
 *  1. A hand-built record set: duplicates, a deliberately over-sampled cell, a
 *     genus-only record and a record with a coordinate problem — before and
 *     after the cleaner, with the numbers printed.
 *  2. Spatial validation: a record 200 km away is not counted for the near cell.
 *  3. Sampling effort: the over-sampled cell scores lower than a spread sample.
 *  4. Occurrence evidence and evidence confidence shrink after cleaning.
 *  5. Genus-level records are kept only when the caller allows them.
 *  6. The shipped index carries the cleaned effort, and the three indices read it.
 *
 *   node scripts/test-occurrence-quality.mjs
 */
import { readFileSync } from "node:fs";
import {
  cleanOccurrences,
  countInWindow,
  effortAdjustedValue,
  effortAround,
  hasCoordinateProblem,
  occurrenceEvidenceSubscore,
  QUALITY_CELL_DEG,
  taxonomicResolution,
  dayKey,
} from "../lib/occurrence-quality.ts";

let pass = 0;
let fail = 0;

function check(name, cond, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const round = (value) => Math.round(value * 1000) / 1000;

console.log("PhycoLens occurrence-quality test\n");

// ---------------------------------------------------------------------------
// 1. Hand-built record set
// ---------------------------------------------------------------------------
const surveyDay = { year: 2024, month: 5, day: 2 };
const records = [
  // Six rows of the same taxon, same 0.5° cell, same day: one survey repeated.
  ...[0, 1, 2, 3, 4, 5].map((i) => ({
    src: "GBIF",
    genus: "arthrospira",
    scientificName: "Arthrospira platensis",
    lat: 41.7 + i * 0.0002,
    lon: -83.0,
    datasetKey: "ds-survey",
    ...surveyDay,
  })),
  // Two genuine repeat visits, on different days, in the same cell.
  { src: "GBIF", genus: "chlorella", scientificName: "Chlorella vulgaris", lat: 41.71, lon: -83.01, datasetKey: "ds-lake", year: 2024, month: 5, day: 3 },
  { src: "GBIF", genus: "chlorella", scientificName: "Chlorella vulgaris", lat: 41.71, lon: -83.01, datasetKey: "ds-lake", year: 2024, month: 5, day: 4 },
  // Genus-only record: dropped unless genus is explicitly allowed.
  { src: "OBIS", genus: "dunaliella", scientificName: "Dunaliella", lat: 41.7, lon: -83.0, datasetKey: "ds-lake", ...surveyDay },
  // Coordinate problem flagged by the source.
  { src: "GBIF", genus: "chlorella", scientificName: "Chlorella vulgaris", lat: 41.7, lon: -83.0, datasetKey: "ds-lake", coordinateProblem: true, ...surveyDay },
  // About 200 km north: outside the near window.
  { src: "GBIF", genus: "nannochloropsis", scientificName: "Nannochloropsis oceanica", lat: 43.5, lon: -83.0, datasetKey: "ds-far", year: 2024 },
];

const nearLat = 41.7;
const nearLon = -83.0;
const rawWindow = countInWindow(records, nearLat, nearLon);
const cleaned = cleanOccurrences(records);
const nearEffort = effortAround(cleaned.records, nearLat, nearLon);
const rawDatasets = new Set(records.filter((r) => r.datasetKey).map((r) => r.datasetKey)).size;

const rawEvidence = round(
  occurrenceEvidenceSubscore({ records: records.length, datasets: rawDatasets, latestYear: 2024, distanceKm: 0 }),
);
const cleanEvidence = round(
  occurrenceEvidenceSubscore({
    records: nearEffort.records,
    datasets: nearEffort.datasets,
    latestYear: 2024,
    distanceKm: 0,
    effortFactor: nearEffort.factor,
  }),
);

console.log("  Before cleaning");
console.log(`    records ${records.length}, datasets ${rawDatasets}, occurrence evidence ${rawEvidence.toFixed(3)} (${round(rawEvidence * 10)}/10)`);
console.log("  After cleaning");
console.log(
  `    records ${cleaned.report.kept} of ${cleaned.report.input} — ${cleaned.report.dropped.coordinate} coordinate, ` +
    `${cleaned.report.dropped.coarseRank} genus-only, ${cleaned.report.dropped.duplicate} duplicates in ${cleaned.report.duplicateGroups} group(s)`,
);
console.log(
  `    near window: ${nearEffort.records} records, ${nearEffort.cells} cell(s), ${nearEffort.datasets} dataset(s), ` +
    `coverage ${nearEffort.coverage}, effort ${nearEffort.factor}; occurrence evidence ${cleanEvidence.toFixed(3)} (${round(cleanEvidence * 10)}/10)`,
);
console.log("");

check("11 raw records go in", cleaned.report.input === 11, `${cleaned.report.input}`);
check("5 repeated taxon-cell-day rows are removed", cleaned.report.dropped.duplicate === 5, `${cleaned.report.dropped.duplicate}`);
check("one taxon-cell-day group was duplicated", cleaned.report.duplicateGroups === 1, `${cleaned.report.duplicateGroups}`);
check("the genus-only record is removed", cleaned.report.dropped.coarseRank === 1, `${cleaned.report.dropped.coarseRank}`);
check("the coordinate-problem record is removed", cleaned.report.dropped.coordinate === 1, `${cleaned.report.dropped.coordinate}`);
check("an assumed WGS84 datum does not drop a record", hasCoordinateProblem({ lat: 41.7, lon: -83.0, issues: ["GEODETIC_DATUM_ASSUMED_WGS84"] }) === false);
check("a rounded coordinate does not drop a record", hasCoordinateProblem({ lat: 41.7, lon: -83.0, issues: ["COORDINATE_ROUNDED"] }) === false);
check("a zero coordinate drops the record", hasCoordinateProblem({ lat: 0, lon: 0, issues: ["ZERO_COORDINATE"] }) === true);
check("a country mismatch drops the record", hasCoordinateProblem({ lat: 41.7, lon: -83.0, issues: ["COUNTRY_COORDINATE_MISMATCH"] }) === true);
check("4 usable records remain", cleaned.report.kept === 4, `${cleaned.report.kept}`);
check("the kept record is the first of the duplicate group", cleaned.records[0].genus === "arthrospira" && cleaned.records[0].lat === 41.7);

// ---------------------------------------------------------------------------
// 2. Spatial validation
// ---------------------------------------------------------------------------
check("the window covers the point's cell and its neighbour", nearEffort.cells === 2, `${nearEffort.cells} cells`);
check("the 200 km record is not in the near window", nearEffort.records === 3 && rawWindow === 10, `${nearEffort.records} cleaned / ${rawWindow} raw`);
check("the far genus is absent from the near window", nearEffort.genera === 2, `${nearEffort.genera} genera`);
const farEffort = effortAround(cleaned.records, 43.5, -83.0);
check("the far record is judged on its own cell", farEffort.records === 1, `${farEffort.records} record`);
check("distance is counted against effort, not evidence", farEffort.factor < nearEffort.factor, `${farEffort.factor} vs ${nearEffort.factor}`);
check("the cell size is published", QUALITY_CELL_DEG === 0.5);

// ---------------------------------------------------------------------------
// 3. Over-sampled cell versus a spread sample
// ---------------------------------------------------------------------------
// The same taxon, cell, day and dataset repeated 20 times: 19 duplicates.
const overSampled = cleanOccurrences(
  Array.from({ length: 20 }, (_, i) => ({
    genus: "arthrospira",
    scientificName: "Arthrospira platensis",
    lat: 41.7 + i * 0.0001,
    lon: -83.0,
    year: 2024,
    month: 5,
    day: 2,
    datasetKey: "ds-survey",
  })),
);
const overSampledEffort = effortAround(overSampled.records, 41.7, -83.0);
check("20 repeated rows become one record", overSampled.report.kept === 1 && overSampled.report.dropped.duplicate === 19, `${overSampled.report.kept} kept`);

const balanced = [];
for (let cell = 0; cell < 3; cell += 1) {
  for (let visit = 0; visit < 4; visit += 1) {
    balanced.push({
      genus: visit % 2 ? "arthrospira" : "chlorella",
      scientificName: "Arthrospira platensis",
      lat: 10 + cell * 0.5,
      lon: 20,
      year: 2024,
      month: 6,
      day: 1 + visit,
      datasetKey: visit % 2 ? "ds-a" : "ds-b",
    });
  }
}
const balancedClean = cleanOccurrences(balanced);
const balancedEffort = effortAround(balancedClean.records, 10.5, 20);
console.log(
  `  Effort: single over-sampled cell ${overSampledEffort.factor}, near window ${nearEffort.factor}, ` +
    `spread sample ${balancedEffort.factor} (${balancedEffort.datasets} datasets over ${balancedEffort.cells} cells)\n`,
);
check("the spread sample is not over-sampled", balancedEffort.dominance < 0.34, `${balancedEffort.dominance}`);
check("an over-sampled cell is penalised hardest", overSampledEffort.factor < 0.4, `${overSampledEffort.factor}`);
check("repetition cannot buy evidence", overSampledEffort.factor < balancedEffort.factor / 2, `${overSampledEffort.factor} vs ${balancedEffort.factor}`);
check("the spread sample keeps most of its marks", balancedEffort.factor > 0.8, `${balancedEffort.factor}`);
check("effort is a discount, never a bonus", nearEffort.factor <= 1 && balancedEffort.factor <= 1);
check("no records means no effort", effortAround([], 0, 0).factor === 0);

// ---------------------------------------------------------------------------
// 4. The two indices shrink
// ---------------------------------------------------------------------------
check("occurrence evidence shrinks after cleaning", cleanEvidence < rawEvidence, `${rawEvidence} → ${cleanEvidence}`);
check("occurrence evidence shrinks by more than half here", cleanEvidence < rawEvidence / 2, `${round(cleanEvidence / rawEvidence)} of the raw value`);

// The confidence module imports helpers with extensionless paths, which Node's
// ESM loader cannot follow here, so its two discounted halves are checked through
// the shared helper and the module source. The weights are unchanged (35 + 20).
const rawRecordPart = round(35 * effortAdjustedValue(Math.log10(1 + 11) / Math.log10(151), null));
const cleanRecordPart = round(35 * effortAdjustedValue(Math.log10(1 + nearEffort.records) / Math.log10(151), null));
const discountedRecordPart = round(35 * effortAdjustedValue(Math.log10(1 + nearEffort.records) / Math.log10(151), nearEffort.factor));
const rawDatasetPart = round(20 * effortAdjustedValue(3 / 4, null));
const discountedDatasetPart = round(20 * effortAdjustedValue(nearEffort.datasets / 4, nearEffort.factor));
console.log(
  `  Evidence confidence parts (0–100 model half): records ${rawRecordPart} raw → ${cleanRecordPart} cleaned → ` +
    `${discountedRecordPart} after effort; datasets ${rawDatasetPart} → ${discountedDatasetPart}\n`,
);
check("the record part falls when duplicates are removed", cleanRecordPart < rawRecordPart, `${rawRecordPart} → ${cleanRecordPart}`);
check("the record part falls again with effort", discountedRecordPart < cleanRecordPart, `${cleanRecordPart} → ${discountedRecordPart}`);
check("the dataset part falls with effort", discountedDatasetPart < rawDatasetPart, `${rawDatasetPart} → ${discountedDatasetPart}`);
check("a missing effort factor changes nothing", effortAdjustedValue(0.5, null) === 0.5 && effortAdjustedValue(0.5, 1) === 0.5);
check("effort can only discount", effortAdjustedValue(0.5, 2) === 0.5 && effortAdjustedValue(0.5, 0) === 0);
const confidenceSource = read("../lib/confidence.ts");
check(
  "confidence discounts both halves",
  (confidenceSource.match(/effortAdjustedValue\(/g) ?? []).length === 2,
  `${(confidenceSource.match(/effortAdjustedValue\(/g) ?? []).length} calls`,
);
check("confidence keeps its published weights", /weight: 35/.test(confidenceSource) && /weight: 20/.test(confidenceSource));

// ---------------------------------------------------------------------------
// 5. Genus is allowed only when asked for
// ---------------------------------------------------------------------------
const withGenus = cleanOccurrences(records, { allowGenus: true });
check("allowGenus keeps the genus-only record", withGenus.report.dropped.coarseRank === 0 && withGenus.report.kept === 5, `${withGenus.report.kept}`);
check("a bare genus name is coarse", taxonomicResolution({ scientificName: "Dunaliella" }) === "coarse");
check("a sp. name is coarse", taxonomicResolution({ scientificName: "Dunaliella sp." }) === "coarse");
check("a species name is species-level", taxonomicResolution({ scientificName: "Dunaliella salina" }) === "species");
check("a supplied rank wins", taxonomicResolution({ taxonRank: "GENUS", scientificName: "Dunaliella salina" }) === "coarse");
check("a full date is the deduplication key", dayKey({ eventDate: "2024-05-02T10:00:00Z" }) === "2024-05-02");
check("a year-only record deduplicates by year", dayKey({ year: 2024 }) === "2024");
check("an undated record has its own key", dayKey({}) === "undated");
check("de-duplication can be turned off for a raw count", cleanOccurrences(records, { dedupe: false }).report.kept === 9);

// ---------------------------------------------------------------------------
// 6. The shipped index and the three indices read the cleaned data
// ---------------------------------------------------------------------------
const clusterFile = JSON.parse(read("../data/occurrence-clusters.json"));
const quality = clusterFile.quality;
check("the shipped index records its cleaning totals", quality && quality.kept < quality.input, quality ? `${quality.kept} of ${quality.input}` : "missing");
check("the shipped index counted duplicates", quality && quality.dropped.duplicate > 0, quality ? `${quality.dropped.duplicate} duplicates` : "missing");
check("the shipped index counted genus-only rows", quality && quality.dropped.coarseRank > 0, quality ? `${quality.dropped.coarseRank} genus-or-higher` : "missing");
const clustersWithQuality = clusterFile.clusters.filter((cluster) => cluster.quality && cluster.quality.factor >= 0 && cluster.quality.factor <= 1);
check("every cluster carries an effort factor", clustersWithQuality.length === clusterFile.clusters.length, `${clustersWithQuality.length} of ${clusterFile.clusters.length}`);
check("the largest cluster is discounted", clusterFile.clusters[0].quality.factor < 1, `${clusterFile.clusters[0].quality.factor}`);

const priorSource = read("../lib/predict/prior.ts");
check("every cluster carries cleaned genus counts", clusterFile.clusters.every((cluster) => cluster.quality && typeof cluster.quality.genusCounts === "object"), `${clusterFile.clusters.filter((cluster) => cluster.quality && cluster.quality.genusCounts).length} of ${clusterFile.clusters.length}`);
const rawTotal = (cluster) => Object.values(cluster.genera).reduce((sum, value) => sum + value, 0);
const cleanedTotal = (cluster) => Object.values(cluster.quality.genusCounts ?? {}).reduce((sum, value) => sum + value, 0);
check("cleaned genus counts never exceed raw cluster counts", clusterFile.clusters.every((cluster) => cleanedTotal(cluster) <= rawTotal(cluster)), `${clusterFile.clusters.filter((cluster) => cleanedTotal(cluster) > 0).length} clusters with cleaned records`);
check("the prediction prior reads cleaned counts", /cluster\.quality\?\.genusCounts/.test(priorSource));
const sitesFile = JSON.parse(read("../data/sites.json"));
check(
  "site payloads omit the cluster-only genus counts",
  sitesFile.sites.every((site) => !site.quality || site.quality.genusCounts === undefined),
  `${sitesFile.sites.length} sites`,
);

const scoring = read("../lib/scoring.ts");
const confidence = read("../lib/confidence.ts");
const evidence = read("../lib/evidence.ts");
const buildSites = read("../scripts/build-sites.mjs");
const method = read("../app/methodology/page.tsx");
const liveRoute = read("../app/api/occurrences/route.ts");
const habitatEvidence = read("../lib/habitat-evidence.ts");

check("occurrence evidence reads the shared subscore", /occurrenceEvidenceSubscore/.test(scoring));
check("environmental suitability reads the cleaned count", /occurrenceDensity = evidence \? clamp\(Math\.log10\(1 \+ evidence\.records\)/.test(scoring));
check("scoring never uses the raw count for evidence", !/\.rawRecords\s*\//.test(scoring));
check("confidence multiplies by the effort factor", /effortFactor/.test(confidence) && /quality\.factor/.test(confidence));
check("the clusters carry the cleaned effort", /quality: \{ \.\.\.effort/.test(buildSites));
check("the build cleans before it scores", /cleanOccurrences\(records\)/.test(buildSites));
check("evidence exposes the cleaning totals", /EVIDENCE_QUALITY/.test(evidence));
check("the live route returns a cleaned block", /quality,/.test(liveRoute) && /cleanOccurrences/.test(liveRoute));
check("habitat evidence counts cleaned records", /cleanCount/.test(habitatEvidence));
check("the methodology names the cleaning rules", /Cleaning and sampling effort/.test(method));
check("the methodology names the effort method", /Good–Turing/.test(method) && /3 × 3/.test(method));
check("the methodology states the limits", /no detection probability is estimated/.test(method));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
