import { NextResponse } from "next/server";
import { resolveTaxonName } from "@/lib/predict/resolve";
import { TRAITS } from "@/lib/predict/traits";

export const dynamic = "force-dynamic";

/**
 * GET /api/taxon?name=Microcystis       — resolve one name
 * GET /api/taxon?q=micro                 — list genus-rank backbone matches
 *
 * The catalogue is not a file we ship: the complete, keyless genus list is the
 * GBIF backbone itself, asked on demand. Copying it into the repo would freeze
 * it and grow past any sensible bundle. What this route adds is the label that
 * matters — profiled, catalogue-only, or unresolvable — so the UI never implies
 * a written profile where none exists.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const name = url.searchParams.get("name");
  const q = url.searchParams.get("q");

  if (name) {
    const resolved = await resolveTaxonName(name);
    return NextResponse.json(resolved, { headers: { "cache-control": "public, max-age=300, s-maxage=3600" } });
  }

  if (!q || q.trim().length < 2) {
    return NextResponse.json(
      {
        error: "Provide ?name=<full name> to resolve one taxon, or ?q=<partial name> (2+ characters) to list genus matches.",
      },
      { status: 400 },
    );
  }

  const gbif = `https://api.gbif.org/v1/species/search?q=${encodeURIComponent(q.trim())}&rank=GENUS&status=ACCEPTED&limit=8`;
  try {
    const response = await fetch(gbif, { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
    if (!response.ok) {
      return NextResponse.json({ error: `GBIF species search answered HTTP ${response.status}` }, { status: 502 });
    }
    const data = (await response.json()) as { results?: { key?: number; canonicalName?: string; kingdom?: string; phylum?: string; rank?: string }[] };
    const matches = (data.results ?? []).map((row) => {
      const profiled = row.canonicalName ? TRAITS.find((trait) => trait.name.toLowerCase() === row.canonicalName!.toLowerCase()) : null;
      return {
        key: row.key ?? null,
        name: row.canonicalName ?? null,
        rank: row.rank ?? null,
        kingdom: row.kingdom ?? null,
        phylum: row.phylum ?? null,
        status: profiled ? ("profiled" as const) : ("catalogue-only" as const),
      };
    });
    return NextResponse.json(
      {
        query: q,
        count: matches.length,
        matches,
        note: "Genus-rank matches from the GBIF backbone. A match here is catalogue-only unless the genus has a written profile at /api/species.",
        source: "https://api.gbif.org/v1/species/search",
      },
      { headers: { "cache-control": "public, max-age=600, s-maxage=86400" } },
    );
  } catch (error) {
    return NextResponse.json({ error: `GBIF species search failed: ${(error as Error).message}` }, { status: 502 });
  }
}
