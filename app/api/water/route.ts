import { NextResponse } from "next/server";
import { parseBBox } from "@/lib/water/bbox";
import { waterAt } from "@/lib/water";

export const dynamic = "force-dynamic";

function intParam(url: URL, key: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(key);
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * GET /api/water?bbox=west,south,east,north
 *
 * Every body of water the tiles publish in the box, each with its OSM class,
 * JRC season class and months of water, and a Sentinel-2 current status that
 * carries the scene date. Fields that a source could not answer are null, and
 * `cap` says when the answer was truncated.
 *
 * Optional: max (bodies, ≤200), enrich (lookups, ≤20), days (Sentinel-2
 * lookback, ≤365), cloud (max scene cloud %), zoom (tile zoom 0–14).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const bbox = parseBBox(url.searchParams.get("bbox"));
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
