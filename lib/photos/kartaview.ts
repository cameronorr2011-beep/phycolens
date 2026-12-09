import { haversineKm } from "../geo";
import type { ProviderDeps, ProviderOutcome, StreetPhoto } from "./types";

/**
 * KartaView (formerly OpenStreetCam) is open and keyless.
 *
 * Use api.kartaview.org. The documented twin api.openstreetcam.org serves a
 * certificate for *.apolloservice.openstreetcam.org, so HTTPS requests to it
 * fail in Node and in the browser.
 */
export const KARTAVIEW_LABEL = "KartaView";
export const KARTAVIEW_API = "https://api.kartaview.org/2.0/photo/";
const KARTAVIEW_TILES = "https://api.kartaview.org/2.0/sequence/tiles";
const USER_AGENT =
  "PhycoLens/1.0 (keyless street-level photo; https://github.com/cameronorr2011-beep/phycolens)";
const DEFAULT_TIMEOUT_MS = 9_000;

function isoDate(value: unknown): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const iso = text.replace(" ", "T");
  const zoned = /Z$|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`;
  const date = new Date(zoned);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function httpsUrl(row: Record<string, unknown>): string | null {
  for (const key of ["imageProcUrl", "fileurlProc", "imageLthUrl", "fileurlLTh", "imageThUrl"]) {
    const value = row[key];
    if (typeof value === "string" && value.startsWith("https://")) return value;
  }
  return null;
}

function authorOf(row: Record<string, unknown>): string | null {
  const user = row.user;
  if (typeof user === "string" && user.trim()) return user.trim();
  if (user && typeof user === "object") {
    const record = user as Record<string, unknown>;
    const name = record.username ?? record.name ?? record.displayName;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  const username = row.username;
  return typeof username === "string" && username.trim() ? username.trim() : null;
}

/** Slippy-map tile that holds the point, used by the KartaView coverage API. */
function tileFor(lat: number, lon: number, zoom: number): { x: number; y: number; zoom: number } {
  const n = 2 ** zoom;
  const latRad = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n),
    zoom,
  };
}

/**
 * Best-effort coverage check, only used when the photo API returned nothing.
 * The tile is about 1 km across at zoom 15, so it can say "there is coverage in
 * this area" but never that a photo is within the search radius.
 */
async function coverageDetail(
  fetchImpl: typeof fetch,
  lat: number,
  lon: number,
  radiusM: number,
  timeoutMs: number,
): Promise<string> {
  const tile = tileFor(lat, lon, 15);
  const url = `${KARTAVIEW_TILES}/${tile.x}/${tile.y}/${tile.zoom}.json`;
  try {
    const response = await fetchImpl(url, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      signal: AbortSignal.timeout(Math.min(timeoutMs, 6_000)),
      cache: "no-store",
    });
    if (!response.ok) {
      return `KartaView has no photo within ${radiusM} m; the coverage tile answered HTTP ${response.status}.`;
    }
    const body = (await response.json()) as { lines?: unknown[] };
    const lines = Array.isArray(body.lines) ? body.lines.length : 0;
    return lines > 0
      ? `KartaView has mapped coverage in this area but no photo within ${radiusM} m.`
      : `KartaView has no mapped coverage here and no photo within ${radiusM} m.`;
  } catch {
    return `KartaView has no photo within ${radiusM} m; the coverage check failed.`;
  }
}

export async function kartaviewPhoto(
  lat: number,
  lon: number,
  radiusM: number,
  deps: ProviderDeps = {},
): Promise<ProviderOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const endpoint = new URL(KARTAVIEW_API);
  endpoint.searchParams.set("lat", String(lat));
  endpoint.searchParams.set("lng", String(lon));
  endpoint.searchParams.set("radius", String(radiusM));
  endpoint.searchParams.set("itemsPerPage", "20");

  const response = await fetchImpl(endpoint, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`KartaView answered HTTP ${response.status}`);
  const body = (await response.json()) as { result?: { data?: Record<string, unknown>[] } };
  const rows = body.result?.data ?? [];

  const candidates = rows
    .map((row) => {
      const photoLat = Number(row.lat ?? row.latitude);
      const photoLon = Number(row.lng ?? row.lon ?? row.longitude);
      const imageUrl = httpsUrl(row);
      if (!Number.isFinite(photoLat) || !Number.isFinite(photoLon) || !imageUrl) return null;
      // KartaView's own `distance` field has been seen at 0 for a photo far
      // away. Recompute from the coordinates and reject anything outside.
      const distanceM = Math.round(haversineKm(lat, lon, photoLat, photoLon) * 1000);
      if (distanceM > radiusM) return null;
      const shotDate = isoDate(row.shotDate);
      const uploadedDate = isoDate(row.dateAdded);
      return {
        imageUrl,
        distanceM,
        capturedAt: shotDate ?? uploadedDate,
        dateIsCapture: shotDate != null,
        author: authorOf(row),
      };
    })
    .filter(
      (
        entry,
      ): entry is {
        imageUrl: string;
        distanceM: number;
        capturedAt: string | null;
        dateIsCapture: boolean;
        author: string | null;
      } => entry != null,
    )
    .sort((a, b) => a.distanceM - b.distanceM);

  if (candidates.length === 0) {
    return {
      photo: null,
      photos: 0,
      nearestM: null,
      detail: await coverageDetail(fetchImpl, lat, lon, radiusM, timeoutMs),
    };
  }

  const best = candidates[0];
  const photo: StreetPhoto = {
    provider: "kartaview",
    providerLabel: KARTAVIEW_LABEL,
    imageUrl: best.imageUrl,
    capturedAt: best.capturedAt,
    dateIsCapture: best.dateIsCapture,
    distanceM: best.distanceM,
    // KartaView does not state a licence per photo. Its imagery is published
    // under CC BY-SA 4.0, but that is the site default, not a field answer.
    attribution: best.author ? `${best.author} (KartaView)` : "KartaView contributors",
    licence: "CC BY-SA 4.0 (KartaView default)",
    licenceGiven: false,
    author: best.author,
    note: "A dated street-level photo near this point, not a live view.",
  };

  return {
    photo,
    photos: candidates.length,
    nearestM: best.distanceM,
    detail: `KartaView answered ${candidates.length} photo${candidates.length === 1 ? "" : "s"} within ${radiusM} m.`,
  };
}
