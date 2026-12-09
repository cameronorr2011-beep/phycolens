import { NextResponse } from "next/server";
import { readSourceChecks } from "@/lib/predict/sources";
import { validLatLon } from "@/lib/geo";

export const dynamic = "force-dynamic";

/**
 * GET /api/sources?lat=&lon=&wet=1
 * GET /api/sources?lat=&lon=&wet=0&reason=<why>
 *
 * Three keyless science reads for one click: chlorophyll-a, depth and nearby
 * observations. It runs in its own Worker invocation, like /api/bloom, so a
 * slow or dead source cannot delay or break the habitat score.
 *
 * `wet=1` means the coordinates are water (the click or the nearest wet pixel).
 * `wet=0` returns three "not-read" checks with the reason, without any upstream
 * request. A timeout or an empty answer is also a status, never a zero.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ ok: false, error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }

  const wet = url.searchParams.get("wet") !== "0";
  const reason = url.searchParams.get("reason")?.slice(0, 220) || undefined;

  try {
    const section = await readSourceChecks({ ...coords, wet, reason });
    return NextResponse.json(section, {
      headers: {
        "cache-control": wet ? "public, max-age=300, s-maxage=600, stale-while-revalidate=900" : "no-store",
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        point: coords,
        checkedAt: new Date().toISOString(),
        checks: [],
        summary: `The source check failed: ${(error as Error).message}. This is a lookup failure, not a finding about the water.`,
        note: "No value is shown rather than a guessed one.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  }
}
