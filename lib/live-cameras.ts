import dataset from "@/data/live-cameras.json";
import { haversineKm } from "./geo";

/**
 * The curated live layer.
 *
 * This is deliberately small: 21 feeds whose endpoints were probed with a real
 * HTTP GET and returned frames. It is not the 95,000-record camera registry the
 * map started from — those records are stills and are not carried in this
 * branch. Every feed below is a fixed public traffic camera, not a water
 * sensor, and the viewer says so.
 */
export type CameraLiveState = "checking" | "unchecked" | "live" | "snapshot" | "unavailable";

export interface LiveCameraProbe {
  status?: number;
  type?: string;
  bytes?: number;
  lastModified?: string | null;
  hlsStatus?: number | null;
  hlsLive?: boolean;
}

export interface LiveCamera {
  id: string;
  name: string;
  provider: string;
  providerId: string;
  licence: string;
  lat: number;
  lon: number;
  imageUrl: string;
  hlsUrl: string | null;
  kind: "hls" | "refresh";
  refreshSeconds: number;
  probe?: LiveCameraProbe;
}

export interface LiveCameraSource {
  id: string;
  label: string;
  licence: string;
  url: string;
  note: string;
}

export interface LiveCameraDataset {
  v: number;
  built: string;
  note: string;
  sources: LiveCameraSource[];
  cameras: LiveCamera[];
  dropped: { source: string; name: string; url: string; reason: string }[];
}

/** Truthful liveness of one camera at one moment, with the evidence. */
export interface CameraLiveness {
  id: string;
  state: CameraLiveState;
  /** True only when the check completed and returned a result for this feed. */
  checked: boolean;
  checkedAt: string;
  reason: string;
  changed?: boolean;
  lastModified?: string | null;
  ageSeconds?: number | null;
  hls?: boolean;
  httpStatus?: number | null;
  bytes?: number | null;
  hlsStatus?: number | null;
  attempts?: number;
}

export interface LiveBatchResponse {
  checkedAt: string;
  count: number;
  checked: number;
  total: number;
  offset: number;
  nextOffset: number | null;
  cameras: CameraLiveness[];
  failures: { id: string; reason: string }[];
}

const file = dataset as unknown as LiveCameraDataset;

export const LIVE_CAMERAS: LiveCamera[] = file.cameras;

export const CAMERA_BY_ID: Record<string, LiveCamera> = Object.fromEntries(
  LIVE_CAMERAS.map((camera) => [camera.id, camera]),
);

export function liveStateLabel(state: CameraLiveState): string {
  if (state === "live") return "LIVE";
  if (state === "snapshot") return "SNAPSHOT";
  if (state === "unavailable") return "UNAVAILABLE";
  if (state === "unchecked") return "NOT CHECKED";
  return "CHECKING";
}

export function liveStateTone(state: CameraLiveState): "aqua" | "amber" | "rose" | "neutral" {
  if (state === "live") return "aqua";
  if (state === "snapshot") return "amber";
  if (state === "unavailable") return "rose";
  return "neutral";
}

export function cameraDistanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  return haversineKm(a.lat, a.lon, b.lat, b.lon);
}

/** Nearest fixed cameras, one per coordinate, for the viewer's prev/next walk. */
export function nearestLiveCameras(camera: LiveCamera, limit = 8): LiveCamera[] {
  const seen = new Set<string>([`${camera.lon.toFixed(5)},${camera.lat.toFixed(5)}`]);
  return LIVE_CAMERAS.filter((candidate) => candidate.id !== camera.id)
    .map((candidate) => ({ candidate, km: cameraDistanceKm(camera, candidate) }))
    .sort((a, b) => a.km - b.km)
    .filter(({ candidate }) => {
      const key = `${candidate.lon.toFixed(5)},${candidate.lat.toFixed(5)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}
