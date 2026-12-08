import { NextResponse } from "next/server";
import { reverseWater } from "@/lib/nominatim";

export const dynamic = "force-dynamic";

/**
 * Reverse lookup of the OSM water polygon under a click.
 *
 * layer=natural is essential: without it, a point in Lake Tahoe resolves to
 * Placer County. Administrative boundaries are refused rather than drawn as a
 * lake. The client computes the spherical area from the real polygon.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return NextResponse.json(
      { error: "lat and lon must be finite and inside the map bounds" },
      { status: 400 },
    );
  }

  try {
    const data = await reverseWater(lat, lon);
    const type = data.geojson?.type;
    if (type !== "Polygon" && type !== "MultiPolygon") {
      return NextResponse.json({ polygon: null, reason: `Nominatim returned ${type ?? "no geometry"}` });
    }
    if (data.category === "boundary" || data.type === "administrative") {
      return NextResponse.json({
        polygon: null,
        reason: "Nominatim matched an administrative boundary, not a water body",
      });
    }

    return NextResponse.json(
      {
        osmType: data.osm_type ?? null,
        osmId: data.osm_id ?? null,
        name: data.namedetails?.name ?? data.name ?? null,
        displayName: data.display_name ?? null,
        kind: data.type ?? null,
        tags: {
          ...(data.extratags ?? {}),
          ...(data.category ? { [data.category]: data.type ?? "water" } : {}),
        },
        geojson: data.geojson,
        fetchedAt: new Date().toISOString(),
        source: "OpenStreetMap via Nominatim reverse geocoding",
      },
      { headers: { "cache-control": "public, max-age=600" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: "Water lookup failed", detail: (error as Error).message },
      { status: 504, headers: { "cache-control": "no-store" } },
    );
  }
}
