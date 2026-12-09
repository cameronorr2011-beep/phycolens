import { NextResponse } from "next/server";
import { speciesIndex } from "@/lib/species/catalog";

export const dynamic = "force-static";

/**
 * GET /api/species — the index of species profiles.
 *
 * Read-only by design: no writes, no moderation, no auth. It lists what exists
 * with each profile's status and record count, so a reader can see at a glance
 * which profiles are still drafts. The profiles themselves are at
 * /api/species/<gbif-key>.
 */
export async function GET() {
  const index = speciesIndex;
  return NextResponse.json(
    {
      count: index.taxa.length,
      generatedAt: index.generatedAt,
      counts: index.counts,
      rules: index.rules,
      taxa: index.taxa.map((entry) => ({
        gbifKey: entry.gbifKey,
        targetKey: entry.targetKey,
        scientificName: entry.scientificName,
        canonicalName: entry.canonicalName,
        rank: entry.rank,
        status: entry.status,
        reviewed: entry.reviewed,
        globalGeoreferencedRecords: entry.globalGeoreferencedRecords,
        countryCount: entry.countryCount,
        citedClaims: entry.citedClaims,
        biologyFieldsWithSources: entry.biologyFieldsWithSources,
        url: `/api/species/${entry.gbifKey}`,
      })),
      meta: {
        note: "Editorial profiles built from GBIF data plus hand-curated citations. Status draft means a person has not reviewed it yet; nothing here is published prose.",
        sources: ["GBIF species and occurrence API", "citations stored in each profile"],
      },
    },
    {
      headers: {
        "cache-control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
      },
    },
  );
}
