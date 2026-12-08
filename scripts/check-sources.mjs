#!/usr/bin/env node
/**
 * PhycoLens — live source check.
 *
 * Exercises each of the three live, keyless source modules plus the combined
 * habitat-evidence assessment against one real place, and prints what actually
 * came back: values, units, timestamps, caps and errors. It is deliberately not
 * a mock: if an upstream service is down or returns something unusable, the
 * output says so.
 *
 * Usage:
 *   node scripts/check-sources.mjs
 *   node scripts/check-sources.mjs 43.1055 -89.3953                 # own point
 *   node scripts/check-sources.mjs 52.0 4.0 "3.5,51.5,4.5,52.5"     # own point + box
 *
 * Default location: Lake Mendota, Madison, Wisconsin — a lake with USGS gauges
 * (05429000 Lake Monona, 05427948 Pheasant Branch) and regular Sentinel-2
 * coverage.
 *
 * The lib modules are TypeScript for Next.js. Node cannot require them directly,
 * so this script transpiles the handful involved to CommonJS in a scratch
 * directory (.local-check/, removed on exit) using the project's own TypeScript
 * devDependency. Run `npm install` first.
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const scratch = join(root, ".local-check");
const requireFromHere = createRequire(pathToFileURL(join(here, "check-sources.mjs")));

const bboxArg = typeof process.argv[4] === "string" ? process.argv[4].split(",").map(Number) : null;
const PLACE = {
  name: process.argv[2] ? "caller-supplied point" : "Lake Mendota, Madison, Wisconsin",
  lat: Number(process.argv[2] ?? 43.1055),
  lon: Number(process.argv[3] ?? -89.3953),
  bbox:
    bboxArg?.length === 4 && bboxArg.every(Number.isFinite)
      ? { west: bboxArg[0], south: bboxArg[1], east: bboxArg[2], north: bboxArg[3] }
      : { west: -89.46, south: 43.06, east: -89.36, north: 43.13 },
  radiusKm: 15,
};

const MODULES = [
  "lib/geo.ts",
  "lib/sources.ts",
  "lib/gbif-live.ts",
  "lib/usgs-water.ts",
  "lib/cog.ts",
  "lib/sentinel2-crs.ts",
  "lib/sentinel2-window.ts",
  "lib/sentinel2.ts",
  "lib/habitat-evidence.ts",
];

const section = (title) => console.log(`\n=== ${title} ===`);
const label = (text) => console.log(text);
const ms = (n) => `${n} ms`;

function buildModules() {
  let ts;
  try {
    ts = requireFromHere("typescript");
  } catch {
    console.error("This script needs the project's devDependencies. Run `npm install` first.");
    process.exit(1);
  }
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(join(scratch, "lib"), { recursive: true });
  // Relative JSON imports in the lib modules ("../data/target-taxa.json") resolve
  // through this link to the real data directory.
  if (!existsSync(join(scratch, "data"))) symlinkSync(join(root, "data"), join(scratch, "data"), "dir");
  for (const rel of MODULES) {
    const source = readFileSync(join(root, rel), "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: rel,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        isolatedModules: true,
      },
    });
    writeFileSync(join(scratch, rel.replace(/\.ts$/, ".js")), outputText);
  }
}

const requireScratch = createRequire(pathToFileURL(join(scratch, "lib", "entry.js")));

function printSourceResult(title, result) {
  section(title);
  if (!result.ok) {
    label(`FAILED (${result.error.kind}, HTTP ${result.error.status}): ${result.error.message}`);
    if (result.error.upstreamStatus) label(`  upstream status: ${result.error.upstreamStatus}`);
    if (result.meta?.url) label(`  requested: ${result.meta.url}`);
    return;
  }
  label(`answered in ${ms(result.meta.durationMs)}${result.meta.cached ? " (from cache)" : ""} — ${result.meta.url}`);
  for (const warning of result.warnings) label(`  ! ${warning}`);
}

async function main() {
  buildModules();
  const gbif = requireScratch("./gbif-live.js");
  const usgs = requireScratch("./usgs-water.js");
  const sentinel = requireScratch("./sentinel2.js");
  const habitat = requireScratch("./habitat-evidence.js");

  console.log("PhycoLens live-source check");
  console.log(`location: ${PLACE.name} (${PLACE.lat}, ${PLACE.lon})`);
  console.log(`bbox:     ${PLACE.bbox.west},${PLACE.bbox.south},${PLACE.bbox.east},${PLACE.bbox.north}`);
  console.log(`date:     ${new Date().toISOString()}`);
  console.log("sources:  GBIF occurrence API, USGS NWIS, Element 84 Earth Search (all keyless)");

  // ---- 1. GBIF ------------------------------------------------------------
  const occ = await gbif.fetchGbifOccurrences({ bbox: PLACE.bbox });
  printSourceResult("1. GBIF live occurrences", occ);
  if (occ.ok) {
    const d = occ.data;
    label(`  ${d.count} record(s) returned; GBIF matched ${d.matchedTotal} for these taxa in this box`);
    label(`  datasets: ${d.datasetCount}; years: ${d.earliestYear ?? "?"}–${d.latestYear ?? "?"}`);
    label(`  status: ${d.status}; capped: ${d.capped}${d.capHit ? ` (${d.capHit})` : ""}; requests: ${d.requestCount}`);
    label(`  cap: ${d.cap.note}`);
    label("  per taxon:");
    for (const t of d.perTaxon) {
      label(`    ${String(t.matched).padStart(6)} matched / ${String(t.returned).padStart(4)} returned  ${t.name}${t.error ? `  [error: ${t.error}]` : ""}`);
    }
    for (const skipped of d.skippedTaxa) label(`    not queried: ${skipped.name} — ${skipped.reason}`);
    label("  first records as returned:");
    for (const r of d.records.slice(0, 3)) {
      label(`    ${r.scientificName ?? r.genus ?? "?"} @ ${r.lat.toFixed(4)}, ${r.lon.toFixed(4)} — ${r.eventDate ?? "undated"} — ${r.datasetName ?? "unknown dataset"}`);
    }
    if (!d.records.length) label("    (no records: GBIF has nothing for these genera in this box)");
  }

  // ---- 2. USGS ------------------------------------------------------------
  const water = await usgs.fetchUsgsWater({ lat: PLACE.lat, lon: PLACE.lon, radiusKm: PLACE.radiusKm });
  printSourceResult("2. USGS water data", water);
  if (water.ok) {
    const d = water.data;
    label(`  status: ${d.status}`);
    label(`  ${d.message}`);
    label(`  gauges within ${d.query.radiusKm} km: ${d.gauges.length}`);
    for (const g of d.gauges) label(`    ${g.siteNo}  ${g.distanceKm} km  ${g.name}`);
    if (d.measurements.length) {
      label("  measurements:");
      for (const m of d.measurements) {
        label(`    ${m.parameterCode} ${m.parameterName}: ${m.value} ${m.unit} (NWIS "${m.unitCode}") at ${m.observedAt}${m.provisional ? " [provisional]" : ""} — gauge ${m.siteNo}, ${m.distanceKm} km away`);
      }
    } else {
      label("  no measurements returned");
    }
    for (const missing of d.missingParameters) label(`    missing: ${missing.code} ${missing.label} — ${missing.reason}`);
  }

  // ---- 3. Sentinel-2 ------------------------------------------------------
  const sent = await sentinel.fetchSentinelArea({ bbox: PLACE.bbox });
  printSourceResult("3. Sentinel-2 L2A window", sent);
  if (sent.ok) {
    const d = sent.data;
    label(`  searched ${d.query.from} → ${d.query.to} (${d.query.daysSearched} days), cloud < ${d.query.maxCloudPct}%`);
    if (d.status === "scene") {
      const s = d.scene;
      label(`  scene: ${s.id}`);
      label(`  acquired: ${s.datetime}${s.cloudPct != null ? ` — ${s.cloudPct}% cloud` : ""}${s.platform ? ` — ${s.platform}` : ""}${s.epsg != null ? ` — EPSG:${s.epsg}` : ""}`);
      label(`  covers ${s.coveragePctOfSearchBox}% of the searched box`);
      label(`  window: ${d.window.width}×${d.window.height} px at ${d.window.resolutionM} m (${d.window.clippedToScene ? "clipped to scene" : "full box"})`);
      label(`  pixels: ${d.pixels.sampled} sampled, ${d.pixels.valid} valid (${d.pixels.validPctOfSampled}%), ${d.pixels.cloudMasked} cloud-masked`);
      label(`  water: ${d.pixels.water} px (${d.pixels.waterPctOfValid}% of valid), mean NDWI ${d.pixels.meanNdwiWater ?? "n/a"} at threshold > ${d.thresholds.waterNdwi}`);
      label(`  bloom: ${d.pixels.bloom} px (${d.pixels.bloomPctOfWater}% of water, ${d.pixels.bloomPctOfValid}% of valid) at NDCI ≥ ${d.thresholds.bloomNdci}`);
      label(`  NDCI over water: mean ${d.pixels.meanNdciWater ?? "n/a"}, max ${d.pixels.maxNdciWater ?? "n/a"}; SCL mask ${d.pixels.sclAvailable ? "applied" : "unavailable"}`);
      label("  scenes considered:");
      for (const a of d.scenesSearched) label(`    ${a.id} ${a.datetime} — ${a.outcome}${a.reason ? `: ${a.reason}` : ""}`);
      for (const note of d.notes) label(`  note: ${note}`);
    } else {
      label(`  NO SCENE: ${d.message}`);
      for (const a of d.scenesSearched) label(`    ${a.id} ${a.datetime} — ${a.outcome}${a.reason ? `: ${a.reason}` : ""}`);
      for (const note of d.notes) label(`  note: ${note}`);
    }
  }

  // ---- 4. Combined assessment --------------------------------------------
  const combined = await habitat.assessHabitat({ lat: PLACE.lat, lon: PLACE.lon, bbox: PLACE.bbox, radiusKm: PLACE.radiusKm });
  section("4. Habitat evidence assessment");
  if (!combined.ok) {
    label(`FAILED (${combined.error.kind}): ${combined.error.message}`);
  } else {
    label(`  area: ${combined.location.bboxSource}; ${combined.location.bboxKm.widthKm} × ${combined.location.bboxKm.heightKm} km`);
    label(`  answered: ${combined.answered.join(", ") || "none"}`);
    for (const outcome of combined.outcomes) label(`    ${outcome.source}: ${outcome.status} — ${outcome.summary}`);
    if (combined.missing.length) {
      label("  missing:");
      for (const m of combined.missing) label(`    ${m.source}: ${m.reason}`);
    }
    label(`  confidence: ${combined.confidence.score}/${combined.confidence.maxScore} (${combined.confidence.sourcesWithValues} source(s) with values, ${combined.confidence.sourcesAnswered} answered)`);
    for (const part of combined.confidence.parts) label(`    ${part.source} ${part.credit}/${part.weight}: ${part.reason}`);
    label("  values (source, timestamp):");
    for (const v of combined.values) {
      label(`    ${v.value} ${v.unit} — ${v.label} [${v.source}, ${v.observedAt ?? "no observation time"}] ${v.detail}`);
    }
    if (!combined.values.length) label("    (no source produced a value)");
    label("  caps:");
    for (const cap of combined.caps) label(`    ${cap.source}: ${cap.note}`);
    label("  caveats:");
    for (const caveat of combined.caveats) label(`    - ${caveat}`);
  }

  section("Summary");
  const status = (result) =>
    !result.ok ? `FAILED (${result.error.kind})` : result.data.status ? `${result.data.status}` : "answered";
  label(`  GBIF:        ${status(occ)}${occ.ok ? `, ${occ.data.count} record(s)` : ""}`);
  label(`  USGS:        ${status(water)}${water.ok ? `, ${water.data.measurements.length} measurement(s)` : ""}`);
  label(`  Sentinel-2:  ${status(sent)}${sent.ok && sent.data.status === "scene" ? `, ${sent.data.pixels.valid} valid px` : ""}`);
  label(`  confidence:  ${combined.ok ? `${combined.confidence.score}/100` : "n/a"}`);
  label("  Nothing above was synthesised: missing sources are reported as missing.");
}

try {
  await main();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
