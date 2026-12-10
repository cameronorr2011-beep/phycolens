import { NextResponse } from "next/server";
import { validLatLon } from "@/lib/geo";
import { readWeatherLayers } from "@/lib/live/layers";

export const dynamic = "force-dynamic";

/**
 * GET /api/weather/layers?lat=&lon=
 *
 * Wind, gusts, air temperature and rain; ocean current speed and direction,
 * wave height and sea-surface temperature; and 24 hourly rows. Every source is
 * keyless (see lib/live/endpoints.ts). Each value carries its own timestamp and
 * source name in the body, and the panel prints both.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ ok: false, error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }
  try {
    const layers = await readWeatherLayers(coords.lat, coords.lon);
    return NextResponse.json(layers, { headers: { "cache-control": "public, max-age=300" } });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: `The conditions read failed: ${(error as Error).message}`,
        lat: coords.lat,
        lon: coords.lon,
      },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }
}
