import { NextResponse } from "next/server";
import { findStreetPhoto } from "@/lib/photos";

export const dynamic = "force-dynamic";

/**
 * GET /api/streetimagery?lat=&lon=
 *
 * Is there a real street-level photo at this point? Providers are tried in
 * order, and the first real photo within 500 m wins:
 *
 *   KartaView  keyless and open (api.kartaview.org)
 *   Mapillary  MAPILLARY_TOKEN (a client token, not a client secret)
 *   Google     GOOGLE_STREETVIEW_KEY, GOOGLE_MAPS_API_KEY or STREETVIEW_API_KEY
 *
 * With no photo the answer is `available: false`, the reason names the
 * distance searched, and the app keeps its tile-based ground view. A provider
 * that has no coverage is not an error; a provider that fails is reported in
 * `notes` and is never treated as coverage or as a lack of it. No photo from
 * another place is ever returned as this point.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "lat and lon must be finite and inside the map bounds." }, { status: 400 });
  }

  const lookup = await findStreetPhoto(lat, lon);
  const providers = lookup.attempts.filter((attempt) => attempt.status !== "skipped").map((attempt) => attempt.provider);
  const notes = lookup.attempts.map((attempt) => attempt.detail);

  if (lookup.photo) {
    return NextResponse.json(
      {
        available: true,
        ...lookup.photo,
        radiusM: lookup.radiusM,
        providers,
        notes,
        attempts: lookup.attempts,
      },
      { headers: { "cache-control": "public, max-age=600" } },
    );
  }

  return NextResponse.json(
    {
      available: false,
      reason: `No street-level photo within ${lookup.radiusM} m of this point, so the ground view uses terrain and imagery tiles.`,
      radiusM: lookup.radiusM,
      providers,
      notes,
      attempts: lookup.attempts,
    },
    { headers: { "cache-control": "public, max-age=300" } },
  );
}
