import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/streetimagery/photo?imageId=&size=
 * GET /api/streetimagery/photo?lat=&lon=[&heading=&pitch=&fov=]
 *
 * Streams one street-level image so the provider key never reaches the browser.
 * The Mapillary path is also what makes a panorama usable as a WebGL texture:
 * the bytes arrive same-origin, so the canvas is not tainted by CORS.
 *
 * `size` is 1024 or 2048, Mapillary's two useful thumbnail widths. Its
 * thumbnail URLs expire, so a fresh one is looked up for every request.
 */
function googleKey(): string | null {
  return (
    process.env.GOOGLE_STREETVIEW_KEY?.trim() ||
    process.env.GOOGLE_MAPS_API_KEY?.trim() ||
    process.env.STREETVIEW_API_KEY?.trim() ||
    null
  );
}

function mapillaryKey(): string | null {
  return process.env.MAPILLARY_TOKEN?.trim() || process.env.MAPILLARY_ACCESS_TOKEN?.trim() || null;
}

const number = (value: string | null, fallback: number, min: number, max: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

async function mapillary(imageId: string, size: "1024" | "2048") {
  const key = mapillaryKey();
  if (!key) return NextResponse.json({ error: "No Mapillary token is set." }, { status: 404 });

  const metadata = new URL(`https://graph.mapillary.com/${encodeURIComponent(imageId)}`);
  metadata.searchParams.set("access_token", key);
  metadata.searchParams.set("fields", size === "2048" ? "id,thumb_2048_url" : "id,thumb_1024_url");
  const metaResponse = await fetch(metadata, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!metaResponse.ok) {
    return NextResponse.json({ error: `Mapillary answered HTTP ${metaResponse.status}.` }, { status: 502 });
  }
  const meta = (await metaResponse.json()) as { thumb_2048_url?: string; thumb_1024_url?: string };
  const imageUrl = size === "2048" ? meta.thumb_2048_url : meta.thumb_1024_url;
  if (!imageUrl) return NextResponse.json({ error: "Mapillary returned no image URL." }, { status: 502 });

  const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(20_000) });
  if (!imageResponse.ok) {
    return NextResponse.json({ error: `The Mapillary image answered HTTP ${imageResponse.status}.` }, { status: 502 });
  }
  const body = await imageResponse.arrayBuffer();
  return new NextResponse(body, {
    headers: {
      "content-type": imageResponse.headers.get("content-type") ?? "image/jpeg",
      "cache-control": "public, max-age=3600, s-maxage=86400",
      "access-control-allow-origin": "*",
    },
  });
}

async function google(request: Request) {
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
        "access-control-allow-origin": "*",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: `Street View image failed: ${(error as Error).message}.` }, { status: 504 });
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const imageId = url.searchParams.get("imageId");
  if (imageId) {
    if (!/^\d{1,25}$/.test(imageId)) {
      return NextResponse.json({ error: "imageId must be a Mapillary image id." }, { status: 400 });
    }
    const size = url.searchParams.get("size") === "1024" ? "1024" : "2048";
    try {
      return await mapillary(imageId, size);
    } catch (error) {
      return NextResponse.json({ error: `The Mapillary image failed: ${(error as Error).message}.` }, { status: 504 });
    }
  }

  return google(request);
}
