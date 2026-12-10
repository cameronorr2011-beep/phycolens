import { NextResponse } from "next/server";
import { NICHE_SPECIES, buildNichePayload, nicheSpeciesByQuery } from "@/lib/niche";

export const dynamic = "force-dynamic";

/**
 * GET /api/species/niche?species=<id>
 *
 * One species, one answer: its 5° environment layer and its cleaned records,
 * kept separate. The payload carries the WOA18 provenance and the exact
 * source URLs, so the panel can name where the numbers came from.
 *
 * This is a new route. /api/predict keeps its existing shape; nothing here
 * changes a score or a weight.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("species") ?? "";
  const species = nicheSpeciesByQuery(id);
  if (!species) {
    return NextResponse.json(
      {
        ok: false,
        error: id
          ? `Unknown species "${id}". Use one of the listed ids or names, for example tisochrysis-lutea or Tisochrysis lutea.`
          : "Provide ?species=<id or name>, for example tisochrysis-lutea or Tisochrysis lutea.",
        species: NICHE_SPECIES.map((entry) => ({ id: entry.id, label: entry.label, kind: entry.kind })),
      },
      { status: id ? 404 : 400, headers: { "cache-control": "no-store" } },
    );
  }

  try {
    const payload = buildNichePayload(species);
    return NextResponse.json(payload, {
      headers: { "cache-control": "public, max-age=600, s-maxage=3600, stale-while-revalidate=86400" },
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: `Niche layer failed: ${(error as Error).message}` },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }
}
