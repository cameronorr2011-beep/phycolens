import { NextResponse } from "next/server";
import { readBloomNow, readBloomTrend, incompleteBloom } from "@/lib/predict/bloomnow";
import { validLatLon } from "@/lib/geo";

export const dynamic = "force-dynamic";

/**
 * GET /api/bloom?lat=&lon=
 * GET /api/bloom?lat=&lon=&trend=<YYYY-MM-DD>&ndci=<value>
 *
 * BLOOM NOW for one clicked point. It runs in its own Worker invocation because
 * this platform allows 18 subrequests per invocation and the habitat prediction
 * already spends most of them; one route cannot do both on a cold click. The
 * four-week trend gets a third invocation for the same reason: two scene reads
 * plus the search pass the cap on a cold click.
 *
 * The panel only calls this route when the water check lands on water, so there
 * is no second water check here: the JRC mask inside the bloom read decides
 * which pixels are water, and a window with none is reported as such. A failed
 * look-up returns an incomplete section with HTTP 200: it is a failure to look,
 * not a finding about the water.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ ok: false, error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }

  try {
    const trendDate = url.searchParams.get("trend");
    if (trendDate) {
      const ndci = Number(url.searchParams.get("ndci"));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(trendDate) || !Number.isFinite(ndci) || Math.abs(ndci) > 1) {
        return NextResponse.json(
          { ok: false, error: "trend needs a YYYY-MM-DD scene date and the current NDCI." },
          { status: 400 },
        );
      }
      const read = await readBloomTrend(coords.lat, coords.lon, trendDate, ndci);
      return NextResponse.json(read, {
        headers: {
          "cache-control":
            read.status === "incomplete" ? "no-store" : "public, max-age=60, s-maxage=120, stale-while-revalidate=300",
        },
      });
    }

    const bloom = await readBloomNow(coords.lat, coords.lon);
    // Never cache an incomplete read: a transient cap or timeout must not stick
    // to the point for the next reader.
    const headers =
      bloom.status === "incomplete"
        ? { "cache-control": "no-store" }
        : { "cache-control": "public, max-age=60, s-maxage=120, stale-while-revalidate=300" };
    return NextResponse.json(bloom, { headers });
  } catch (error) {
    return NextResponse.json(incompleteBloom(`The bloom look-up failed: ${(error as Error).message}`), {
      headers: { "cache-control": "no-store" },
    });
  }
}
