import { NextResponse } from "next/server";
import { haversineKm } from "@/lib/geo";
import { findStreetPhoto } from "@/lib/photos";
import { mapillaryToken } from "@/lib/photos/mapillary";

export const dynamic = "force-dynamic";

/**
 * GET /api/streetimagery?lat=&lon=[&radius=][&imageId=]
 *
 * Is there a real street-level photo near this point, and can it be stepped
 * through? KartaView and Google still answer as flat photos through
 * `findStreetPhoto`. On top of that, Mapillary is asked first for a 360°
 * panorama, because only a spherical photo can be turned into a sphere:
 *
 *   - a panorama within the radius wins, even if a flat photo is nearer;
 *   - otherwise the first real flat photo from KartaView, Mapillary or Google
 *     is returned, with its credit lines unchanged;
 *   - a miss names the distance searched and lists the nearest photos, so the
 *     screen can show real alternatives instead of an empty frame.
 *
 * `imageId` opens one Mapillary photo and its sequence. That is what the step
 * buttons use; it never invents a photo.
 */
const DEFAULT_RADIUS_M = 500;
const MAX_RADIUS_M = 500;
// Mapillary requires a bbox under 0.01 square degrees. 0.0045° is about 500 m
// across at the equator, so one search covers the point and its near misses.
const SEARCH_PAD_DEG = 0.0045;
const NEARBY_LIMIT = 6;
const SEQUENCE_LIMIT = 400;
const FIELDS =
  "id,captured_at,thumb_1024_url,thumb_2048_url,computed_geometry,geometry,is_pano,compass_angle,computed_compass_angle,sequence,creator";
const SEQUENCE_FIELDS =
  "id,captured_at,computed_geometry,geometry,is_pano,compass_angle,computed_compass_angle";

interface MapillaryFeature {
  id?: string;
  captured_at?: number;
  thumb_1024_url?: string;
  thumb_2048_url?: string;
  computed_geometry?: { coordinates?: [number, number] };
  geometry?: { coordinates?: [number, number] };
  is_pano?: boolean;
  compass_angle?: number | null;
  computed_compass_angle?: number | null;
  sequence?: string;
  creator?: { username?: string };
}

interface MapillaryHit {
  feature: MapillaryFeature;
  lat: number;
  lon: number;
  distanceM: number;
}

interface Pano {
  provider: "mapillary";
  providerLabel: string;
  imageUrl: string;
  capturedAt: string | null;
  dateIsCapture: boolean;
  distanceM: number;
  attribution: string;
  licence: string;
  licenceGiven: boolean;
  author: string | null;
  note: string;
  id: string;
  lat: number;
  lon: number;
  isPano: boolean;
  heading: number | null;
  sequenceId: string | null;
}

function pointOf(feature: MapillaryFeature): [number, number] | null {
  const coords = feature.computed_geometry?.coordinates ?? feature.geometry?.coordinates;
  if (!coords) return null;
  const [lon, lat] = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return [lat, lon];
}

function headingOf(feature: MapillaryFeature): number | null {
  const raw = feature.computed_compass_angle ?? feature.compass_angle;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.round(((raw % 360) + 360) % 360);
}

function capturedIso(value: number | undefined): string | null {
  return typeof value === "number" && Number.isFinite(value) ? new Date(value).toISOString() : null;
}

/**
 * A Mapillary photo as the street view reads it. The image goes through this
 * app's proxy so the token stays on the server and the bytes arrive same-origin:
 * a cross-origin image would taint the WebGL canvas and no sphere could be drawn.
 */
function panoOf(hit: MapillaryHit): Pano | null {
  const id = hit.feature.id;
  if (!id) return null;
  const isPano = Boolean(hit.feature.is_pano);
  const capturedAt = capturedIso(hit.feature.captured_at);
  const author = hit.feature.creator?.username?.trim() || null;
  return {
    provider: "mapillary",
    providerLabel: "Mapillary",
    imageUrl: `/api/streetimagery/photo?imageId=${encodeURIComponent(id)}`,
    capturedAt,
    dateIsCapture: capturedAt != null,
    distanceM: hit.distanceM,
    attribution: author ? `${author} (Mapillary)` : "Mapillary contributors",
    // Mapillary does not return a licence field per image. Its imagery is
    // published under CC BY-SA 4.0 unless a contributor says otherwise.
    licence: "CC BY-SA 4.0 (Mapillary default)",
    licenceGiven: false,
    author,
    note: isPano
      ? "A dated 360° street-level photo near this point, not a live view."
      : "A dated flat street-level photo near this point, not a live view.",
    id,
    lat: hit.lat,
    lon: hit.lon,
    isPano,
    heading: headingOf(hit.feature),
    sequenceId: hit.feature.sequence ?? null,
  };
}

async function search(lat: number, lon: number, token: string): Promise<MapillaryHit[]> {
  const bbox = [lon - SEARCH_PAD_DEG, lat - SEARCH_PAD_DEG, lon + SEARCH_PAD_DEG, lat + SEARCH_PAD_DEG].join(",");
  const url = new URL("https://graph.mapillary.com/images");
  url.searchParams.set("access_token", token);
  url.searchParams.set("fields", FIELDS);
  url.searchParams.set("bbox", bbox);
  url.searchParams.set("limit", "120");
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!response.ok) throw new Error(`Mapillary answered HTTP ${response.status}`);
  const body = (await response.json()) as { data?: MapillaryFeature[] };
  return (body.data ?? [])
    .map((feature) => {
      const point = pointOf(feature);
      if (!point) return null;
      return {
        feature,
        lat: point[0],
        lon: point[1],
        distanceM: Math.round(haversineKm(lat, lon, point[0], point[1]) * 1000),
      };
    })
    .filter((hit): hit is MapillaryHit => hit != null)
    .sort((a, b) => a.distanceM - b.distanceM);
}

/**
 * Every photo in a sequence, ordered by capture time. The window is capped so a
 * 3,000-photo drive does not become a 300 KB response; it always contains the
 * current photo, and `index` stays relative to the returned window.
 */
async function sequenceOf(sequenceId: string, token: string, currentId: string) {
  const url = new URL("https://graph.mapillary.com/images");
  url.searchParams.set("access_token", token);
  url.searchParams.set("fields", SEQUENCE_FIELDS);
  url.searchParams.set("sequence_ids", sequenceId);
  url.searchParams.set("limit", "1000");
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
  if (!response.ok) throw new Error(`Mapillary sequence answered HTTP ${response.status}`);
  const body = (await response.json()) as { data?: MapillaryFeature[] };
  const ordered = (body.data ?? [])
    .map((feature) => {
      const point = pointOf(feature);
      if (!feature.id || !point) return null;
      return {
        id: feature.id,
        lat: point[0],
        lon: point[1],
        heading: headingOf(feature),
        isPano: Boolean(feature.is_pano),
        capturedAt: capturedIso(feature.captured_at),
        sort: feature.captured_at ?? 0,
      };
    })
    .filter(
      (entry): entry is {
        id: string;
        lat: number;
        lon: number;
        heading: number | null;
        isPano: boolean;
        capturedAt: string | null;
        sort: number;
      } => entry != null,
    )
    .sort((a, b) => a.sort - b.sort || a.id.localeCompare(b.id));
  const total = ordered.length;
  const found = ordered.findIndex((entry) => entry.id === currentId);
  if (found < 0 || total === 0) return null;
  let start = 0;
  let end = total;
  if (total > SEQUENCE_LIMIT) {
    start = Math.max(0, Math.min(total - SEQUENCE_LIMIT, found - 100));
    end = Math.min(total, start + SEQUENCE_LIMIT);
  }
  return {
    id: sequenceId,
    index: found - start,
    total,
    images: ordered.slice(start, end).map(({ sort: _sort, ...entry }) => entry),
  };
}

async function imageById(imageId: string, token: string): Promise<MapillaryFeature> {
  const url = new URL(`https://graph.mapillary.com/${encodeURIComponent(imageId)}`);
  url.searchParams.set("access_token", token);
  url.searchParams.set("fields", FIELDS);
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!response.ok) throw new Error(`Mapillary answered HTTP ${response.status}`);
  return (await response.json()) as MapillaryFeature;
}

function radiusOf(url: URL): number {
  const raw = Number(url.searchParams.get("radius"));
  if (!Number.isFinite(raw)) return DEFAULT_RADIUS_M;
  return Math.min(MAX_RADIUS_M, Math.max(25, Math.round(raw)));
}

const HIT_CACHE = { headers: { "cache-control": "public, max-age=120" } };
const MISS_CACHE = { headers: { "cache-control": "public, max-age=300" } };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "lat and lon must be finite and inside the map bounds." }, { status: 400 });
  }

  const radiusM = radiusOf(url);
  const imageId = url.searchParams.get("imageId");
  const tokenInfo = mapillaryToken(process.env);
  const token = tokenInfo.token;

  // One named photo, usually a step along a sequence.
  if (imageId) {
    if (!token) {
      return NextResponse.json(
        {
          available: false,
          reason: `That photo cannot be opened. ${tokenInfo.problem ?? "Mapillary is off."}`,
          nearby: [],
          radiusM,
          providers: [],
          notes: [],
        },
        MISS_CACHE,
      );
    }
    if (!/^\d{1,25}$/.test(imageId)) {
      return NextResponse.json(
        { available: false, reason: "That photo id is not a Mapillary image id.", nearby: [], radiusM, providers: [], notes: [] },
        MISS_CACHE,
      );
    }
    try {
      const feature = await imageById(imageId, token);
      const point = pointOf(feature);
      const photo = point
        ? panoOf({
            feature,
            lat: point[0],
            lon: point[1],
            distanceM: Math.round(haversineKm(lat, lon, point[0], point[1]) * 1000),
          })
        : null;
      if (!photo) throw new Error("Mapillary returned no geometry for that photo");
      const notes: string[] = [];
      const sequence = photo.sequenceId
        ? await sequenceOf(photo.sequenceId, token, photo.id).catch((error: Error) => {
            notes.push(`The sequence could not be read: ${error.message}.`);
            return null;
          })
        : null;
      return NextResponse.json(
        { available: true, ...photo, sequence, nearby: [], radiusM, providers: ["mapillary"], notes },
        HIT_CACHE,
      );
    } catch (error) {
      return NextResponse.json(
        {
          available: false,
          reason: `That photo could not be opened: ${(error as Error).message}.`,
          nearby: [],
          radiusM,
          providers: [],
          notes: [],
        },
        MISS_CACHE,
      );
    }
  }

  const notes: string[] = [];
  let hits: MapillaryHit[] = [];
  if (token) {
    try {
      hits = await search(lat, lon, token);
    } catch (error) {
      notes.push(`Mapillary check failed: ${(error as Error).message}.`);
    }
  } else if (tokenInfo.problem) {
    notes.push(tokenInfo.problem);
  }

  const nearby = hits
    .slice(0, NEARBY_LIMIT)
    .map((hit) => panoOf(hit))
    .filter((photo): photo is Pano => photo != null);

  // A 360° photo is the only one that can be looked around from the inside, so
  // it is preferred over a nearer flat photo when one is inside the radius.
  const pano = token ? hits.find((hit) => hit.feature.is_pano && hit.feature.id && hit.distanceM <= radiusM) : undefined;
  if (pano && token) {
    const photo = panoOf(pano);
    if (photo) {
      const sequence = photo.sequenceId
        ? await sequenceOf(photo.sequenceId, token, photo.id).catch((error: Error) => {
            notes.push(`The sequence could not be read: ${error.message}.`);
            return null;
          })
        : null;
      return NextResponse.json(
        { available: true, ...photo, sequence, nearby, radiusM, providers: ["mapillary"], notes },
        HIT_CACHE,
      );
    }
  }

  // No panorama: the first real flat photo from any provider still wins.
  const lookup = await findStreetPhoto(lat, lon, { radiusM });
  const attempts = lookup.attempts;
  const providers = attempts.filter((attempt) => attempt.status !== "skipped").map((attempt) => attempt.provider);
  const providerNotes = attempts.map((attempt) => attempt.detail);

  if (lookup.photo) {
    const photo = lookup.photo;
    const mapillaryId = photo.provider === "mapillary" ? photo.imageId ?? "" : "";
    const sequence =
      mapillaryId && photo.sequenceId && token
        ? await sequenceOf(photo.sequenceId, token, mapillaryId).catch((error: Error) => {
            notes.push(`The sequence could not be read: ${error.message}.`);
            return null;
          })
        : null;
    return NextResponse.json(
      {
        available: true,
        ...photo,
        imageUrl: mapillaryId ? `/api/streetimagery/photo?imageId=${encodeURIComponent(mapillaryId)}` : photo.imageUrl,
        id: mapillaryId,
        lat: photo.lat ?? lat,
        lon: photo.lon ?? lon,
        isPano: Boolean(photo.isPano),
        heading: photo.heading ?? null,
        sequenceId: photo.sequenceId ?? null,
        sequence,
        nearby,
        radiusM,
        providers,
        notes: [...notes, ...providerNotes],
        attempts,
      },
      HIT_CACHE,
    );
  }

  return NextResponse.json(
    {
      available: false,
      reason: `No street-level photo within ${radiusM} m of this point.`,
      radiusM,
      nearby,
      providers,
      notes: [...notes, ...providerNotes],
      attempts,
    },
    MISS_CACHE,
  );
}
