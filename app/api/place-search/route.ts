import { NextResponse } from "next/server";
import { searchPlaces } from "@/lib/place-search";

export const dynamic = "force-dynamic";

/**
 * GET /api/place-search?q=
 *
 * One typed place, submit-only. No autocomplete: Nominatim's policy is one
 * request per second and no suggestion stream, and the input fires on Enter or
 * the Search button only.
 *
 * An empty `hits` list is an honest "no place matched". A 502 means the lookup
 * itself failed, and the client must not move the map in either case.
 */
export async function GET(request: Request) {
  const query = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (query.length < 2) {
    return NextResponse.json({ error: "Type at least two characters." }, { status: 400 });
  }
  if (query.length > 160) {
    return NextResponse.json({ error: "That search is too long. Use a shorter place name." }, { status: 400 });
  }

  try {
    const result = await searchPlaces(query);
    return NextResponse.json(
      {
        query: result.query,
        hits: result.hits,
        source: result.source,
        cached: result.cached,
        elapsedMs: result.elapsedMs,
        attribution: "Addresses and places by OpenStreetMap Nominatim (ODbL). US ZIP centres by Zippopotam.us.",
      },
      { headers: { "cache-control": "public, max-age=600, s-maxage=3600" } },
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: `The place lookup failed: ${(error as Error).message}. The map did not move.`,
        hits: [],
      },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
