import { NextResponse } from "next/server";
import { haversineKm } from "@/lib/geo";

export const dynamic = "force-dynamic";

/**
 * GET /api/streetimagery?lat=&lon=
 *
 * Is there a real street-level photo at this point? Two optional providers:
 *
 *   Mapillary  MAPILLARY_TOKEN (free developer token)
 *   Google     GOOGLE_STREETVIEW_KEY, GOOGLE_MAPS_API_KEY or STREETVIEW_API_KEY
 *
 * With neither key the answer is `available: false` and the app keeps its
 * tile-based ground view. Keys never leave the server: the Google image is
 * proxied through /api/streetimagery/photo.
 *
 * A photo within 60 m is "available". A provider that has no coverage is not an
 * error; a provider that fails is reported in `notes` and is never treated as
 * coverage or as a lack of it.
 */
const MAX_DISTANCE_M = 60;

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

interface MapillaryFeature {
  id?: string;
  captured_at?: number;
  thumb_1024_url?: string;
  computed_geometry?: { coordinates?: [number, number] };
}

async function mapillary(lat: number, lon: number, key: string) {
  const pad = 0.003; // about 330 m at the equator, so a near photo is never missed
  const boxM = Math.round(haversineKm(lat, lon, lat + pad, lon) * 1000);
  const bbox = [lon - pad, lat - pad, lon + pad, lat + pad].join(",");
  const url = new URL("https://graph.mapillary.com/images");
  url.searchParams.set("access_token", key);
  url.searchParams.set("fields", "id,captured_at,thumb_1024_url,computed_geometry,compass_angle");
  url.searchParams.set("bbox", bbox);
  url.searchParams.set("limit", "25");
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    const detail = raw.slice(0, 200).replace(/access_token=[^&"]+/g, "access_token=***");
    throw new Error(`Mapillary answered HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  const body = (await response.json()) as { data?: MapillaryFeature[] };
  const seen = (body.data ?? []).length;
  const candidates = (body.data ?? [])
    .map((feature) => {
      const coords = feature.computed_geometry?.coordinates;
      if (!coords || !feature.thumb_1024_url) return null;
      const distanceM = Math.round(haversineKm(lat, lon, coords[1], coords[0]) * 1000);
      return { feature, distanceM };
    })
    .filter((entry): entry is { feature: MapillaryFeature; distanceM: number } => entry != null)
    .sort((a, b) => a.distanceM - b.distanceM);
  const best = candidates[0];
  if (!best || best.distanceM > MAX_DISTANCE_M) return { photo: null, seen, boxM };
  return {
    photo: {
      provider: "mapillary" as const,
      imageUrl: best.feature.thumb_1024_url!,
      capturedAt: best.feature.captured_at ? new Date(best.feature.captured_at).toISOString() : null,
      distanceM: best.distanceM,
      attribution: "Mapillary contributors",
      licence: "CC BY-SA 4.0",
      note: "A dated street-level photo near this point, not a live view.",
    },
    seen,
    boxM,
  };
}

async function google(lat: number, lon: number, key: string) {
  const metadata = new URL("https://maps.googleapis.com/maps/api/streetview/metadata");
  metadata.searchParams.set("location", `${lat},${lon}`);
  metadata.searchParams.set("source", "outdoor");
  metadata.searchParams.set("key", key);
  const response = await fetch(metadata, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!response.ok) throw new Error(`Street View metadata answered HTTP ${response.status}`);
  const body = (await response.json()) as { status?: string; date?: string; pano_id?: string; location?: { lat: number; lng: number } };
  if (body.status !== "OK") return null;
  const distanceM = body.location ? Math.round(haversineKm(lat, lon, body.location.lat, body.location.lng) * 1000) : 0;
  if (distanceM > MAX_DISTANCE_M) return null;
  const photo = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  return {
    provider: "google" as const,
    imageUrl: `/api/streetimagery/photo?${photo.toString()}`,
    capturedAt: body.date ? `${body.date}-01` : null,
    distanceM,
    attribution: "Google Street View",
    licence: "Google Street View terms",
    note: "A dated street-level photo near this point, not a live view.",
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "lat and lon must be finite and inside the map bounds." }, { status: 400 });
  }

  const gKey = googleKey();
  const mKey = mapillaryKey();
  if (!gKey && !mKey) {
    return NextResponse.json(
      {
        available: false,
        reason: "No Street View or Mapillary key is set, so the ground view uses terrain and imagery tiles.",
        providers: [],
      },
      { headers: { "cache-control": "public, max-age=300" } },
    );
  }

  const notes: string[] = [];
  if (mKey) {
    try {
      const result = await mapillary(lat, lon, mKey);
      if (result.photo) return NextResponse.json({ available: true, ...result.photo, notes }, { headers: { "cache-control": "public, max-age=600" } });
      notes.push(
        result.seen === 0
          ? `Mapillary returned no images at all inside a ${result.boxM} m box around this point. The request worked and the token was accepted, but Mapillary holds nothing here.`
          : `Mapillary found ${result.seen} images inside a ${result.boxM} m box, none within 60 m of this point.`,
      );
    } catch (error) {
      notes.push(`Mapillary check failed: ${(error as Error).message}.`);
    }
  }
  if (gKey) {
    try {
      const hit = await google(lat, lon, gKey);
      if (hit) return NextResponse.json({ available: true, ...hit, notes }, { headers: { "cache-control": "public, max-age=600" } });
      notes.push("Street View has no panorama within 60 m of this point.");
    } catch (error) {
      notes.push(`Street View check failed: ${(error as Error).message}.`);
    }
  }

  return NextResponse.json(
    {
      available: false,
      reason: "No street-level photo covers this point, so the ground view uses terrain and imagery tiles.",
      providers: [mKey ? "mapillary" : null, gKey ? "google" : null].filter(Boolean),
      notes,
    },
    { headers: { "cache-control": "public, max-age=300" } },
  );
}
