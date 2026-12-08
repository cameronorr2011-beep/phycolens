#!/usr/bin/env node
/**
 * Shared GBIF name resolution and counting, used by the scripts in this folder.
 *
 * Why this file exists: the original harvester resolved a genus by asking
 * `species/match?name=X` (no kingdom) and then preferred whatever key had the
 * most occurrences among bare `species/search` hits. That is how "Chlorella"
 * came back as key 102979030 and "Haematococcus" as 315581575 — both are
 * checklist duplicates in the GBIF backbone's outer branches, not the accepted
 * genera, and both carry 0 georeferenced records. The app then showed 0 records
 * for taxa that actually have 4 216 and 426.
 *
 * The rules that fix it, kept here so every script agrees:
 *
 *  1. A genus name is ambiguous across kingdoms. "Spirulina" is a cyanobacterial
 *     genus (Bacteria) *and* a foraminiferan synonym (Chromista, → 7527525);
 *     without a kingdom hint `species/match` answers NONE. So each name carries
 *     a kingdom hint, and the hint used is recorded in the output.
 *  2. `species/match` is the endpoint that answers against the GBIF backbone.
 *     `species/search` returns checklist entries whose `nubKey` points at the
 *     backbone key; its bare `key` must not be used for occurrence queries.
 *  3. Synonyms resolve through `acceptedUsageKey`. The original label is kept;
 *     the accepted key is what gets counted.
 *  4. A name the backbone does not know is reported as such, never as key null
 *     with total 0 (which reads as "no records" and is a different fact).
 *  5. Counts are always georeferenced, present, no-geospatial-issue occurrences,
 *     and every query is echoed so the number can be reproduced.
 */

const GBIF = "https://api.gbif.org/v1";
const UA = "PhycoLens/1.0 (microalgae habitat research; https://orrbiologicals.com)";

/**
 * Kingdom hints for the target genera. Cyanobacteria live under Bacteria in the
 * GBIF backbone (not Plantae), and the haptophytes/nannochloropsis under
 * Chromista; everything else is Plantae.
 */
export const KINGDOM_HINTS = {
  Arthrospira: "Bacteria",
  Spirulina: "Bacteria",
  Chlorella: "Plantae",
  Nannochloropsis: "Chromista",
  Dunaliella: "Plantae",
  Haematococcus: "Plantae",
  Porphyridium: "Plantae",
  Tetraselmis: "Plantae",
  Tisochrysis: "Chromista",
  Isochrysis: "Chromista",
  Botryococcus: "Plantae",
  Scenedesmus: "Plantae",
};

/** Kingdoms tried when the hinted one has no answer, in order. */
const FALLBACK_HINTS = ["Plantae", "Bacteria", "Chromista", "Protozoa", null];

const RANKS_OK = new Set(["GENUS", "SPECIES", "PHYLUM", "CLASS", "ORDER", "FAMILY"]);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** JSON GET with bounded retries and a hard timeout. Returns null on failure. */
export async function gbifJson(url, { tries = 3, timeoutMs = 20_000 } = {}) {
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": UA, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 204) return null;
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * attempt);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt === tries) {
        console.warn(`  ! GBIF request failed (${err.message}): ${url}`);
        return null;
      }
      await sleep(700 * attempt);
    }
  }
  return null;
}

const matchUrl = (name, kingdom) =>
  `${GBIF}/species/match?name=${encodeURIComponent(name)}${kingdom ? `&kingdom=${encodeURIComponent(kingdom)}` : ""}`;

const score = (match, hint) => {
  let s = 0;
  if (match.kingdom && hint && match.kingdom === hint) s += 100;
  if (match.status === "ACCEPTED") s += 20;
  if (match.matchType === "EXACT") s += 10;
  if (match.matchType === "HIGHERRANK") s -= 5;
  s += (match.confidence ?? 0) / 10;
  if (match.rank === "GENUS") s += 5;
  return s;
};

/**
 * Resolve one name against the GBIF backbone.
 *
 * Returns a record that states the query, the kingdom hint that won, the match
 * quality, the accepted key to use for occurrence queries, and the alternatives
 * that were rejected (so a homonym can never be silently swapped in).
 */
export async function resolveName(name, kingdomHint) {
  const hints = [...new Set([kingdomHint, ...FALLBACK_HINTS].filter((h, i, arr) => arr.indexOf(h) === i))];
  const attempts = [];
  const candidates = [];

  for (const hint of hints) {
    const url = matchUrl(name, hint);
    const match = await gbifJson(url);
    const record = {
      kingdomHint: hint,
      query: url,
      matchType: match?.matchType ?? "NONE",
      confidence: match?.confidence ?? null,
      status: match?.status ?? null,
      rank: match?.rank ?? null,
      usageKey: match?.usageKey ?? null,
      acceptedKey: match?.acceptedUsageKey ?? null,
      scientificName: match?.scientificName ?? null,
      kingdom: match?.kingdom ?? null,
      phylum: match?.phylum ?? null,
      class: match?.class ?? null,
      order: match?.order ?? null,
      family: match?.family ?? null,
    };
    attempts.push(record);
    if (record.usageKey && record.matchType !== "NONE" && RANKS_OK.has(record.rank)) {
      candidates.push({ ...record, score: score(record, kingdomHint) });
    }
    await sleep(150);
  }

  if (!candidates.length) {
    return {
      name,
      resolved: false,
      reason:
        attempts.some((a) => a.matchType === "NONE")
          ? `GBIF's backbone has no match for "${name}" with any kingdom hint that was tried.`
          : `GBIF's backbone only returned rank(s) ${attempts
              .filter((a) => a.matchType !== "NONE")
              .map((a) => `${a.rank} (${a.scientificName})`)
              .join(", ")}, which is too coarse to count occurrences for a genus.`,
      attempts,
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const key = best.acceptedKey ?? best.usageKey;
  const synonym = Boolean(best.acceptedKey && best.acceptedKey !== best.usageKey);

  let acceptedName = best.scientificName;
  if (synonym) {
    const accepted = await gbifJson(`${GBIF}/species/${best.acceptedKey}`);
    acceptedName = accepted?.canonicalName ?? accepted?.scientificName ?? null;
    await sleep(150);
  }

  return {
    name,
    resolved: true,
    kingdomHintUsed: best.kingdomHint,
    matchType: best.matchType,
    confidence: best.confidence,
    status: best.status,
    rank: best.rank,
    usageKey: best.usageKey,
    acceptedKey: key,
    acceptedName: synonym ? acceptedName : null,
    scientificName: best.scientificName,
    synonym,
    kingdom: best.kingdom,
    phylum: best.phylum,
    class: best.class,
    order: best.order,
    family: best.family,
    query: best.query,
    /** Every probe, including the homonyms that were rejected. */
    attempts,
    alternatives: candidates
      .slice(1)
      .map((c) => ({ kingdom: c.kingdom, key: c.acceptedKey ?? c.usageKey, name: c.scientificName, status: c.status, rank: c.rank })),
  };
}

/** Count georeferenced, present occurrences for a taxon key, globally or in a box. */
export async function countOccurrences(taxonKey, { bbox, datasetFacet = false } = {}) {
  const params = new URLSearchParams({
    taxonKey: String(taxonKey),
    limit: "0",
    hasCoordinate: "true",
    hasGeospatialIssue: "false",
    occurrenceStatus: "PRESENT",
  });
  if (bbox) params.set("geometry", bboxWkt(bbox));
  if (datasetFacet) {
    params.set("facet", "datasetKey");
    params.set("facetLimit", "20");
  }
  const url = `${GBIF}/occurrence/search?${params.toString()}`;
  const json = await gbifJson(url);
  if (!json) return { ok: false, url, count: null, datasetCount: null };
  return {
    ok: true,
    url,
    count: typeof json.count === "number" ? json.count : null,
    datasetCount: Array.isArray(json.facets?.[0]?.counts) ? json.facets[0].counts.length : null,
    datasetKeys: Array.isArray(json.facets?.[0]?.counts) ? json.facets[0].counts.map((c) => c.name) : null,
  };
}

/** WKT polygon for GBIF's `geometry` parameter. */
export function bboxWkt(bbox) {
  const { west, south, east, north } = bbox;
  return `POLYGON((${west} ${south},${east} ${south},${east} ${north},${west} ${north},${west} ${south}))`;
}

/** Trim a raw GBIF occurrence into the shape the app snapshot uses. */
export function trimOccurrence(raw) {
  if (typeof raw?.decimalLatitude !== "number" || typeof raw?.decimalLongitude !== "number") return null;
  return {
    key: raw.key ?? null,
    taxonKey: raw.taxonKey ?? null,
    scientificName: raw.scientificName ?? null,
    genus: raw.genus ?? null,
    lat: Math.round(raw.decimalLatitude * 1e5) / 1e5,
    lon: Math.round(raw.decimalLongitude * 1e5) / 1e5,
    year: raw.year ?? null,
    eventDate: raw.eventDate ?? null,
    country: raw.country ?? raw.countryCode ?? null,
    locality: raw.locality ?? raw.stateProvince ?? null,
    datasetKey: raw.datasetKey ?? null,
    datasetName: raw.datasetName ?? null,
    basisOfRecord: raw.basisOfRecord ?? null,
    recordedBy: raw.recordedBy ?? null,
    url: raw.key ? `https://gbif.org/occurrence/${raw.key}` : "https://www.gbif.org",
  };
}
