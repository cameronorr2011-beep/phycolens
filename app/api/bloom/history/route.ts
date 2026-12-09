import { NextResponse } from "next/server";
import { readHistoryMonth } from "@/lib/predict/bloomnow";
import { validLatLon } from "@/lib/geo";

export const dynamic = "force-dynamic";

/**
 * GET /api/bloom/history?lat=&lon=&month=YYYY-MM
 *
 * One month of BLOOM HISTORY: the best clear Sentinel-2 scene in that month,
 * read the same way as BLOOM NOW (B04, B05, B08, JRC water mask, 3 km window).
 * The panel calls this once per month, each in its own Worker invocation,
 * because 24 scene reads cannot fit in the 18-subrequest cap.
 *
 * A month that is over is a fact that does not change, so a measured month is
 * cached for a day. A failed read is never cached: a timeout must not stick.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ ok: false, error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }
  const month = url.searchParams.get("month") ?? "";
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return NextResponse.json({ ok: false, error: "month must look like YYYY-MM." }, { status: 400 });
  }

  const read = await readHistoryMonth(coords.lat, coords.lon, month);
  const headers =
    read.status === "incomplete"
      ? { "cache-control": "no-store" }
      : read.status === "measured"
        ? { "cache-control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800" }
        : { "cache-control": "public, max-age=600, s-maxage=3600" };
  return NextResponse.json({ ok: true, ...read }, { headers });
}
