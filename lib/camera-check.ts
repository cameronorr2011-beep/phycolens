import { CAMERA_BY_ID, LIVE_CAMERAS, type CameraLiveness, type LiveCamera } from "./live-cameras";

/**
 * Liveness checks for the curated feed list.
 *
 * Only URLs from `data/live-cameras.json` are ever fetched, so this is not an
 * open proxy. A LIVE state needs evidence: two still fetches with different
 * bytes or a provider Last-Modified inside the refresh cycle, or an HLS *media*
 * playlist that advances between two fetches 11 s apart (Caltrans uses 10 s
 * segments). A master playlist alone is static while a stream is healthy and
 * while it is dead, so it proves nothing.
 *
 * The Sites/Workers runtime allows only a handful of subrequests per
 * invocation, so the batch route checks two feeds at a time and the browser
 * merges the chunks.
 */

const USER_AGENT =
  "PhycoLens/1.0 (curated public camera liveness; https://github.com/cameronorr2011-beep/phycolens)";

const HOSTS = new Set<string>();
for (const camera of LIVE_CAMERAS) {
  for (const raw of [camera.imageUrl, camera.hlsUrl]) {
    if (raw) HOSTS.add(new URL(raw).hostname);
  }
}

const MAX_IMAGE_BYTES = 8_000_000;
const MAX_REDIRECTS = 3;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function fetchCurated(start: URL, accept: string, timeoutMs = 8_000): Promise<Response> {
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (current.protocol !== "https:" && current.protocol !== "http:") {
      throw new Error("Camera feed is not an http(s) URL");
    }
    if (!HOSTS.has(current.hostname)) {
      throw new Error(`Refusing a camera host outside the curated list: ${current.hostname}`);
    }
    const response = await fetch(current, {
      headers: { "user-agent": USER_AGENT, accept },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("Camera feed redirected without a Location header");
      current = new URL(location, current);
      continue;
    }
    return response;
  }
  throw new Error("Camera feed redirected too many times");
}

interface StillCheck {
  ok: boolean;
  status: number | null;
  type: string;
  lastModified: string | null;
  bytes: number;
  buffer: ArrayBuffer | null;
  reason?: string;
}

function ageSeconds(lastModified: string | null, now = Date.now()): number | null {
  if (!lastModified) return null;
  const parsed = Date.parse(lastModified);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.round((now - parsed) / 1000));
}

async function stillCheck(camera: LiveCamera, timeoutMs = 8_000): Promise<StillCheck> {
  try {
    const response = await fetchCurated(
      new URL(camera.imageUrl),
      "image/jpeg,image/png,image/webp",
      timeoutMs,
    );
    const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const lastModified = response.headers.get("last-modified");
    const buffer = response.ok ? await response.arrayBuffer() : null;
    if (buffer && buffer.byteLength > MAX_IMAGE_BYTES) {
      return {
        ok: false,
        status: response.status,
        type,
        lastModified,
        bytes: buffer.byteLength,
        buffer: null,
        reason: "Camera image is larger than 8 MB",
      };
    }
    return {
      ok: response.ok && type.startsWith("image/") && (buffer?.byteLength ?? 0) > 0,
      status: response.status,
      type,
      lastModified,
      bytes: buffer?.byteLength ?? 0,
      buffer,
      reason: response.ok
        ? type.startsWith("image/")
          ? undefined
          : `Provider returned content-type ${type || "missing"}`
        : `Provider returned HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      type: "",
      lastModified: null,
      bytes: 0,
      buffer: null,
      reason: (error as Error).message,
    };
  }
}

interface HlsCheck {
  ok: boolean;
  status: number | null;
  live: boolean;
  reason?: string;
  sequence?: number | null;
}

function mediaPlaylistUrl(master: string, base: URL): URL {
  if (!master.includes("#EXT-X-STREAM-INF")) return base;
  const line = master
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0 && !entry.startsWith("#"));
  return line ? new URL(line, base) : base;
}

function mediaSequence(text: string): number | null {
  const match = text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
  return match ? Number(match[1]) : null;
}

function mediaHasSegments(text: string): boolean {
  return text.includes("#EXTINF:") && !text.includes("#EXT-X-ENDLIST");
}

async function hlsCheck(camera: LiveCamera): Promise<HlsCheck> {
  if (!camera.hlsUrl) return { ok: false, status: null, live: false };
  let url: URL;
  try {
    url = new URL(camera.hlsUrl);
  } catch {
    return { ok: false, status: null, live: false, reason: "Malformed HLS URL" };
  }
  try {
    const masterResponse = await fetchCurated(
      url,
      "application/vnd.apple.mpegurl,application/x-mpegURL,*/*",
      8_000,
    );
    const master = await masterResponse.text();
    if (!masterResponse.ok || !master.includes("#EXTM3U")) {
      return {
        ok: false,
        status: masterResponse.status,
        live: false,
        reason: `HLS playlist returned HTTP ${masterResponse.status}`,
      };
    }

    const mediaUrl = mediaPlaylistUrl(master, url);
    const first = await fetchCurated(
      mediaUrl,
      "application/vnd.apple.mpegurl,application/x-mpegURL,*/*",
      8_000,
    );
    const firstText = await first.text();
    if (!first.ok || !mediaHasSegments(firstText)) {
      return {
        ok: false,
        status: first.status,
        live: false,
        reason: first.ok
          ? "HLS media playlist has no playable segments or has ended."
          : `HLS media playlist returned HTTP ${first.status}`,
      };
    }

    const firstSequence = mediaSequence(firstText);
    await sleep(11_000);
    const second = await fetchCurated(
      mediaUrl,
      "application/vnd.apple.mpegurl,application/x-mpegURL,*/*",
      8_000,
    );
    const secondText = await second.text();
    const secondSequence = mediaSequence(secondText);
    const advanced =
      second.ok &&
      mediaHasSegments(secondText) &&
      (firstSequence != null && secondSequence != null
        ? secondSequence > firstSequence
        : firstText !== secondText);

    return {
      ok: second.ok,
      status: second.status,
      live: advanced,
      sequence: secondSequence,
      reason: advanced
        ? firstSequence != null && secondSequence != null
          ? `HLS media sequence advanced ${firstSequence} → ${secondSequence} across two fetches 11 s apart.`
          : "HLS media playlist changed across two fetches 11 s apart: this stream is live."
        : "HLS media playlist did not advance across two fetches 11 s apart: this stream is stalled.",
    };
  } catch (error) {
    return { ok: false, status: null, live: false, reason: (error as Error).message };
  }
}

function byteDiff(a: ArrayBuffer | null, b: ArrayBuffer | null): boolean {
  if (!a || !b || a.byteLength !== b.byteLength) return true;
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) return true;
  return false;
}

/** Checks one camera by id. The id must be in the curated list. */
export async function checkCamera(id: string): Promise<CameraLiveness | null> {
  const camera = CAMERA_BY_ID[id];
  if (!camera) return null;
  const checkedAt = new Date().toISOString();
  const still = await stillCheck(camera);

  if (camera.hlsUrl) {
    const hls = await hlsCheck(camera);
    // A dead/stalled HLS stream does not erase a valid still. Report the still as
    // SNAPSHOT and keep the HLS failure in the reason instead of calling the whole
    // camera UNAVAILABLE.
    const state = hls.live ? "live" : still.ok ? "snapshot" : "unavailable";
    const hlsReason = hls.live
      ? hls.reason ?? "HLS media playlist advanced across two fetches."
      : hls.reason ?? "HLS stream did not demonstrate that it is advancing.";
    return {
      id,
      checked: true,
      state,
      checkedAt,
      reason: still.ok
        ? hls.live
          ? hlsReason
          : `${hlsReason} A still frame is available, so this is a SNAPSHOT, not a live stream.`
        : `${hlsReason} ${still.reason ?? "The provider's still also failed."}`,
      changed: undefined,
      lastModified: still.lastModified,
      ageSeconds: ageSeconds(still.lastModified),
      hls: hls.live,
      hlsStatus: hls.status,
      httpStatus: still.status,
      bytes: still.bytes,
      attempts: 3,
    };
  }

  if (!still.ok) {
    return {
      id,
      checked: true,
      state: "unavailable",
      checkedAt,
      reason: still.reason ?? `Feed did not return an image (HTTP ${still.status ?? "no response"}).`,
      httpStatus: still.status,
      bytes: null,
      attempts: 1,
    };
  }

  await sleep(2_200);
  const second = await stillCheck(camera);
  const changed = second.ok ? byteDiff(still.buffer, second.buffer) : false;
  const age = ageSeconds(still.lastModified);
  const fresh = age != null && age <= 300;
  const live = changed || fresh;

  let reason: string;
  if (changed) {
    reason = "Two fetches 2.2 s apart returned different bytes: the feed is updating now.";
  } else if (fresh) {
    reason = `The provider last updated this still ${age}s ago, inside its refresh cycle; the two fetches were identical.`;
  } else if (age != null) {
    reason = `The provider returned a still last updated ${age}s ago. No evidence it is updating now — this is a snapshot.`;
  } else {
    reason =
      "The provider returned a still but publishes no capture/update time. No evidence it is updating now — this is a snapshot.";
  }

  return {
    id,
    checked: true,
    state: live ? "live" : "snapshot",
    checkedAt,
    reason,
    changed,
    lastModified: still.lastModified,
    ageSeconds: age,
    hls: false,
    hlsStatus: null,
    httpStatus: still.status,
    bytes: still.bytes,
    attempts: 2,
  };
}

/** Fetches the poster/still for a curated camera, for the viewer's image element. */
export async function curatedImage(id: string): Promise<
  | { ok: true; buffer: ArrayBuffer; type: string; lastModified: string | null; status: number }
  | { ok: false; status: number | null; message: string }
> {
  const camera = CAMERA_BY_ID[id];
  if (!camera) return { ok: false, status: null, message: "Unknown camera id" };
  const still = await stillCheck(camera, 12_000);
  if (!still.ok || !still.buffer) {
    return { ok: false, status: still.status, message: still.reason ?? "Camera frame unavailable" };
  }
  return {
    ok: true,
    buffer: still.buffer,
    type: still.type,
    lastModified: still.lastModified,
    status: still.status ?? 200,
  };
}
