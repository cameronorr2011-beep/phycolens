#!/usr/bin/env node
/**
 * Resolve every target name against the GBIF backbone and rewrite
 * data/target-taxa.json with the result.
 *
 * What it does, per name in data/target-taxa.json:
 *   - asks species/match with the name's kingdom hint (Cyanobacteria are under
 *     Bacteria in the backbone; haptophytes under Chromista), then falls back
 *     through Plantae/Bacteria/Chromista/Protozoa/no-hint;
 *   - keeps the accepted key (following acceptedUsageKey for synonyms) and the
 *     original label;
 *   - counts georeferenced, present, no-issue occurrences for that key, and how
 *     many datasets carry them;
 *   - records every probe, so a homonym that was rejected is visible in the
 *     file rather than silently swapped in.
 *
 * Names the backbone does not know are written out with status
 * "not_in_backbone" and no key — never as a key with 0 records, which would
 * claim "GBIF has nothing here" instead of "this name is not a GBIF taxon".
 *
 * OBIS entries already in the file are preserved untouched; this script is
 * about GBIF resolution only.
 *
 * Usage: node scripts/resolve-target-taxa.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { KINGDOM_HINTS, countOccurrences, resolveName, sleep } from "./gbif-resolve.mjs";

const FILE = "data/target-taxa.json";

const trimmedAttempt = (a) => ({
  kingdomHint: a.kingdomHint,
  matchType: a.matchType,
  confidence: a.confidence,
  status: a.status,
  rank: a.rank,
  usageKey: a.usageKey,
  scientificName: a.scientificName,
  kingdom: a.kingdom,
  phylum: a.phylum,
});

/**
 * Cross-kingdom homonyms, deduped: the same rejected name is reached by more than
 * one fallback hint (Spirulina's foraminiferan synonym is found with and without
 * a Chromista hint), and listing it twice looks like a resolution bug.
 */
function crossKingdomAlternatives(alternatives, kingdom) {
  const seen = new Set();
  const out = [];
  for (const alternative of alternatives) {
    if (alternative.kingdom === kingdom) continue;
    const id = String(alternative.key ?? alternative.name);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(alternative);
  }
  return out;
}

async function main() {
  const raw = JSON.parse(await readFile(FILE, "utf8"));
  const previous = raw.taxa ?? [];
  console.log(`Resolving ${previous.length} target taxa against the GBIF backbone\n`);

  const taxa = [];
  const summary = { taxa: previous.length, gbifNames: 0, resolved: 0, synonyms: 0, notInBackbone: 0, totalRecords: 0 };

  for (const target of previous) {
    console.log(`* ${target.label} (${target.key})`);
    const obisEntries = (target.resolved ?? []).filter((r) => r.source !== "GBIF");
    const gbifNames = [...new Set((target.resolved ?? []).filter((r) => r.source === "GBIF").map((r) => r.name))];
    const resolved = [];

    for (const name of gbifNames) {
      summary.gbifNames += 1;
      const hint = KINGDOM_HINTS[name] ?? "Plantae";
      const resolution = await resolveName(name, hint);

      if (!resolution.resolved) {
        summary.notInBackbone += 1;
        console.log(`    ${name.padEnd(16)} NOT IN BACKBONE — ${resolution.reason}`);
        resolved.push({
          source: "GBIF",
          name,
          status: "not_in_backbone",
          usageKey: null,
          rank: null,
          total: null,
          datasetCount: null,
          note: resolution.reason,
          attempts: resolution.attempts.map(trimmedAttempt),
        });
        continue;
      }

      const acceptedKey = resolution.acceptedKey;
      const counted = await countOccurrences(acceptedKey, { datasetFacet: true });
      await sleep(150);
      summary.resolved += 1;
      if (resolution.synonym) summary.synonyms += 1;
      if (counted.count) summary.totalRecords += counted.count;

      console.log(
        `    ${name.padEnd(16)} ${resolution.matchType}/${resolution.confidence} ${resolution.status} ${resolution.rank} ` +
          `key=${acceptedKey}${resolution.synonym ? ` (synonym of ${resolution.acceptedName})` : ""} ` +
          `georef=${counted.count} datasets=${counted.datasetCount}`,
      );

      resolved.push({
        source: "GBIF",
        name,
        status: "resolved",
        usageKey: acceptedKey,
        originalUsageKey: resolution.usageKey,
        rank: resolution.rank,
        total: counted.count,
        datasetCount: counted.datasetCount,
        synonym: resolution.synonym,
        match: {
          kingdomHintUsed: resolution.kingdomHintUsed,
          matchType: resolution.matchType,
          confidence: resolution.confidence,
          status: resolution.status,
          scientificName: resolution.scientificName,
          acceptedName: resolution.acceptedName,
          kingdom: resolution.kingdom,
          phylum: resolution.phylum,
          class: resolution.class,
          order: resolution.order,
          family: resolution.family,
        },
        // Only homonyms from another kingdom are kept: they are the ones that
        // could have been the wrong organism (Spirulina is also a foraminiferan
        // synonym under Chromista). Same-kingdom duplicates just add noise.
        alternatives: crossKingdomAlternatives(resolution.alternatives, resolution.kingdom),
      });
    }

    taxa.push({ key: target.key, label: target.label, resolved: [...resolved, ...obisEntries] });
  }

  const out = {
    generatedAt: new Date().toISOString(),
    resolvedBy: {
      what: "GBIF backbone name resolution and georeferenced occurrence counts for every target name",
      matchEndpoint: "https://api.gbif.org/v1/species/match?name=<name>&kingdom=<hint>",
      countEndpoint:
        "https://api.gbif.org/v1/occurrence/search?taxonKey=<acceptedKey>&limit=0&hasCoordinate=true&hasGeospatialIssue=false&occurrenceStatus=PRESENT&facet=datasetKey",
      kingdomHints: KINGDOM_HINTS,
      fallbackHints: ["Plantae", "Bacteria", "Chromista", "Protozoa", "(no hint)"],
      rules: [
        "usageKey is always the accepted backbone key used for occurrence queries; originalUsageKey keeps the synonym's own key.",
        "total counts georeferenced, present occurrences with no geospatial issue — the same filter the live query uses.",
        "datasetCount comes from a datasetKey facet at facetLimit=20, so it is a lower bound on datasets, not an exact count.",
        "status \"not_in_backbone\" means GBIF's backbone does not know the name; it is not the same as zero records.",
        "alternatives lists homonyms in other kingdoms that were rejected, so the choice of organism is visible in the data.",
      ],
      summary,
    },
    taxa,
  };

  await writeFile(FILE, `${JSON.stringify(out, null, 2)}\n`);
  console.log(
    `\nWrote ${FILE}: ${summary.resolved}/${summary.gbifNames} names resolved, ${summary.synonyms} synonym(s), ` +
      `${summary.notInBackbone} not in backbone, ${summary.totalRecords} georeferenced records across the target genera.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
