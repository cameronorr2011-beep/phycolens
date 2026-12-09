import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/streetimagery/photo?lat=&lon=[&heading=&pitch=&fov=]
 *
 * Streams one Google Street View still so the API key never reaches the
 * browser. Returns 404 when no Street View key is configured, which is the same
 * answer a missing panorama gives: this surface falls back to tiles either way.
 */
function googleKey(): string | null {
  return (
    process.env.GOOGLE_STREETVIEW_KEY?.trim() ||
    process.env.GOOGLE_MAPS_API_KEY?.trim() ||
    process.env.STREETVIEW_API_KEY?.trim() ||
    null
  );
}

const number = (value: string | null, fallback: number, min: number, max: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

export async function GET(request: Request) {
  const key = googleKey();
  if (!key) return NextResponse.json({ error: "No Street View key is set." }, { status: 404 });

  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "lat and lon must be finite and inside the map bounds." }, { status: 400 });
  }

  const photo = new URL("https://maps.googleapis.com/maps/api/streetview");
  photo.searchParams.set("size", "1024x512");
  photo.searchParams.set("location", `${lat},${lon}`);
  photo.searchParams.set("heading", String(number(url.searchParams.get("heading"), 0, 0, 360)));
  photo.searchParams.set("pitch", String(number(url.searchParams.get("pitch"), 0, -90, 90)));
  photo.searchParams.set("fov", String(number(url.searchParams.get("fov"), 80, 10, 120)));
  photo.searchParams.set("key", key);

  try {
    const response = await fetch(photo, { signal: AbortSignal.timeout(20_000), cache: "no-store" });
    if (!response.ok) {
      return NextResponse.json({ error: `Street View image answered HTTP ${response.status}.` }, { status: 502 });
    }
    const body = await response.arrayBuffer();
    return new NextResponse(body, {
      headers: {
        "content-type": response.headers.get("content-type") ?? "image/jpeg",
        "cache-control": "public, max-age=3600, s-maxage=86400",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: `Street View image failed: ${(error as Error).message}.` }, { status: 504 });
  }
}
