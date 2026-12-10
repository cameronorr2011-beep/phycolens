import { NextResponse } from "next/server";
import { isFieldLayer, type FieldBbox } from "@/lib/live/field";
import { readField } from "@/lib/live/field-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/weather/field?layer=wind|temperature|currents&bbox=w,s,e,n&zoom=z
 *
 * One batched, keyless Open-Meteo request for about 48–80 grid points. Every
 * point is cached for 30 minutes on the server; the response is cacheable for
 * 30 minutes at the edge. The browser asks once per view, never per frame.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const layer = url.searchParams.get("layer");
  if (!isFieldLayer(layer)) {
    return NextResponse.json({ ok: false, error: "layer must be wind, temperature or currents." }, { status: 400 });
  }
  const raw = url.searchParams.get("bbox") ?? "";
  const parts = raw.split(",").map((value) => Number(value.trim()));
  if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value))) {
    return NextResponse.json({ ok: false, error: "bbox must be west,south,east,north." }, { status: 400 });
  }
  const [west, south, east, north] = parts;
  if (Math.abs(west) > 180 || Math.abs(east) > 180 || Math.abs(south) > 85 || Math.abs(north) > 85) {
    return NextResponse.json({ ok: false, error: "bbox is outside the supported latitude or longitude range." }, { status: 400 });
  }
  const zoom = Number(url.searchParams.get("zoom") ?? "2");
  const width = Number(url.searchParams.get("width") ?? "1280");
  const answer = await readField(
    layer,
    [west, south, east, north] as FieldBbox,
    Number.isFinite(zoom) ? zoom : 2,
    fetch,
    Number.isFinite(width) ? width : 1280,
  );
  return NextResponse.json(answer, {
    headers: {
      "cache-control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600",
    },
  });
}
