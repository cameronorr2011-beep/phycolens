#!/usr/bin/env node
/**
 * Validate every species profile. Fails loudly; exit 1 if anything is wrong.
 *
 * What it refuses to accept:
 *   - a profile whose key is not a GBIF-accepted key in data/target-taxa.json;
 *   - a profile whose accepted name does not round-trip through GBIF
 *     species/match back to the same key (a renamed or misspelled taxon);
 *   - a data field with no source URL or no retrieval date;
 *   - any retrieval date older than its own taxon's resolution date (each target
 *     carries resolvedAt; older targets fall back to the file's generatedAt),
 *     which would mean the profile was built against a stale taxonomy;
 *   - a biology claim without a citation, or with a citation missing title,
 *     publisher, URL or verbatim quote, or a quote that is suspiciously long
 *     (i.e. not a quotation of a sentence);
 *   - a null biology field with no "no source found" note naming that field;
 *   - a status outside draft/reviewed/disputed, a reviewed flag that disagrees
 *     with the status, or a reviewed profile with no reviewer;
 *   - a summary that is not absent and not a quotation with a citation;
 *   - an index.json that is out of step with the profiles on disk.
 *
 * The GBIF round-trip is a real request. Run it with network access; there is no
 * offline mode, because the point of the check is that the name still resolves.
 *
 * Usage: node scripts/validate-species.mjs
 */
import { readFile, readdir } from "node:fs/promises";

const TAXA_FILE = "data/target-taxa.json";
const SPECIES_DIR = "data/species";
const STATUSES = ["draft", "reviewed", "disputed"];
const BIOLOGY_FIELDS = ["habitat", "salinityTolerance", "bloomPotential", "knownToxins", "aquacultureUse"];
const UA = { "user-agent": "PhycoLens/1.0 species validation" };

const problems = [];
const fail = (file, message) => problems.push(`${file}: ${message}`);

const isDate = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
const isHttp = (value) => typeof value === "string" && /^https?:\/\/\S+$/.test(value);

function checkCitation(where, citation) {
  if (!citation || typeof citation !== "object") {
    fail(where, "citation is missing");
    return false;
  }
  if (typeof citation.title !== "string" || citation.title.trim().length < 4) fail(where, "citation.title is missing or too short");
  if (typeof citation.publisher !== "string" || citation.publisher.trim().length < 2) fail(where, "citation.publisher is missing");
  if (!isHttp(citation.url)) fail(where, "citation.url is not an http(s) URL");
  if (typeof citation.quote !== "string" || citation.quote.trim().length < 15) fail(where, "citation.quote is missing or too short to be a quotation");
  if (typeof citation.quote === "string" && citation.quote.length > 400) fail(where, "citation.quote is longer than 400 characters, so it is not a single quoted passage");
  if (!isDate(citation.retrievedAt)) fail(where, "citation.retrievedAt is missing or not a date");
  return true;
}

async function main() {
  const taxaFile = JSON.parse(await readFile(TAXA_FILE, "utf8"));
  const resolutionDate = Date.parse(taxaFile.generatedAt ?? "");
  if (!Number.isFinite(resolutionDate)) {
    fail(TAXA_FILE, "generatedAt is missing, so retrieval dates cannot be checked against the taxonomy's age");
  }

  // The keys a profile is allowed to exist for, plus the name GBIF resolved.
  const expected = new Map();
  for (const target of taxaFile.taxa ?? []) {
    for (const resolved of target.resolved ?? []) {
      if (resolved.source !== "GBIF") continue;
      if (resolved.usageKey == null) {
        fail(TAXA_FILE, `${target.key}/${resolved.name} is listed without a GBIF key, so it cannot have a profile`);
        continue;
      }
      expected.set(resolved.usageKey, {
        targetKey: target.key,
        name: resolved.name,
        scientificName: resolved.match?.scientificName ?? null,
        kingdom: resolved.match?.kingdom ?? null,
        // A target added later carries its own resolution time; older targets
        // fall back to the file-level generatedAt.
        resolvedAt: target.resolvedAt ?? taxaFile.generatedAt ?? null,
      });
    }
  }
  console.log(`Taxonomy: ${expected.size} accepted GBIF keys resolved at ${taxaFile.generatedAt}`);

  // Only <gbif-key>.json are profiles; sources.json and index.json sit beside
  // them and are not profiles, so they are not named like keys.
  const files = (await readdir(SPECIES_DIR)).filter((f) => /^\d+\.json$/.test(f));
  const seen = new Set();

  for (const file of files) {
    const path = `${SPECIES_DIR}/${file}`;
    const key = Number(file.replace(/\.json$/, ""));
    if (!Number.isInteger(key)) {
      fail(path, "file name is not a GBIF key");
      continue;
    }
    if (!expected.has(key)) {
      fail(path, `key ${key} is not an accepted GBIF key in ${TAXA_FILE} — delete the profile or resolve the taxon first`);
      continue;
    }
    seen.add(key);

    let profile;
    try {
      profile = JSON.parse(await readFile(path, "utf8"));
    } catch (err) {
      fail(path, `is not valid JSON (${err instanceof Error ? err.message : err})`);
      continue;
    }

    if (profile.gbifKey !== key) fail(path, `gbifKey ${profile.gbifKey} does not match the file name ${key}`);
    if (profile.targetKey !== expected.get(key).targetKey) fail(path, `targetKey ${profile.targetKey} does not match the taxa file (${expected.get(key).targetKey})`);

    // Every date in this profile is checked against its own taxon's resolution
    // time, not one global timestamp.
    const resolvedAt = Date.parse(expected.get(key).resolvedAt ?? "") || resolutionDate;

    // --- status and review ---
    if (!STATUSES.includes(profile.status)) fail(path, `status "${profile.status}" is not one of ${STATUSES.join(", ")}`);
    if (typeof profile.reviewed !== "boolean") fail(path, "reviewed must be a boolean");
    if (profile.status === "reviewed") {
      if (profile.reviewed !== true) fail(path, "status is reviewed but reviewed is false");
      if (typeof profile.reviewer !== "string" || !profile.reviewer.trim()) fail(path, "status is reviewed but no reviewer is recorded");
      if (!isDate(profile.reviewedAt)) fail(path, "status is reviewed but reviewedAt is not a date");
    }
    if (profile.status !== "reviewed" && profile.reviewed === true) fail(path, `reviewed is true while status is "${profile.status}"`);

    // --- summary: absent, or a quotation with a citation ---
    if (profile.summary != null) {
      if (typeof profile.summary !== "object") fail(path, "summary must be absent or an object holding a quotation and its citation");
      else {
        if (typeof profile.summary.quote !== "string" || profile.summary.quote.trim().length < 15) fail(path, "summary.quote is missing");
        checkCitation(`${path} summary`, profile.summary.citation);
      }
    }

    // --- data-derived fields: every one needs a source and a date ---
    const data = profile.data;
    if (!data || typeof data !== "object") {
      fail(path, "data block is missing");
    } else {
      for (const [field, block] of Object.entries(data)) {
        if (!block || typeof block !== "object") {
          fail(path, `data.${field} is not an object with a value and a source`);
          continue;
        }
        if (!("value" in block)) fail(path, `data.${field} has no value`);
        if (!block.source || typeof block.source !== "object") {
          fail(path, `data.${field} has no source`);
          continue;
        }
        if (!isHttp(block.source.url)) fail(path, `data.${field}.source.url is not an http(s) URL`);
        if (typeof block.source.name !== "string" || !block.source.name.trim()) fail(path, `data.${field}.source.name is missing`);
        if (!isDate(block.source.retrievedAt)) {
          fail(path, `data.${field}.source.retrievedAt is missing or not a date`);
          continue;
        }
        if (Number.isFinite(resolvedAt) && Date.parse(block.source.retrievedAt) < resolvedAt) {
          fail(path, `data.${field} was retrieved ${block.source.retrievedAt}, before this taxon was resolved at ${new Date(resolvedAt).toISOString()}`);
        }
      }
      for (const required of ["acceptedScientificName", "canonicalName", "authorship", "rank", "taxonomyPath", "globalGeoreferencedRecords"]) {
        if (!(required in data)) fail(path, `data.${required} is missing`);
      }
      const name = data.acceptedScientificName?.value;
      if (typeof name !== "string" || !name.trim()) fail(path, "data.acceptedScientificName has no value");
      const path_ = data.taxonomyPath?.value;
      if (!Array.isArray(path_) || path_.length === 0) fail(path, "data.taxonomyPath is empty, so the profile has no lineage");
      if (data.globalGeoreferencedRecords?.value != null && typeof data.globalGeoreferencedRecords.value !== "number") {
        fail(path, "data.globalGeoreferencedRecords.value is not a number or null");
      }
      const canonical = data.canonicalName?.value;
      if (typeof canonical !== "string" || !canonical.trim()) fail(path, "data.canonicalName has no value");

      // --- the name must still round-trip through GBIF ---
      const matchUrl = `https://api.gbif.org/v1/species/match?name=${encodeURIComponent(canonical)}` +
        (expected.get(key).kingdom ? `&kingdom=${encodeURIComponent(expected.get(key).kingdom)}` : "");
      try {
        const res = await fetch(matchUrl, { headers: UA, signal: AbortSignal.timeout(25_000) });
        if (!res.ok) {
          fail(path, `GBIF species/match answered HTTP ${res.status}, so the name could not be confirmed`);
        } else {
          const match = await res.json();
          const usageKey = match?.usageKey ?? null;
          const acceptedKey = match?.acceptedUsageKey ?? null;
          const ranked = [usageKey, acceptedKey, match?.speciesKey ?? null].filter((k) => k != null);
          if (!ranked.includes(key)) {
            fail(path, `GBIF species/match("${canonical}") resolves to key ${usageKey} (accepted ${acceptedKey}), not ${key}`);
          } else if (match?.matchType === "NONE" || match?.confidence == null || match.confidence < 90) {
            fail(path, `GBIF species/match("${canonical}") is weak: ${match?.matchType} / confidence ${match?.confidence}`);
          }
        }
      } catch (err) {
        fail(path, `GBIF species/match request failed (${err instanceof Error ? err.message : err}), so the name could not be confirmed`);
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    // --- biology: claims carry citations; nulls carry "no source found" ---
    const biology = profile.biology;
    if (!biology || typeof biology !== "object") {
      fail(path, "biology block is missing");
    } else {
      const notes = Array.isArray(profile.notes) ? profile.notes.join(" \n ") : "";
      for (const field of BIOLOGY_FIELDS) {
        const value = biology[field];
        if (value == null) {
          const noteRe = new RegExp(`${field}[^\\n]*no source found`, "i");
          if (!noteRe.test(notes)) {
            fail(path, `biology.${field} is null but notes do not say "no source found" for that field`);
          }
          continue;
        }
        if (!Array.isArray(value) || value.length === 0) {
          fail(path, `biology.${field} must be null or a non-empty array of cited claims`);
          continue;
        }
        value.forEach((claim, i) => {
          const where = `${path} biology.${field}[${i}]`;
          if (typeof claim?.statement !== "string" || claim.statement.trim().length < 10) fail(where, "statement is missing or too short");
          checkCitation(where, claim?.citation);
          if (claim?.citation && isDate(claim.citation.retrievedAt) && Number.isFinite(resolvedAt) && Date.parse(claim.citation.retrievedAt) < resolvedAt) {
            fail(where, `citation retrieved ${claim.citation.retrievedAt}, before this taxon was resolved at ${new Date(resolvedAt).toISOString()}`);
          }
        });
      }
      for (const field of Object.keys(biology)) {
        if (!BIOLOGY_FIELDS.includes(field)) fail(path, `biology.${field} is not one of the five allowed fields, so it is not validated`);
      }
    }
  }

  for (const key of expected.keys()) {
    if (!seen.has(key)) fail(SPECIES_DIR, `no profile for accepted key ${key} (${expected.get(key).name})`);
  }

  // --- index must agree with the profiles ---
  let index = null;
  try {
    index = JSON.parse(await readFile(`${SPECIES_DIR}/index.json`, "utf8"));
  } catch (err) {
    fail(`${SPECIES_DIR}/index.json`, `is missing or not valid JSON (${err instanceof Error ? err.message : err})`);
  }
  if (index) {
    const byKey = new Map((index.taxa ?? []).map((t) => [t.gbifKey, t]));
    if (byKey.size !== (index.taxa ?? []).length) fail(`${SPECIES_DIR}/index.json`, "has duplicate keys");
    for (const key of expected.keys()) {
      const entry = byKey.get(key);
      if (!entry) {
        fail(`${SPECIES_DIR}/index.json`, `does not list key ${key}`);
        continue;
      }
      let profile = null;
      try {
        profile = JSON.parse(await readFile(`${SPECIES_DIR}/${key}.json`, "utf8"));
      } catch {
        continue;
      }
      if (entry.status !== profile.status) fail(`${SPECIES_DIR}/index.json`, `key ${key} status ${entry.status} != profile ${profile.status}`);
      if (entry.reviewed !== profile.reviewed) fail(`${SPECIES_DIR}/index.json`, `key ${key} reviewed flag disagrees with the profile`);
      if (entry.globalGeoreferencedRecords !== profile.data?.globalGeoreferencedRecords?.value) {
        fail(`${SPECIES_DIR}/index.json`, `key ${key} record count differs from the profile — rerun the build script`);
      }
    }
    for (const key of byKey.keys()) {
      if (!expected.has(key)) fail(`${SPECIES_DIR}/index.json`, `lists key ${key}, which is not an accepted key in the taxa file`);
    }
  }

  if (problems.length) {
    console.error(`\n${problems.length} problem(s):\n`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  let claims = 0;
  let sourced = 0;
  for (const file of files) {
    const profile = JSON.parse(await readFile(`${SPECIES_DIR}/${file}`, "utf8"));
    for (const field of BIOLOGY_FIELDS) {
      const value = profile.biology?.[field];
      if (Array.isArray(value)) {
        sourced += 1;
        claims += value.length;
      }
    }
  }
  console.log(
    `OK: ${files.length} profiles, every data field sourced and dated, ${claims} cited biology claims across ${sourced} fields, ` +
      `${files.length * BIOLOGY_FIELDS.length - sourced} fields honestly null, names round-tripped through GBIF, index in step.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
