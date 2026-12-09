/** One real street-level photo, with the credit lines its provider gave. */
export type PhotoProviderId = "kartaview" | "mapillary" | "google";

export interface StreetPhoto {
  provider: PhotoProviderId;
  providerLabel: string;
  imageUrl: string;
  /** ISO date of capture. Null when the provider gives no date. */
  capturedAt: string | null;
  /** False when `capturedAt` came from an upload date instead of a capture date. */
  dateIsCapture: boolean;
  distanceM: number;
  attribution: string;
  licence: string;
  /** True only when the provider states a licence for this photo. */
  licenceGiven: boolean;
  /** Photographer name or account. Null when the provider does not give one. */
  author: string | null;
  note: string;
}

export type AttemptStatus = "hit" | "no-photo" | "failed" | "skipped";

export interface ProviderAttempt {
  provider: PhotoProviderId;
  providerLabel: string;
  status: AttemptStatus;
  radiusM: number;
  /** Real photos the provider answered inside `radiusM`. */
  photos: number;
  nearestM: number | null;
  durationMs: number;
  detail: string;
}

export interface ProviderOutcome {
  photo: StreetPhoto | null;
  photos: number;
  nearestM: number | null;
  detail: string;
}

export interface ProviderDeps {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

export interface StreetPhotoLookup {
  photo: StreetPhoto | null;
  radiusM: number;
  attempts: ProviderAttempt[];
}
