import { GOOGLE_LABEL, googleKey, googlePhoto } from "./google";
import { KARTAVIEW_LABEL, kartaviewPhoto } from "./kartaview";
import { MAPILLARY_LABEL, mapillaryPhoto, mapillaryToken } from "./mapillary";
import type { PhotoProviderId, ProviderAttempt, ProviderDeps, ProviderOutcome, StreetPhotoLookup } from "./types";

export type {
  PhotoProviderId,
  ProviderAttempt,
  ProviderDeps,
  StreetPhoto,
  StreetPhotoLookup,
} from "./types";

/**
 * Tries providers in order and returns the first real photo within
 * `radiusM` of the point. KartaView is first because it is open and needs no
 * key. Mapillary and Google Street View only run when their key is set.
 *
 * A provider with no photo is not an error, and a failed provider is never
 * treated as "no coverage". Nothing is invented: the result is a photo the
 * provider returned, or null with the reason for each provider.
 */
export const DEFAULT_RADIUS_M = 500;

interface FindOptions {
  radiusM?: number;
  deps?: ProviderDeps;
}

interface ProviderPlan {
  id: PhotoProviderId;
  label: string;
  skip: string | null;
  run: () => Promise<ProviderOutcome>;
}

export async function findStreetPhoto(
  lat: number,
  lon: number,
  options: FindOptions = {},
): Promise<StreetPhotoLookup> {
  const radiusM = Math.min(500, Math.max(25, Math.round(options.radiusM ?? DEFAULT_RADIUS_M)));
  const deps = options.deps ?? {};
  const env = deps.env ?? process.env;

  const mapillary = mapillaryToken(env);
  const google = googleKey(env);

  const plans: ProviderPlan[] = [
    {
      id: "kartaview",
      label: KARTAVIEW_LABEL,
      skip: null,
      run: () => kartaviewPhoto(lat, lon, radiusM, deps),
    },
    {
      id: "mapillary",
      label: MAPILLARY_LABEL,
      skip: mapillary.problem,
      run: () => mapillaryPhoto(lat, lon, radiusM, mapillary.token!, deps),
    },
    {
      id: "google",
      label: GOOGLE_LABEL,
      skip: google ? null : "Street View is off: no Google Street View key is set.",
      run: () => googlePhoto(lat, lon, radiusM, google!, deps),
    },
  ];

  const attempts: ProviderAttempt[] = [];
  for (const plan of plans) {
    if (plan.skip) {
      attempts.push({
        provider: plan.id,
        providerLabel: plan.label,
        status: "skipped",
        radiusM,
        photos: 0,
        nearestM: null,
        durationMs: 0,
        detail: plan.skip,
      });
      continue;
    }

    const started = Date.now();
    try {
      const outcome = await plan.run();
      attempts.push({
        provider: plan.id,
        providerLabel: plan.label,
        status: outcome.photo ? "hit" : "no-photo",
        radiusM,
        photos: outcome.photos,
        nearestM: outcome.nearestM,
        durationMs: Date.now() - started,
        detail: outcome.detail,
      });
      if (outcome.photo) return { photo: outcome.photo, radiusM, attempts };
    } catch (error) {
      attempts.push({
        provider: plan.id,
        providerLabel: plan.label,
        status: "failed",
        radiusM,
        photos: 0,
        nearestM: null,
        durationMs: Date.now() - started,
        detail: `${plan.label} check failed: ${(error as Error).message}`,
      });
    }
  }

  return { photo: null, radiusM, attempts };
}
