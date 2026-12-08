import { NextResponse } from "next/server";
import { fetchUsgsWater, USGS_CAPS } from "@/lib/usgs-water";
import { validLatLon } from "@/lib/geo";
import { fingerprint, rateLimit } from "@/lib/api";
import { parseBBox } from "@/lib/water/bbox";
import { waterAt } from "@/lib/water";

export const dynamic = "force-dynamic";

/**
 * GET /api/water — one path, two questions, because both branches added it.
 *
 *   ?bbox=west,south,east,north   every water body the tiles publish in the box,
 *                                 each with its OSM class, JRC season class and
 *                                 months of water, and a dated Sentinel-2 status.
 *                                 Optional: max (≤200), enrich (≤20), days
 *                                 (≤365), cloud (max scene cloud %), zoom (0–14).
 *
 *   ?lat=&lon=[&radiusKm=]        USGS gauges near a point and their recent water
 *                                 temperature, turbidity, dissolved oxygen and
 *                                 specific conductance. "No gauge within N km" is
 *                                 a normal 200 answer with status "no_gauge", not
 *                                 an error and not a zero.
 *
 * The two forms are distinguished by which parameter is present, so an existing
 * caller of either contract keeps working unchanged. Both report their caps and
 * both leave an unanswerable field null rather than filling it in.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);

  const rawBbox = url.searchParams.get("bbox");
  if (rawBbox != null && rawBbox !== "") return waterBodies(url, rawBbox);

  if (url.searchParams.get("lat") != null || url.searchParams.get("lon") != null) return usgsGauges(request, url);

  return NextResponse.json(
    {
      error:
        "Provide ?bbox=west,south,east,north for water bodies, or ?lat=&lon=[&radiusKm=] for USGS gauges.",
    },
    { status: 400 },
  );
}

function intParam(url: URL, key: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(key);
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

async function waterBodies(url: URL, rawBbox: string): Promise<Response> {
  const bbox = parseBBox(rawBbox);
  if (!bbox) {
    return NextResponse.json(
      { error: "Provide ?bbox=west,south,east,north with west < east and south < north (|lat| ≤ 85)." },
      { status: 400 },
    );
  }

  try {
    const result = await waterAt(bbox, {
      maxBodies: intParam(url, "max", 60, 1, 200),
      enrich: intParam(url, "enrich", 8, 0, 20),
      daysBack: intParam(url, "days", 120, 1, 365),
      maxCloudPct: intParam(url, "cloud", 40, 1, 100),
      zoom: url.searchParams.get("zoom") ? intParam(url, "zoom", 10, 0, 14) : undefined,
    });
    return NextResponse.json(result, {
      headers: {
        "cache-control": "public, max-age=60, s-maxage=600, stale-while-revalidate=3600",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Water lookup failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

async function usgsGauges(request: Request, url: URL): Promise<Response> {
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
