#!/usr/bin/env node
/**
 * Build data/prediction-traits.json from the written species profiles.
 *
 * The prediction engine needs machine-readable traits, but the profiles are
 * prose: each biology field is a list of cited statements. This script reads
 * every profile in data/species/, extracts the water classes and numeric ranges
 * those statements actually contain, and records the sentence and citation URL
 * for each one. Nothing is typed in by hand and nothing is filled when a
 * profile is silent — the value is null.
 *
 * Run from the repository root, on a branch where data/species/ exists:
 *   node scripts/build-prediction-traits.mjs
 *
 * The output carries the profile's GBIF key, the profile file, and the index
 * generation date, so a reader can go back to the source sentence.
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const SPECIES_DIR = "data/species";
const OUTPUT = "data/prediction-traits.json";

if (!existsSync(SPECIES_DIR)) {
  console.error(`No ${SPECIES_DIR} in this checkout. Traits are built from the written profiles; check out the branch that has them.`);
  process.exit(1);
}

const CLASS_WORDS = [
  ["hypersaline", /\b(hypersaline|hypersalin|brine|saturated (?:salt|brine|NaCl)|salt lake|salt-lake)\b/i],
  ["alkaline", /\b(alkaline|soda lake|soda-lake|carbonate alkalinity|high pH)\b/i],
  ["thermal", /\b(thermal|hot spring|geothermal)\b/i],
  ["meltwater", /\b(meltwater|glacial melt|snowmelt)\b/i],
  ["brackish", /\b(brackish|estuarine|estuary|oligohaline)\b/i],
  ["marine", /\b(marine|seawater|sea water|oceanic|open ocean|coastal)\b/i],
  ["freshwater", /\b(freshwater|fresh water|lake|pond|river|reservoir|eutrophic)\b/i],
];

const range = (unit) => new RegExp(`(-?\\d+(?:\\.\\d+)?)\\s*(?:–|—|-|to)\\s*(-?\\d+(?:\\.\\d+)?)\\s*(?:${unit})`, "i");
const TEMP_RANGE = range("°\\s*C|degrees? (?:C|celsius)|C\\b");
const SAL_RANGE = range("PSU|psu|ppt|‰|g\\s*/\\s*L|%\\s*NaCl|M\\s*NaCl");

const files = readdirSync(SPECIES_DIR).filter((name) => name.endsWith(".json") && name !== "index.json");
const taxa = [];
const problems = [];

for (const file of files) {
  const raw = readFileSync(join(SPECIES_DIR, file), "utf8");
  let profile;
  try {
    profile = JSON.parse(raw);
  } catch (error) {
    problems.push(`${file}: ${error.message}`);
    continue;
  }
  const claims = [];
  for (const field of Object.values(profile.biology ?? {})) {
    if (!Array.isArray(field)) continue;
    for (const claim of field) {
      if (claim && typeof claim.statement === "string") claims.push({ statement: claim.statement, url: claim.citation?.url ?? "" });
    }
  }

  const waterClasses = [];
  for (const claim of claims) {
    for (const [value, test] of CLASS_WORDS) {
      if (waterClasses.some((entry) => entry.value === value)) continue;
      if (test.test(claim.statement)) waterClasses.push({ value, quote: claim.statement, url: claim.url });
    }
  }

  let tempRange = null;
  let salinityRange = null;
  for (const claim of claims) {
    if (!tempRange) {
      const m = TEMP_RANGE.exec(claim.statement);
      if (m) {
        const min = Number(m[1]);
        const max = Number(m[2]);
        if (Number.isFinite(min) && Number.isFinite(max) && min < max && min > -5 && max < 80) tempRange = { min, max, quote: claim.statement, url: claim.url };
      }
    }
    if (!salinityRange) {
      const m = SAL_RANGE.exec(claim.statement);
      if (m) {
        const min = Number(m[1]);
        const max = Number(m[2]);
        if (Number.isFinite(min) && Number.isFinite(max) && min < max && max <= 400) salinityRange = { min, max, quote: claim.statement, url: claim.url };
      }
    }
  }

  const fieldsWithSources = Object.values(profile.biology ?? {}).filter((field) => Array.isArray(field) && field.length > 0).length;

  taxa.push({
    gbifKey: profile.gbifKey,
    targetKey: profile.targetKey,
    name: profile.data?.canonicalName?.value ?? String(profile.gbifKey),
    rank: profile.data?.rank?.value ?? "GENUS",
    profileFile: file,
    profileSha256: createHash("sha256").update(raw).digest("hex").slice(0, 16),
    status: profile.status ?? "draft",
    globalRecords: profile.data?.globalGeoreferencedRecords?.value ?? null,
    citedClaims: claims.length,
    fieldsWithSources,
    waterClasses,
    tempRange,
    salinityRange,
    bloomDocumented: Array.isArray(profile.biology?.bloomPotential) && profile.biology.bloomPotential.length > 0,
    toxinsDocumented: Array.isArray(profile.biology?.knownToxins) && profile.biology.knownToxins.length > 0,
  });
}

taxa.sort((a, b) => a.name.localeCompare(b.name));

const output = {
  generatedAt: new Date().toISOString(),
  builtFrom: `${SPECIES_DIR}/*.json (${taxa.length} profiles)`,
  rules: [
    "Water classes and numeric ranges are extracted from the cited statements in each profile, never typed in.",
    "A profile that states no range yields null; no default is substituted.",
    "Every extracted value keeps the sentence and citation URL it came from.",
  ],
  counts: {
    profiles: taxa.length,
    withWaterClass: taxa.filter((t) => t.waterClasses.length > 0).length,
    withTempRange: taxa.filter((t) => t.tempRange).length,
    withSalinityRange: taxa.filter((t) => t.salinityRange).length,
    citedClaims: taxa.reduce((sum, t) => sum + t.citedClaims, 0),
  },
  problems,
  taxa,
};

writeFileSync(OUTPUT, `${JSON.stringify(output)}\n`);
console.log(`Wrote ${OUTPUT}: ${taxa.length} profiles, ${output.counts.withWaterClass} with a water class, ${output.counts.withTempRange} with a temperature range, ${output.counts.withSalinityRange} with a salinity range.`);
if (problems.length) console.log(`Problems: ${problems.join("; ")}`);
