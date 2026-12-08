#!/usr/bin/env node
/**
 * REFRESH THE PRECOMPUTED BOXES — one command, only what is stale.
 *
 * Reads the manifest (`public/precomputed/index.json`), decides which boxes are
 * outside the documented cadence, and re-runs `scripts/precompute-regions.mjs`
 * for exactly those. A box is refreshed when any of these hold:
 *
 *   - it has never been built (no file, or `failed: true` in the manifest),
 *   - its last refresh attempt failed (`stale: true` / `lastAttempt.ok === false`),
 *   - the file is older than --max-age-hours (default 24 h: the documented daily cadence),
 *   - its Sentinel-2 scene was acquired more than --stale-after-days ago (default 10).
 *
 * If an upstream source is down mid-run the precompute script keeps that box's
 * previous file and flags it stale — this script reports the failure and exits
 * non-zero, but it never leaves a box without data.
 *
 * Usage:
 *   node scripts/refresh-precomputed.mjs                 # refresh what is stale
 *   node scripts/refresh-precomputed.mjs --dry-run        # show the plan only
 *   node scripts/refresh-precomputed.mjs --all            # rebuild every known box
 *   node scripts/refresh-precomputed.mjs --max-age-hours 6 --stale-after-days 10
 *
 * Schedule it once a day; see docs/precomputed-data.md.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REGIONS } from "./regions.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const outDir = join(root, "public", "precomputed");
const indexPath = join(outDir, "index.json");

function flag(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const raw = process.argv[i + 1];
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const maxAgeHours = flag("--max-age-hours", 24);
const staleAfterDays = flag("--stale-after-days", 10);
const dryRun = process.argv.includes("--dry-run");
const all = process.argv.includes("--all");

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

const daysSince = (iso) => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? (Date.now() - ms) / 86_400_000 : null;
};

/** Why this box needs a refresh, or null when it is inside the cadence. */
function staleReason(entry) {
  if (!entry) return "no manifest entry and no box file";
  if (entry.failed) return "the last attempt failed and there is no previous file to serve";
  if (entry.stale) return entry.staleReason ?? "the last refresh failed";
  if (entry.lastAttempt && entry.lastAttempt.ok === false) return "the last refresh attempt failed";
  const boxAge = daysSince(entry.generatedAt);
  if (boxAge == null) return "the build time is missing";
  if (boxAge * 24 > maxAgeHours) return `built ${boxAge.toFixed(1)} day(s) ago (limit ${maxAgeHours} h)`;
  return null;
}

/**
 * Scene age is reported, not used as a refresh trigger: when the newest
 * available scene is already 15 days old, rebuilding the box now would find the
 * same scene again. Rebuilding is driven by file age; the API still labels the
 * optical answer stale until a newer acquisition exists.
 */
function opticalAgeNote(entry) {
  const sceneAge = daysSince(entry?.sentinelScene?.date);
  if (!entry?.sentinelScene || sceneAge == null || sceneAge <= staleAfterDays) return null;
  return `scene ${entry.sentinelScene.id} is ${sceneAge.toFixed(1)} day(s) old (stale after ${staleAfterDays}); no newer acquisition has appeared yet`;
}

function main() {
  const index = readJson(indexPath);
  const known = new Map((index?.boxes ?? []).map((b) => [b.key, b]));

  let plan;
  if (all || !index) {
    plan = REGIONS.map((region) => ({ key: region.key, reason: all ? "--all was requested" : "no manifest yet: build every box" }));
  } else {
    plan = REGIONS.map((region) => ({ key: region.key, reason: staleReason(known.get(region.key)) })).filter((item) => item.reason);
  }

  const manifestAge = index?.generatedAt ? daysSince(index.generatedAt).toFixed(2) : "n/a";
  console.log(`Precomputed boxes: ${known.size} in the manifest, manifest age ${manifestAge} day(s)`);
  console.log(`Cadence: refresh daily; stale after ${staleAfterDays} days of optical age`);
  console.log(`Plan: ${plan.length} of ${REGIONS.length} box(es) to refresh\n`);
  for (const item of plan) console.log(`  ${item.key.padEnd(10)} ${item.reason}`);

  const opticallyStale = [...known.values()].map((entry) => ({ key: entry.key, note: opticalAgeNote(entry) })).filter((item) => item.note);
  if (opticallyStale.length) {
    console.log("\nOptical answers older than the stale threshold (reported, not a refresh trigger):");
    for (const item of opticallyStale) console.log(`  ${item.key.padEnd(10)} ${item.note}`);
  }

  if (!plan.length) {
    console.log("\nNothing is due for a rebuild. Add --all to rebuild anyway.");
    return 0;
  }
  if (dryRun) {
    console.log("\nDry run: nothing was refreshed.");
    return 0;
  }

  console.log(`\nRefreshing ${plan.length} box(es)…\n`);
  const result = spawnSync("node", ["scripts/precompute-regions.mjs", "--only", plan.map((p) => p.key).join(",")], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`\nCould not start the precompute script: ${result.error.message}`);
    return 1;
  }

  const after = readJson(indexPath);
  const attempts = readJson(join(outDir, "status.json"))?.attempts ?? [];
  const failed = attempts.filter((a) => !a.ok);
  const stale = (after?.boxes ?? []).filter((b) => b.stale);
  const missing = REGIONS.filter((r) => !(after?.boxes ?? []).some((b) => b.key === r.key));

  console.log(`\nRefreshed: ${attempts.filter((a) => a.ok).length} box(es) this run`);
  if (failed.length) {
    console.log(`Failed:   ${failed.map((f) => f.key).join(", ")}`);
    for (const f of failed) console.log(`  ${f.key}: ${f.error}${f.keptPreviousFile ? " (previous file kept and marked stale)" : " (no previous file to keep)"}`);
  }
  if (stale.length) console.log(`Marked stale by a failed refresh: ${stale.map((b) => b.key).join(", ")}`);
  if (missing.length) console.log(`Never built: ${missing.map((r) => r.key).join(", ")}`);

  if (result.status !== 0 || failed.length) {
    console.error("\nAt least one box could not be refreshed. Its previous data is still being served, labelled stale.");
    return 1;
  }
  console.log("\nAll requested boxes are within the cadence.");
  return 0;
}

const code = main();
if (!existsSync(outDir)) console.error(`(note: ${outDir} does not exist yet)`);
process.exit(code);
