import { haversineKm } from "../geo";
import type { ProviderDeps, ProviderOutcome, StreetPhoto } from "./types";

/** Optional Google Street View still. The image stays proxied server-side. */
export const GOOGLE_LABEL = "Google Street View";
const DEFAULT_TIMEOUT_MS = 9_000;

export function googleKey(env: Record<string, string | undefined>): string | null {
  return (
    env.GOOGLE_STREETVIEW_KEY?.trim() ||
    env.GOOGLE_MAPS_API_KEY?.trim() ||
    env.STREETVIEW_API_KEY?.trim() ||
    null
  );
}

export async function googlePhoto(
  lat: number,
  lon: number,
  radiusM: number,
  key: string,
  deps: ProviderDeps = {},
): Promise<ProviderOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const metadata = new URL("https://maps.googleapis.com/maps/api/streetview/metadata");
  metadata.searchParams.set("location", `${lat},${lon}`);
  metadata.searchParams.set("source", "outdoor");
  metadata.searchParams.set("key", key);

  const response = await fetchImpl(metadata, {
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Street View metadata answered HTTP ${response.status}`);
  const body = (await response.json()) as {
    status?: string;
    date?: string;
    pano_id?: string;
    location?: { lat: number; lng: number };
  };
  if (body.status !== "OK") {
    return {
      photo: null,
      photos: 0,
      nearestM: null,
      detail: `Street View has no panorama within ${radiusM} m of this point.`,
    };
  }

  const distanceM = body.location
    ? Math.round(haversineKm(lat, lon, body.location.lat, body.location.lng) * 1000)
    : 0;
  if (distanceM > radiusM) {
    return {
      photo: null,
      photos: 0,
      nearestM: distanceM,
      detail: `Street View has no panorama within ${radiusM} m of this point.`,
    };
  }

  const photo = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  const hit: StreetPhoto = {
    provider: "google",
    providerLabel: GOOGLE_LABEL,
    imageUrl: `/api/streetimagery/photo?${photo.toString()}`,
    capturedAt: body.date ? `${body.date}-01` : null,
    dateIsCapture: body.date != null,
    distanceM,
    attribution: "Google Street View",
    licence: "Google Street View terms",
    licenceGiven: false,
    author: null,
    note: "A dated street-level photo near this point, not a live view.",
  };

  return {
    photo: hit,
    photos: 1,
    nearestM: distanceM,
    detail: "Street View answered one panorama within the search distance.",
  };
}
