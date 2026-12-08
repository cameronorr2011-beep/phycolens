#!/usr/bin/env node
/**
 * PRECOMPUTE: static evidence JSON per box, so the site pays nothing per visitor.
 *
 * A live /api/habitat-evidence call costs three upstream services, five
 * Sentinel-2 COG window reads (tens of HTTP range requests plus DEFLATE) and
 * GBIF pagination. Under a daily request/CPU cap that cannot run per page view,
 * so the same assessment is run here, ahead of time, and written as plain files
 * under public/precomputed/ — which Next serves as static assets, with no route
 * code, no JSON bundled into a worker and no CPU beyond a file read.
 *
 *   public/precomputed/<region>.json   one box: sources, values, timestamps,
 *                                      missing list, confidence, caps
 *   public/precomputed/index.json      manifest: what exists, when it was made,
 *                                      the command, the refresh cadence
 *   public/precomputed/status.json     per-box result of the most recent run
 *   public/precomputed/README.md       the same documentation, next to the data
 *
 * Every number still comes from the source modules via assessHabitat(); what
 * changes is when it was fetched. Each file records the source timestamps and
 * the Sentinel-2 acquisition date, so a stale box is visibly stale instead of
 * being silently presented as current.
 *
 * A failed box keeps its previous file: the manifest marks it stale and records
 * lastAttempt, so the next run retries it and the site keeps serving the last
 * good data with that warning.
 *
 * Usage:
 *   node scripts/precompute-regions.mjs
 *   node scripts/precompute-regions.mjs --only mendota,baltic
 *
 * Requires `npm install` (uses the project's TypeScript to load the lib modules).
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REGIONS, bboxParam, regionBbox } from "./regions.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const scratch = join(root, ".local-precompute");
const outDir = join(root, "public", "precomputed");
const requireFromHere = createRequire(pathToFileURL(join(here, "precompute-regions.mjs")));

/** The manifest from the previous run: what a failed refresh falls back to. */
function readIndex() {
  try {
    return JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));
  } catch {
    return null;
  }
}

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

const REFRESH = {
  cadence: "daily",
  why: "Sentinel-2 adds a scene per tile roughly every 5 days; USGS latest-continuous values update every 15–60 minutes.",
  minimum: "weekly; older than 10 days should be labelled stale in the UI",
  budget: "one run ≈ 10 GBIF queries, 2 USGS queries and ~5 COG windows per box, paid once per refresh instead of once per visitor",
};

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const BETWEEN_BOXES_MS = 1500;
const RATE_LIMIT_RETRY_MS = 20_000;

const only = (() => {
  const i = process.argv.indexOf("--only");
  if (i < 0) return null;
  const keys = (process.argv[i + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return keys.length ? new Set(keys) : null;
})();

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

/** Compact an assessment to what a page renders, keeping every timestamp. */
function compact(evidence) {
  const occ = evidence.sources.occurrences;
  const water = evidence.sources.water;
  const sentinel = evidence.sources.sentinel2;

  return {
    answered: evidence.answered,
    missing: evidence.missing,
    confidence: {
      score: evidence.confidence.score,
      maxScore: evidence.confidence.maxScore,
      basis: evidence.confidence.basis,
      parts: evidence.confidence.parts,
    },
    values: evidence.values.map((v) => ({
      key: v.key,
      label: v.label,
      value: v.value,
      unit: v.unit,
      source: v.source,
      sourceLabel: v.sourceLabel,
      observedAt: v.observedAt,
    })),
    caps: evidence.caps,
    location: evidence.location,
    occurrences: occ.ok
      ? {
          status: occ.data.status,
          count: occ.data.count,
          matchedTotal: occ.data.matchedTotal,
          capped: occ.data.capped,
          capHit: occ.data.capHit,
          datasetCount: occ.data.datasetCount,
          earliestYear: occ.data.earliestYear,
          latestYear: occ.data.latestYear,
          perTaxon: occ.data.perTaxon.map((t) => ({ name: t.name, matched: t.matched })),
          fetchedAt: occ.meta.fetchedAt,
        }
      : { error: occ.error, fetchedAt: occ.meta.fetchedAt },
    water: water.ok
      ? {
          status: water.data.status,
          message: water.data.message,
          gauges: water.data.gauges.map((g) => ({ siteNo: g.siteNo, name: g.name, distanceKm: g.distanceKm })),
          measurements: water.data.measurements.map((m) => ({
            parameterCode: m.parameterCode,
            parameterName: m.parameterName,
            value: m.value,
            unit: m.unit,
            observedAt: m.observedAt,
            stale: m.stale,
            provisional: m.provisional,
            siteNo: m.siteNo,
          })),
          fetchedAt: water.meta.fetchedAt,
        }
      : { error: water.error, fetchedAt: water.meta.fetchedAt },
    sentinel2: !sentinel.ok
      ? { error: sentinel.error, fetchedAt: sentinel.meta.fetchedAt }
      : sentinel.data.status === "scene"
        ? {
            status: "scene",
            scene: {
              id: sentinel.data.scene.id,
              datetime: sentinel.data.scene.datetime,
              date: sentinel.data.scene.date,
              cloudPct: sentinel.data.scene.cloudPct,
              epsg: sentinel.data.scene.epsg,
              coveragePctOfSearchBox: sentinel.data.scene.coveragePctOfSearchBox,
            },
            pixels: sentinel.data.pixels,
            thresholds: sentinel.data.thresholds,
            window: { resolutionM: sentinel.data.window.resolutionM, width: sentinel.data.window.width, height: sentinel.data.window.height },
            fetchedAt: sentinel.meta.fetchedAt,
          }
        : { status: "no_scene", message: sentinel.data.message, fetchedAt: sentinel.meta.fetchedAt },
  };
}

function readme(generatedAt) {
  return `# Precomputed habitat evidence

Generated by \`scripts/precompute-regions.mjs\` on ${generatedAt}.
Served as static files: \`/precomputed/<region>.json\` and \`/precomputed/index.json\`.

These files exist because the deployment has daily request and CPU caps, while a
live habitat assessment costs three upstream services plus five Sentinel-2 COG
window reads. Running the same assessment ahead of time keeps the per-visitor
cost at one static file fetch.

## Command

\`\`\`bash
npm install                                        # once
node scripts/refresh-precomputed.mjs               # refresh what is stale (daily)
node scripts/precompute-regions.mjs                # rebuild every region now
node scripts/precompute-regions.mjs --only mendota,baltic
git add public/precomputed && git commit -m "Refresh precomputed habitat evidence"
\`\`\`

Add a box in \`scripts/regions.mjs\` and re-run. Delete a stale file and remove its
entry from the index if a region is dropped. Full notes: \`docs/precomputed-data.md\`.

## Refresh cadence

- **Recommended: daily** (cron, a scheduled Action, or before a deploy).
- **Minimum: weekly.** Sentinel-2 summaries older than ~10 days should be shown
  as stale rather than as current water conditions.
- GBIF changes slowly; weekly is plenty for the occurrence layer.

Each file records the timestamps it was built from (\`occurrences.fetchedAt\`,
\`water.fetchedAt\`, \`sentinel2.fetchedAt\`, and the scene acquisition date), so
staleness is visible without trusting the filename.

## When a source is down

A failed refresh never overwrites a good file. The previous box is kept, the
manifest marks it \`stale\` with the error in \`lastAttempt\`, and the API serves it
with that warning until a later run succeeds.

## Cost per run

About 10 GBIF queries and 2 USGS queries per box, plus ~5 COG windows per box
(hundreds of range requests, never full scenes). Paid once per refresh and only
for the boxes listed; zero per visitor.
`;
}

async function main() {
  buildModules();
  const habitat = requireScratch("./habitat-evidence.js");
  const regions = REGIONS.filter((r) => !only || only.has(r.key));
  if (!regions.length) {
    console.error(`No regions matched --only ${[...(only ?? [])].join(",")}`);
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });
  const manifest = [];
  const attempts = [];
  const previous = readIndex();

  console.log(`Precomputing ${regions.length} box(es) into public/precomputed/\n`);

  for (const region of regions) {
    const bbox = regionBbox(region);
    const startedAt = Date.now();
    let result = await habitat.assessHabitat({ lat: region.lat, lon: region.lon, bbox, radiusKm: 25 });

    // Ten boxes back to back is ~120 GBIF queries in under a minute, which GBIF
    // answers with 429s — and a 429 would be frozen into the file as a failure.
    const occurrences = result.ok ? result.sources.occurrences : null;
    if (occurrences && !occurrences.ok && occurrences.error.kind === "rate_limited") {
      console.log(`  ${region.key.padEnd(10)} GBIF rate-limited; waiting ${RATE_LIMIT_RETRY_MS / 1000} s and retrying once`);
      await sleep(RATE_LIMIT_RETRY_MS);
      result = await habitat.assessHabitat({ lat: region.lat, lon: region.lon, bbox, radiusKm: 25 });
    }

    const generatedAt = new Date().toISOString();
    if (!result.ok) {
      // A failure is never written over good data. If a file from an earlier run
      // exists it stays exactly as it was, the manifest marks it stale, and the
      // error is recorded in lastAttempt so the next refresh retries it.
      const path = join(outDir, `${region.key}.json`);
      const kept = existsSync(path);
      const oldEntry = previous?.boxes?.find((b) => b.key === region.key);
      console.log(
        `  ${region.key.padEnd(10)} FAILED (${result.error.kind}): ${result.error.message}` +
          (kept ? " — keeping the previous file and marking it stale" : " — no previous file, so nothing is served for this box"),
      );
      manifest.push(
        kept && oldEntry
          ? {
              ...oldEntry,
              stale: true,
              staleReason: `Last refresh attempt failed (${result.error.kind}): ${result.error.message}`,
              lastAttempt: { at: generatedAt, ok: false, error: result.error.message },
            }
          : {
              key: region.key,
              name: region.name,
              generatedAt: null,
              failed: true,
              error: result.error.message,
              lastAttempt: { at: generatedAt, ok: false, error: result.error.message },
            },
      );
      attempts.push({ key: region.key, at: generatedAt, ok: false, error: result.error.message, keptPreviousFile: kept });
      await sleep(BETWEEN_BOXES_MS);
      continue;
    }

    const summary = compact(result);
    const file = {
      version: 1,
      key: region.key,
      name: region.name,
      water: region.water,
      centroid: { lat: region.lat, lon: region.lon },
      bbox,
      bboxParam: bboxParam(region),
      generatedAt,
      command: "node scripts/precompute-regions.mjs",
      refresh: REFRESH,
      summary,
    };

    const path = join(outDir, `${region.key}.json`);
    writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
    manifest.push({
      key: region.key,
      name: region.name,
      url: `/precomputed/${region.key}.json`,
      generatedAt,
      bboxParam: bboxParam(region),
      confidence: summary.confidence.score,
      answered: summary.answered,
      missing: summary.missing.map((m) => m.source),
      occurrenceRecords: summary.occurrences?.count ?? null,
      waterMeasurements: summary.water?.measurements?.length ?? null,
      sentinelScene: summary.sentinel2?.status === "scene" ? summary.sentinel2.scene : null,
      lastAttempt: { at: generatedAt, ok: true },
    });
    attempts.push({ key: region.key, at: generatedAt, ok: true });

    console.log(
      `  ${region.key.padEnd(10)} confidence ${String(summary.confidence.score).padStart(3)}/100  ` +
        `occurrences=${String(summary.occurrences?.count ?? "n/a").padStart(4)}  ` +
        `usgs=${String(summary.water?.measurements?.length ?? "n/a").padStart(2)}  ` +
        `s2=${summary.sentinel2?.status === "scene" ? summary.sentinel2.scene.id : (summary.sentinel2?.status ?? "n/a")}  ` +
        `(${Date.now() - startedAt} ms)`,
    );
    await sleep(BETWEEN_BOXES_MS);
  }

  // A partial run (--only) must not drop the boxes it never visited: carry the
  // previous manifest entries for untouched regions forward, in region order.
  const touched = new Set(manifest.map((m) => m.key));
  const regionOrder = new Map(REGIONS.map((r, i) => [r.key, i]));
  const merged = [...manifest, ...((previous?.boxes ?? []).filter((b) => !touched.has(b.key)))].sort(
    (a, b) => (regionOrder.get(a.key) ?? 99) - (regionOrder.get(b.key) ?? 99),
  );

  // Drop files for boxes that no longer exist in the manifest.
  const keep = new Set(merged.filter((m) => !m.failed).map((m) => `${m.key}.json`));
  for (const name of readdirSync(outDir)) {
    if (!name.endsWith(".json") || name === "index.json" || name === "status.json") continue;
    if (!keep.has(name)) {
      unlinkSync(join(outDir, name));
      console.log(`  removed stale ${name}`);
    }
  }

  const generatedAt = new Date().toISOString();
  const index = {
    version: 1,
    generatedAt,
    command: "node scripts/precompute-regions.mjs",
    regionsSource: "scripts/regions.mjs",
    refresh: REFRESH,
    servedAt: "/precomputed/<key>.json",
    boxCount: merged.filter((m) => !m.failed).length,
    boxes: merged,
    notes: [
      "Each box file keeps the source timestamps it was built from; nothing is refreshed at request time.",
      "A missing key in the boxes array means the box was never precomputed, not that the water has no evidence.",
      "A box whose last refresh failed keeps its previous file, carries stale: true with the error in lastAttempt, and is served with that warning rather than with a failure written into its data.",
    ],
  };

  writeFileSync(join(outDir, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
  writeFileSync(join(outDir, "status.json"), `${JSON.stringify({ generatedAt, command: "node scripts/precompute-regions.mjs", attempts }, null, 2)}\n`);
  writeFileSync(join(outDir, "README.md"), readme(generatedAt));

  console.log(`\nWrote ${index.boxCount} box file(s) plus index.json and README.md into public/precomputed/`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
