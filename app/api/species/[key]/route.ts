import { NextResponse } from "next/server";
import { speciesKeys, speciesProfile } from "@/lib/species/catalog";
import { explainSpecies } from "@/lib/explain";

/**
 * GET /api/species/<gbif-key> — one editorial profile, with its status.
 *
 * Read-only. The status is repeated at the top level so a caller can gate on it
 * without walking into the profile: "draft" means no person has reviewed it yet,
 * and its biology fields are exactly the cited ones (or null).
 *
 * A profile is never assembled here; it is the committed file from
 * data/species/<key>.json. If it is not in the catalogue this answers 404 rather
 * than searching GBIF, because an unreviewed profile generated on demand would
 * be a different thing from a reviewed, committed one.
 *
 * `?plain=1` adds a short field note written from the profile's own facts, by
 * Groq when a key is set and by the template otherwise. The profile itself is
 * never rewritten.
 */
export async function GET(request: Request, context: { params: Promise<{ key: string }> }) {
  const { key } = await context.params;

  if (!/^\d{1,12}$/.test(key)) {
    return NextResponse.json(
      { error: "A GBIF key is a positive integer, e.g. /api/species/3201505.", knownKeys: speciesKeys() },
      { status: 400 },
    );
  }

  const profile = speciesProfile(key);
  if (!profile) {
    return NextResponse.json(
      {
        error: `No profile for GBIF key ${key}. Only accepted keys in data/target-taxa.json have profiles.`,
        knownKeys: speciesKeys(),
      },
      { status: 404 },
    );
  }

  const plain = new URL(request.url).searchParams.get("plain") === "1" ? await explainSpecies(profile) : null;

  return NextResponse.json(
    {
      key: profile.gbifKey,
      status: profile.status,
      plain,
      reviewed: profile.reviewed,
      reviewer: profile.reviewer,
      reviewedAt: profile.reviewedAt,
      profile,
      meta: {
        note:
          profile.status === "draft"
            ? "Draft: generated from GBIF data and cited sources, not yet reviewed by a person."
            : `Status ${profile.status}: see reviewer and reviewedAt.`,
        biologyFieldsNull: Object.entries(profile.biology)
          .filter(([, value]) => value == null)
          .map(([field]) => field),
      },
    },
    {
      headers: {
        "cache-control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
      },
    },
  );
}
