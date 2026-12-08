import { NextResponse } from "next/server";
import { geocode } from "@/lib/nominatim";

export const dynamic = "force-dynamic";

/** Submit-only place search. Nominatim's policy is <=1 request/second, no autocomplete. */
export async function GET(request: Request) {
  const query = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (query.length < 2) {
    return NextResponse.json({ error: "Search needs at least two characters" }, { status: 400 });
  }
  if (query.length > 160) {
    return NextResponse.json({ error: "Search query is too long" }, { status: 400 });
  }

  try {
    const results = await geocode(query);
    return NextResponse.json(
      { query, results, attribution: "Search by OpenStreetMap Nominatim · ODbL" },
      { headers: { "cache-control": "public, max-age=86400" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: "Place search failed", detail: (error as Error).message },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
