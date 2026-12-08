/**
 * Name resolution through the GBIF backbone.
 *
 * "Every strain ever" cannot be listed — there are hundreds of thousands of
 * strains and most are in no database. What can be done honestly is resolve a
 * name a person types against the GBIF backbone, and say plainly whether it has
 * a written profile, is known to the backbone but has no profile, or does not
 * resolve at all.
 */
import { PROFILED_TAXA, TRAITS } from "./traits";
import type { ResolvedTaxon } from "./types";

interface GbifMatch {
  usageKey?: number;
  scientificName?: string;
  canonicalName?: string;
  rank?: string;
  status?: string;
  confidence?: number;
  matchType?: string;
  kingdom?: string;
  phylum?: string;
  note?: string;
}

export async function resolveTaxonName(query: string): Promise<ResolvedTaxon> {
  const clean = query.trim();
  if (!clean) {
    return { query, status: "unresolvable", match: null, message: "No name was supplied." };
  }

  const profiled = PROFILED_TAXA.find((trait) => trait.name.toLowerCase() === clean.toLowerCase() || trait.targetKey === clean.toLowerCase());
  if (profiled) {
    return {
      query,
      status: "profiled",
      match: {
        scientificName: profiled.name,
        canonicalName: profiled.name,
        rank: profiled.rank,
        key: profiled.gbifKey,
        kingdom: null,
        phylum: null,
        confidence: 100,
        note: "Matched locally against the written profiles.",
        url: `/api/species/${profiled.gbifKey}`,
      },
      message: `${profiled.name} has a written profile (${profiled.citedClaims} cited claims). Its traits are used in the ranking.`,
    };
  }

  const url = `https://api.gbif.org/v1/species/match?name=${encodeURIComponent(clean)}&verbose=false`;
  let match: GbifMatch | null = null;
  let failure: string | null = null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
    if (!response.ok) failure = `GBIF species/match answered HTTP ${response.status}`;
    else match = (await response.json()) as GbifMatch;
  } catch (error) {
    failure = (error as Error).name === "TimeoutError" ? "GBIF species/match timed out" : (error as Error).message;
  }

  if (failure || !match) {
    return { query, status: "unresolvable", match: null, message: `Name resolution failed, which is not the same as "not a taxon": ${failure ?? "no answer"}.` };
  }

  const confidence = typeof match.confidence === "number" ? match.confidence : null;
  const resolved = Boolean(match.usageKey && match.matchType !== "NONE" && (confidence == null || confidence >= 80));
  const canonical = match.canonicalName ?? null;
  const known = canonical ? TRAITS.find((trait) => trait.name.toLowerCase() === canonical.toLowerCase()) : null;

  return {
    query,
    status: resolved ? (known ? "profiled" : "catalogue-only") : "unresolvable",
    match: {
      scientificName: match.scientificName ?? null,
      canonicalName: canonical,
      rank: match.rank ?? null,
      key: match.usageKey ?? null,
      kingdom: match.kingdom ?? null,
      phylum: match.phylum ?? null,
      confidence,
      note: match.note ?? match.matchType ?? null,
      url: match.usageKey ? `https://api.gbif.org/v1/species/${match.usageKey}` : null,
    },
    message: resolved
      ? known
        ? `${canonical} resolves in the GBIF backbone and has a written profile.`
        : `${canonical} resolves in the GBIF backbone. No written profile exists, so it is catalogue-only: it can be scored from records and traits, and no profile page is implied.`
      : `GBIF did not resolve "${query}" to a single accepted taxon${confidence != null ? ` (best confidence ${confidence}%)` : ""}. It is reported as unresolvable rather than guessed.`,
  };
}
