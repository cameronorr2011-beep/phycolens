import { NextResponse } from "next/server";
import { assessHabitat } from "@/lib/habitat-evidence";
import { parseBBox } from "@/lib/sources";
import { validLatLon } from "@/lib/geo";
import { USGS_CAPS } from "@/lib/usgs-water";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * GET /api/habitat-evidence?lat=&lon[&bbox=][&radiusKm=][&from=][&to=][&maxCloud=]
 *
 * The one call the UI needs: which of GBIF, USGS and Sentinel-2 answered, the
 * values they returned with their timestamps, what is missing, and a confidence
 * that counts the sources that actually produced values.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const budget = rateLimit(`habitat:${await fingerprint(request, "habitat")}`, 20, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many habitat-evidence requests from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }

  let bbox = null;
  const bboxRaw = url.searchParams.get("bbox");
  if (bboxRaw) {
    const parsed = parseBBox(bboxRaw);
    if (!parsed.ok) return NextResponse.json({ error: parsed.message }, { status: 400 });
    bbox = parsed.bbox;
  }

  const radiusRaw = url.searchParams.get("radiusKm");
  const radiusKm = radiusRaw == null || radiusRaw === "" ? undefined : Number(radiusRaw);
  if (radiusKm != null && (!Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > USGS_CAPS.maxRadiusKm)) {
    return NextResponse.json({ error: `radiusKm must be between 1 and ${USGS_CAPS.maxRadiusKm}.` }, { status: 400 });
  }

  const maxCloudRaw = url.searchParams.get("maxCloud");
  const maxCloudPct = maxCloudRaw == null || maxCloudRaw === "" ? undefined : Number(maxCloudRaw);
  if (maxCloudPct != null && (!Number.isFinite(maxCloudPct) || maxCloudPct <= 0 || maxCloudPct > 100)) {
    return NextResponse.json({ error: "maxCloud must be a percentage between 1 and 100." }, { status: 400 });
  }

  const result = await assessHabitat({
    lat: coords.lat,
    lon: coords.lon,
    bbox,
    radiusKm,
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    maxCloudPct,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.kind, source: result.error.source },
      { status: result.error.status },
    );
  }

  return NextResponse.json(result, {
    headers: { "cache-control": "public, max-age=120, s-maxage=600, stale-while-revalidate=1200" },
  });
}
