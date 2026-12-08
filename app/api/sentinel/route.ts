import { NextResponse } from "next/server";
import { fetchSentinelArea } from "@/lib/sentinel2";
import { parseBBox } from "@/lib/sources";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * GET /api/sentinel?bbox=west,south,east,north[&from=YYYY-MM-DD][&to=YYYY-MM-DD][&maxCloud=]
 *
 * Most recent low-cloud Sentinel-2 L2A scene covering the searched box, read
 * through HTTP range requests, with the NDWI water mask and NDCI bloom signal.
 * When no scene qualifies, the response says so and repeats the range searched.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const budget = rateLimit(`sentinel:${await fingerprint(request, "sentinel")}`, 20, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many Sentinel-2 queries from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const parsed = parseBBox(url.searchParams.get("bbox"));
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.message }, { status: 400 });
  }

  const maxCloudRaw = url.searchParams.get("maxCloud");
  const maxCloudPct = maxCloudRaw == null || maxCloudRaw === "" ? undefined : Number(maxCloudRaw);
  if (maxCloudPct != null && (!Number.isFinite(maxCloudPct) || maxCloudPct <= 0 || maxCloudPct > 100)) {
    return NextResponse.json({ error: "maxCloud must be a percentage between 1 and 100." }, { status: 400 });
  }

  const result = await fetchSentinelArea({
    bbox: parsed.bbox,
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    maxCloudPct,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.kind, source: result.error.source, meta: result.meta },
      { status: result.error.status, headers: result.error.retryAfterSeconds ? { "retry-after": String(result.error.retryAfterSeconds) } : undefined },
    );
  }

  return NextResponse.json(
    { sentinel2: result.data, meta: result.meta, warnings: result.warnings },
    { headers: { "cache-control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600" } },
  );
}
