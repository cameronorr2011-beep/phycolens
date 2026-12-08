#!/usr/bin/env node
/**
 * Build data/species/<gbif-key>.json for every GBIF-accepted taxon in
 * data/target-taxa.json, plus data/species/index.json.
 *
 * Two different kinds of content, kept apart on purpose:
 *
 *   data.*      fetched from the GBIF API on this run. Each field carries the URL
 *               it came from and the timestamp it was retrieved, so the request
 *               can be repeated exactly.
 *   biology.*   never fetched and never generated. The claims are the ones an
 *               editor put in the profile by hand, each with its document and a
 *               verbatim quote. A rebuild keeps them untouched; a field with no
 *               claim stays null and says "no source found".
 *
 * This is why the script cannot invent biology: it has no source of sentences
 * other than the claims already in the profile. The first version of a profile
 * is written by a person who found the documents; everything after that is a
 * refresh of the GBIF half.
 *
 * The script also never publishes. Status is "draft" and reviewed is false
 * unless a person has already changed them, and those fields are carried over
 * rather than reset.
 *
 * Usage: node scripts/build-species-profiles.mjs
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";

const TAXA_FILE = "data/target-taxa.json";
const OUT_DIR = "data/species";
const UA = { "user-agent": "PhycoLens/1.0 species editorial build" };
const GBIF = "https://api.gbif.org/v1";
const BIOLOGY_FIELDS = ["habitat", "salinityTolerance", "bloomPotential", "knownToxins", "aquacultureUse"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, attempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(25_000) });
      if (res.status === 429 || res.status >= 500) {
        lastError = `HTTP ${res.status}`;
        await sleep(500 * attempt);
        continue;
      }
      if (!res.ok) return { ok: false, status: res.status, json: null, url };
      return { ok: true, status: res.status, json: await res.json(), url };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      await sleep(500 * attempt);
    }
  }
  return { ok: false, status: 0, json: null, url, error: lastError };
}

function source(url, retrievedAt, name = "GBIF API") {
  return { name, url, retrievedAt };
}

function taxonomyPath(species) {
  const ranks = [
    ["kingdom", species.kingdom, species.kingdomKey],
    ["phylum", species.phylum, species.phylumKey],
    ["class", species.class, species.classKey],
    ["order", species.order, species.orderKey],
    ["family", species.family, species.familyKey],
    ["genus", species.genus, species.genusKey],
  ];
  return ranks.filter(([, name]) => Boolean(name)).map(([rank, name, key]) => ({ rank, name, key: key ?? null }));
}

/** "BR" -> "Brazil", without shipping a country table we would have to maintain. */
function countryName(code) {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

async function datasetTitle(key) {
  const res = await getJson(`${GBIF}/dataset/${key}`);
  return res.ok && typeof res.json?.title === "string" ? res.json.title : null;
}

async function readExisting(key) {
  try {
    return JSON.parse(await readFile(`${OUT_DIR}/${key}.json`, "utf8"));
  } catch {
    return null;
  }
}

async function buildOne(targetKey, name, usageKey) {
  const existing = await readExisting(usageKey);
  const speciesUrl = `${GBIF}/species/${usageKey}`;
  const speciesRes = await getJson(speciesUrl);
  if (!speciesRes.ok || !speciesRes.json) {
    throw new Error(`${name} (${usageKey}): GBIF species endpoint failed (${speciesRes.status || speciesRes.error})`);
  }
  const species = speciesRes.json;
  const retrievedAt = new Date().toISOString();
  await sleep(150);

  const vernacularUrl = `${GBIF}/species/${usageKey}/vernacularNames?limit=12`;
  const vernacularRes = await getJson(vernacularUrl);
  const commonNames = (vernacularRes.ok ? vernacularRes.json?.results ?? [] : [])
    .filter((v) => typeof v?.vernacularName === "string" && v.vernacularName.trim())
    .map((v) => ({
      name: v.vernacularName.trim(),
      language: typeof v.language === "string" ? v.language : null,
      source: typeof v.source === "string" ? v.source : null,
    }))
    .filter((v, i, all) => all.findIndex((o) => o.name === v.name && o.language === v.language) === i)
    .slice(0, 4);
  await sleep(150);

  // One request gives the count and both facets, so the numbers describe the
  // same query the map's live occurrence layer uses.
  const occurrenceUrl =
    `${GBIF}/occurrence/search?taxonKey=${usageKey}&limit=0` +
    "&hasCoordinate=true&hasGeospatialIssue=false&occurrenceStatus=PRESENT" +
    "&facet=country&facet=datasetKey&facetLimit=20";
  const occurrenceRes = await getJson(occurrenceUrl);
  if (!occurrenceRes.ok || !occurrenceRes.json) {
    throw new Error(`${name} (${usageKey}): GBIF occurrence search failed (${occurrenceRes.status || occurrenceRes.error})`);
  }
  const occurrence = occurrenceRes.json;
  const facet = (field) => (occurrence.facets ?? []).find((f) => f.field === field)?.counts ?? [];

  // Top 5 countries and top 2 datasets: enough to place the records, short
  // enough that a reviewer reads the whole profile. The notes say both are
  // facets, so neither is presented as a complete list.
  const allCountries = facet("COUNTRY");
  const countries = allCountries.slice(0, 5).map((c) => ({ code: c.name, name: countryName(c.name), records: c.count }));

  const datasets = [];
  for (const entry of facet("DATASET_KEY").slice(0, 2)) {
    const title = await datasetTitle(entry.name);
    await sleep(120);
    datasets.push({ key: entry.name, title, records: entry.count });
  }

  // Biology: carried over from the committed profile, never produced here.
  const carried = existing?.biology ?? {};
  const biology = {};
  const notes = [];
  for (const field of BIOLOGY_FIELDS) {
    const claims = carried[field];
    if (Array.isArray(claims) && claims.length) {
      biology[field] = claims;
    } else {
      biology[field] = null;
      notes.push(
        `${field}: no source found — no document supports this field for this taxon, so it is null rather than inferred.`,
      );
    }
  }
  // Keep the editor's caveats (anything that is not a generated "no source
  // found" line); they explain scope and are not reproducible from GBIF.
  for (const note of existing?.notes ?? []) {
    if (!/no source found/i.test(note)) notes.push(note);
  }

  return {
    schemaVersion: 1,
    gbifKey: usageKey,
    targetKey,
    status: existing?.status ?? "draft",
    reviewed: existing?.reviewed ?? false,
    reviewer: existing?.reviewer ?? null,
    reviewedAt: existing?.reviewedAt ?? null,
    summary: existing?.summary ?? null,
    data: {
      acceptedScientificName: { value: species.scientificName ?? null, source: source(speciesUrl, retrievedAt) },
      canonicalName: { value: species.canonicalName ?? null, source: source(speciesUrl, retrievedAt) },
      authorship: { value: species.authorship ?? null, source: source(speciesUrl, retrievedAt) },
      rank: { value: species.rank ?? null, source: source(speciesUrl, retrievedAt) },
      taxonomicStatus: { value: species.taxonomicStatus ?? null, source: source(speciesUrl, retrievedAt) },
      commonNames: {
        value: commonNames,
        source: source(vernacularUrl, retrievedAt),
      },
      taxonomyPath: {
        value: taxonomyPath(species),
        source: source(speciesUrl, retrievedAt),
      },
      globalGeoreferencedRecords: {
        value: typeof occurrence.count === "number" ? occurrence.count : null,
        source: source(occurrenceUrl, retrievedAt),
      },
      countries: {
        value: countries,
        source: source(occurrenceUrl, retrievedAt),
        note: `Top ${countries.length} of ${allCountries.length} countries in a COUNTRY facet: a lower bound, not the full list.`,
      },
      topDatasets: {
        value: datasets,
        source: source(`${GBIF}/dataset/{key}`, retrievedAt),
        note: "Top 2 by record count from a DATASET_KEY facet; each title fetched from its dataset key.",
      },
    },
    biology,
    notes,
  };
}

async function main() {
  const taxaFile = JSON.parse(await readFile(TAXA_FILE, "utf8"));

  const wanted = [];
  for (const target of taxaFile.taxa ?? []) {
    for (const resolved of target.resolved ?? []) {
      if (resolved.source !== "GBIF" || resolved.usageKey == null) continue;
      wanted.push({ targetKey: target.key, name: resolved.name, usageKey: resolved.usageKey });
    }
  }

  const unique = [];
  const seen = new Set();
  for (const item of wanted) {
    if (seen.has(item.usageKey)) continue;
    seen.add(item.usageKey);
    unique.push(item);
  }

  await mkdir(OUT_DIR, { recursive: true });
  console.log(`Building ${unique.length} species profiles from ${TAXA_FILE}\n`);

  const index = [];
  let citedClaims = 0;

  for (const item of unique) {
    const profile = await buildOne(item.targetKey, item.name, item.usageKey);
    await writeFile(`${OUT_DIR}/${item.usageKey}.json`, `${JSON.stringify(profile, null, 2)}\n`);

    const claims = BIOLOGY_FIELDS.reduce((n, f) => n + (Array.isArray(profile.biology[f]) ? profile.biology[f].length : 0), 0);
    const fieldsWithSources = BIOLOGY_FIELDS.filter((f) => Array.isArray(profile.biology[f])).length;
    citedClaims += claims;
    index.push({
      gbifKey: item.usageKey,
      targetKey: item.targetKey,
      scientificName: profile.data.acceptedScientificName.value,
      canonicalName: profile.data.canonicalName.value,
      rank: profile.data.rank.value,
      status: profile.status,
      reviewed: profile.reviewed,
      globalGeoreferencedRecords: profile.data.globalGeoreferencedRecords.value,
      countryCount: profile.data.countries.value.length,
      citedClaims: claims,
      biologyFieldsWithSources: fieldsWithSources,
      path: `data/species/${item.usageKey}.json`,
    });
    console.log(
      `  ${String(item.usageKey).padEnd(9)} ${item.name.padEnd(16)} records=${String(profile.data.globalGeoreferencedRecords.value).padStart(6)} ` +
        `countries=${String(profile.data.countries.value.length).padStart(2)} claims=${claims} fields=${fieldsWithSources}/5`,
    );
  }

  const out = {
    generatedAt: new Date().toISOString(),
    builtFrom: { taxaFile: TAXA_FILE, citations: "each profile's own biology block (hand-curated, never generated)" },
    rules: [
      "One profile per GBIF-accepted key in data/target-taxa.json.",
      "data.* is fetched from api.gbif.org and carries the URL and retrieval time for each field.",
      "biology.* holds hand-curated claims with a verbatim quote and a link; a field with no claim is null and says so in notes.",
      "Every profile is generated as status draft, reviewed false; only a person may change that.",
      "summary is never written by this build; it is absent or a citation's own words.",
    ],
    counts: {
      profiles: index.length,
      citedClaims,
      biologyFieldsWithSources: index.reduce((n, i) => n + i.biologyFieldsWithSources, 0),
      biologyFieldsNull: index.length * BIOLOGY_FIELDS.length - index.reduce((n, i) => n + i.biologyFieldsWithSources, 0),
    },
    taxa: index,
  };
  await writeFile(`${OUT_DIR}/index.json`, `${JSON.stringify(out, null, 2)}\n`);

  console.log(
    `\nWrote ${index.length} profiles + index.json: ${citedClaims} cited biology claims, ` +
      `${out.counts.biologyFieldsWithSources}/${index.length * BIOLOGY_FIELDS.length} biology fields sourced, ` +
      `${out.counts.biologyFieldsNull} left null with a "no source found" note.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
