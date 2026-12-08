import { NextResponse } from "next/server";
import { fetchUsgsWater, USGS_CAPS } from "@/lib/usgs-water";
import { validLatLon } from "@/lib/geo";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * GET /api/water?lat=&lon=[&radiusKm=]
 *
 * USGS gauges near a point and their recent water temperature, turbidity,
 * dissolved oxygen and specific conductance. "No gauge within N km" is a normal
 * 200 answer with status "no_gauge", not an error and not a zero.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const budget = rateLimit(`water:${await fingerprint(request, "water")}`, 40, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many water-data queries from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }

  const radiusRaw = url.searchParams.get("radiusKm");
  const radiusKm = radiusRaw == null || radiusRaw === "" ? undefined : Number(radiusRaw);
  if (radiusKm != null && (!Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > USGS_CAPS.maxRadiusKm)) {
    return NextResponse.json({ error: `radiusKm must be between 1 and ${USGS_CAPS.maxRadiusKm}.` }, { status: 400 });
  }

  const result = await fetchUsgsWater({ lat: coords.lat, lon: coords.lon, radiusKm });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.kind, source: result.error.source, meta: result.meta },
      { status: result.error.status, headers: result.error.retryAfterSeconds ? { "retry-after": String(result.error.retryAfterSeconds) } : undefined },
    );
  }

  return NextResponse.json(
    { water: result.data, meta: result.meta, warnings: result.warnings },
    { headers: { "cache-control": "public, max-age=120, s-maxage=300, stale-while-revalidate=600" } },
  );
}
