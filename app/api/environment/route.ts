import { NextResponse } from "next/server";
import { fetchEnvironment } from "@/lib/env";
import { validLatLon } from "@/lib/geo";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }

  const { snapshot, error } = await fetchEnvironment(coords.lat, coords.lon);
  if (!snapshot) {
    return NextResponse.json({ error: error ?? "Live environmental data unavailable." }, { status: 502 });
  }

  return NextResponse.json(
    { environment: snapshot },
    { headers: { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600" } },
  );
}
