import { haversineKm } from "../geo";
import type { ProviderDeps, ProviderOutcome, StreetPhoto } from "./types";

/**
 * Mapillary is optional. It runs only when a real client token is set: a
 * client *secret* is not a token and the API rejects it.
 *
 * A Mapillary client token looks like `MLY|<client id>|<random part>`. A
 * client secret is a plain hex string with no pipe.
 */
export const MAPILLARY_LABEL = "Mapillary";
const MAPILLARY_API = "https://graph.mapillary.com/images";
const DEFAULT_TIMEOUT_MS = 9_000;

export function mapillaryToken(env: Record<string, string | undefined>): {
  token: string | null;
  problem: string | null;
} {
  const token = env.MAPILLARY_TOKEN?.trim() || env.MAPILLARY_ACCESS_TOKEN?.trim() || null;
  if (!token) return { token: null, problem: "Mapillary is off: MAPILLARY_TOKEN is not set." };
  const parts = token.split("|");
  if (!token.startsWith("MLY|") || parts.length < 3 || parts.some((part) => part.trim() === "")) {
    return {
      token: null,
      problem:
        "Mapillary is off: MAPILLARY_TOKEN is not a client token (a client secret cannot be used as a token).",
    };
  }
  return { token, problem: null };
}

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
  creator?: { username?: string } | string;
}

function headingOf(feature: MapillaryFeature): number | null {
  const raw = feature.computed_compass_angle ?? feature.compass_angle;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.round(((raw % 360) + 360) % 360);
}

function authorOf(feature: MapillaryFeature): string | null {
  const creator = feature.creator;
  if (typeof creator === "string" && creator.trim()) return creator.trim();
  if (creator && typeof creator === "object" && typeof creator.username === "string") {
    return creator.username.trim() || null;
  }
  return null;
}

export async function mapillaryPhoto(
  lat: number,
  lon: number,
  radiusM: number,
  token: string,
  deps: ProviderDeps = {},
): Promise<ProviderOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const latPad = radiusM / 111_320;
  const lonPad = radiusM / (111_320 * Math.max(0.15, Math.cos((lat * Math.PI) / 180)));
  const bbox = [lon - lonPad, lat - latPad, lon + lonPad, lat + latPad].join(",");

  const url = new URL(MAPILLARY_API);
  url.searchParams.set("access_token", token);
  url.searchParams.set(
    "fields",
    "id,captured_at,thumb_1024_url,thumb_2048_url,computed_geometry,geometry,is_pano,compass_angle,computed_compass_angle,sequence,creator",
  );
  url.searchParams.set("bbox", bbox);
  url.searchParams.set("limit", "10");

  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `Mapillary rejected the token (HTTP ${response.status}); MAPILLARY_TOKEN must be a client token, not a client secret.`,
    );
  }
  if (!response.ok) throw new Error(`Mapillary answered HTTP ${response.status}`);
  const body = (await response.json()) as { data?: MapillaryFeature[] };

  const candidates = (body.data ?? [])
    .map((feature) => {
      const coords = feature.computed_geometry?.coordinates ?? feature.geometry?.coordinates;
      if (!coords || !feature.thumb_1024_url) return null;
      const distanceM = Math.round(haversineKm(lat, lon, coords[1], coords[0]) * 1000);
      if (distanceM > radiusM) return null;
      return { feature, distanceM };
    })
    .filter(
      (entry): entry is { feature: MapillaryFeature; distanceM: number } => entry != null,
    )
    .sort((a, b) => a.distanceM - b.distanceM);

  if (candidates.length === 0) {
    return {
      photo: null,
      photos: 0,
      nearestM: null,
      detail: `Mapillary has no photo within ${radiusM} m of this point.`,
    };
  }

  const best = candidates[0];
  const author = authorOf(best.feature);
  const capturedAt = best.feature.captured_at
    ? new Date(best.feature.captured_at).toISOString()
    : null;
  const photo: StreetPhoto = {
    provider: "mapillary",
    providerLabel: MAPILLARY_LABEL,
    imageUrl: best.feature.thumb_1024_url!,
    capturedAt,
    dateIsCapture: capturedAt != null,
    distanceM: best.distanceM,
    attribution: author ? `${author} (Mapillary)` : "Mapillary contributors",
    // Mapillary does not return a licence field per image. Its imagery is
    // published under CC BY-SA 4.0 unless a contributor says otherwise.
    licence: "CC BY-SA 4.0 (Mapillary default)",
    licenceGiven: false,
    author,
    note: best.feature.is_pano
      ? "A dated 360° street-level photo near this point, not a live view."
      : "A dated street-level photo near this point, not a live view.",
    imageId: best.feature.id,
    lat: best.feature.computed_geometry?.coordinates?.[1] ?? best.feature.geometry?.coordinates?.[1],
    lon: best.feature.computed_geometry?.coordinates?.[0] ?? best.feature.geometry?.coordinates?.[0],
    isPano: Boolean(best.feature.is_pano),
    heading: headingOf(best.feature),
    sequenceId: best.feature.sequence ?? null,
  };

  return {
    photo,
    photos: candidates.length,
    nearestM: best.distanceM,
    detail: `Mapillary answered ${candidates.length} photo${candidates.length === 1 ? "" : "s"} within ${radiusM} m.`,
  };
}
