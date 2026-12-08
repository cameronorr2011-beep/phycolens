"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CameraLiveness, LiveCamera } from "@/lib/live-cameras";
import { cameraDistanceKm, liveStateLabel, liveStateTone, nearestLiveCameras } from "@/lib/live-cameras";
import { formatBytes, formatStamp } from "@/lib/format";
import { Badge } from "./ui";

type ImageState =
  | { state: "loading" }
  | { state: "ok"; url: string; bytes: number; fetchedAt: string }
  | { state: "error"; message: string };

type StreetState =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "empty"; message: string }
  | { state: "error"; message: string }
  | {
      state: "ready";
      photo: {
        id: string;
        capturedAt: string | null;
        imageUrl: string;
        heading: number | null;
        distanceM: number | null;
        projection: string | null;
        attribution: string;
        licence: string;
      };
    };

/**
 * Immersive, first-person view of one fixed public camera.
 *
 * "First person" here means the camera's own viewpoint, not a 360° viewer or a
 * walkable scene. The panel says that in plain language.
 */
export default function CameraViewer({
  camera,
  status,
  onSelect,
  onRefreshStatus,
  refreshing,
  onClose,
}: {
  camera: LiveCamera;
  status: CameraLiveness | null;
  onSelect: (camera: LiveCamera) => void;
  onRefreshStatus: () => void;
  refreshing: boolean;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [image, setImage] = useState<ImageState>({ state: "loading" });
  const [imageTick, setImageTick] = useState(0);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [videoTick, setVideoTick] = useState(0);
  const [street, setStreet] = useState<StreetState>({ state: "idle" });
  const nearest = nearestLiveCameras(camera, 8);
  const state = status?.state ?? "checking";
  const tone = liveStateTone(state);
  const hasVideo = Boolean(camera.hlsUrl) && !videoError;

  // Focus enters the dialog; the caller's opener gets it back on close.
  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      opener.current?.focus?.();
    };
  }, []);

  // Frame/poster. Fetched through our own route because some providers require
  // a normal User-Agent or send no CORS headers.
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setImage({ state: "loading" });
    const load = async () => {
      try {
        const response = await fetch(
          `/api/camera/image?id=${encodeURIComponent(camera.id)}&t=${Date.now()}`,
          { cache: "no-store" },
        );
        if (!response.ok) {
          const detail = await response.json().catch(() => null);
          throw new Error(detail?.error || `Camera frame returned HTTP ${response.status}`);
        }
        const blob = await response.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setImage({
          state: "ok",
          url: objectUrl,
          bytes: blob.size,
          fetchedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (!cancelled) setImage({ state: "error", message: (error as Error).message });
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [camera.id, imageTick]);

  // Refresh the still on the provider's cadence while the viewer is open.
  useEffect(() => {
    const seconds = Math.max(20, camera.refreshSeconds || 45);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setImageTick((value) => value + 1);
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [camera.refreshSeconds]);

  // HLS is played directly in the visitor's browser. Caltrans serves its
  // playlists with CORS *, so no video is proxied through this app.
  useEffect(() => {
    setVideoError(null);
    const video = videoRef.current;
    const href = camera.hlsUrl;
    if (!video || !href) return;

    let cancelled = false;
    let destroy: (() => void) | null = null;

    void import("hls.js")
      .then(({ default: Hls }) => {
        if (cancelled) return;
        if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: true, lowLatencyMode: true });
          destroy = () => hls.destroy();
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            void video.play().catch(() => undefined);
          });
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal) return;
            setVideoError(`HLS playback failed: ${data.details ?? "unknown error"}`);
            try {
              hls.destroy();
            } catch {
              /* already destroyed */
            }
          });
          hls.loadSource(href);
          hls.attachMedia(video);
        } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = href;
          void video.play().catch(() => undefined);
        } else {
          setVideoError("This browser has no HLS playback support.");
        }
      })
      .catch((error: Error) => setVideoError(`HLS player could not load: ${error.message}`));

    return () => {
      cancelled = true;
      destroy?.();
      if (video) {
        video.removeAttribute("src");
        video.load();
      }
    };
  }, [camera.id, camera.hlsUrl, videoTick]);

  const step = useCallback(
    (delta: number) => {
      const walk = [camera, ...nearest];
      const next = walk[(delta + walk.length) % walk.length];
      if (next && next.id !== camera.id) {
        setStreet({ state: "idle" });
        onSelect(next);
      }
    },
    [camera, nearest, onSelect],
  );

  useEffect(() => {
    setStreet({ state: "idle" });
  }, [camera.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, step]);

  const findStreetPhoto = async () => {
    setStreet({ state: "loading" });
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(
        `/api/streetview?lat=${camera.lat}&lon=${camera.lon}&radius=200`,
        { signal: controller.signal, cache: "no-store" },
      );
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `KartaView returned HTTP ${response.status}`);
      const photo = body.photos?.[0];
      if (!photo) {
        setStreet({
          state: "empty",
          message:
            "KartaView has no street-level photo within 200 m of this camera. Its coverage is crowd-sourced and thin outside cities.",
        });
        return;
      }
      setStreet({ state: "ready", photo });
    } catch (error) {
      const timedOut = (error as Error).name === "AbortError";
      setStreet({
        state: "error",
        message: timedOut ? "KartaView did not answer within 15 s." : (error as Error).message,
      });
    } finally {
      window.clearTimeout(timer);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${camera.name} camera view`}
      className="fixed inset-0 z-[80] flex flex-col bg-abyss/97 backdrop-blur-sm"
    >
      <div className="flex items-center justify-between gap-3 border-b border-line/80 px-3 py-2 md:px-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={tone}>{liveStateLabel(state)}</Badge>
            <Badge tone="neutral">fixed camera</Badge>
            {camera.hlsUrl ? <Badge tone="neutral">HLS</Badge> : <Badge tone="neutral">still</Badge>}
          </div>
          <h2 className="mt-0.5 truncate text-sm font-semibold text-foam">{camera.name}</h2>
          <p className="truncate text-[10px] text-mist/60">
            {camera.provider} · {camera.lat.toFixed(4)}, {camera.lon.toFixed(4)}
          </p>
        </div>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="Close camera view"
          className="rounded-lg border border-line px-2.5 py-1.5 text-[11px] text-mist hover:border-rose/50 hover:text-rose"
        >
          ✕ Close
        </button>
      </div>

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,55dvh)_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-1">
        <div className="relative min-h-0 bg-black">
          {hasVideo ? (
            <video
              ref={videoRef}
              className="h-full w-full object-contain"
              controls
              autoPlay
              muted
              playsInline
              poster={image.state === "ok" ? image.url : undefined}
              aria-label={`Live video from ${camera.name}`}
            />
          ) : image.state === "ok" ? (
            <img className="h-full w-full object-contain" src={image.url} alt={`Still from ${camera.name}`} />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-[11px] text-mist">
              {image.state === "error" ? (
                <>
                  <strong className="text-rose/90">No frame available</strong>
                  <span className="max-w-sm leading-relaxed">{image.message}</span>
                </>
              ) : (
                <>
                  <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" />
                  <span>Fetching the provider&rsquo;s frame…</span>
                </>
              )}
            </div>
          )}

          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-abyss/95 to-transparent p-3">
            <p className="text-[10px] leading-snug text-foam/90">
              Fixed camera. First person means this camera&rsquo;s viewpoint — it cannot walk or turn.
              {camera.hlsUrl ? " This source is HLS video." : " This source is a still the provider refreshes."}
            </p>
            {videoError ? (
              <p className="mt-1 text-[10px] leading-snug text-amber/90">
                {videoError} Showing the provider&rsquo;s still instead.
              </p>
            ) : null}
          </div>
        </div>

        <aside className="min-h-0 overflow-y-auto border-t border-line/80 bg-panel/70 lg:border-l lg:border-t-0">
          <section className="border-b border-line/70 px-4 py-3">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">Camera state</h3>
              <span className="flex items-center gap-1.5">
                <Badge tone={tone}>{liveStateLabel(state)}</Badge>
                <button
                  type="button"
                  onClick={onRefreshStatus}
                  disabled={refreshing}
                  className="rounded border border-line px-1.5 py-0.5 text-[9px] text-mist/70 hover:border-aqua/50 hover:text-foam disabled:opacity-50"
                >
                  {refreshing ? "Checking…" : "Re-check"}
                </button>
              </span>
            </div>
            <p className="text-[11px] leading-relaxed text-foam">{status?.reason ?? "Checking whether this feed is updating now…"}</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[10px]">
              <dt className="text-mist/60">Checked</dt>
              <dd className="tabular text-right text-mist/85">{status ? (status.checked ? formatStamp(status.checkedAt) : "not checked") : "—"}</dd>
              <dt className="text-mist/60">Evidence</dt>
              <dd className="truncate text-right text-mist/85">
                {!status?.checked ? "no result" : status.hls ? "media playlist advanced" : status.changed == null ? "one fetch" : status.changed ? "bytes changed" : "bytes identical"}
              </dd>
              <dt className="text-mist/60">HTTP</dt>
              <dd className="tabular text-right text-mist/85">{status?.httpStatus ?? "—"}</dd>
              <dt className="text-mist/60">Frame</dt>
              <dd className="tabular text-right text-mist/85">
                {image.state === "ok" ? formatBytes(image.bytes) : "—"}
              </dd>
              <dt className="text-mist/60">Last-Modified</dt>
              <dd className="text-right text-mist/85">{status?.lastModified ? formatStamp(status.lastModified) : "not supplied"}</dd>
            </dl>
            {image.state === "error" ? (
              <button type="button" onClick={() => setImageTick((value) => value + 1)} className="mt-2 rounded-md border border-line px-2 py-1 text-[10px] text-foam hover:border-aqua/60">
                Retry frame
              </button>
            ) : null}
            {videoError ? (
              <button
                type="button"
                onClick={() => {
                  setVideoError(null);
                  setVideoTick((value) => value + 1);
                }}
                className="ml-1 mt-2 rounded-md border border-line px-2 py-1 text-[10px] text-foam hover:border-aqua/60"
              >
                Retry video
              </button>
            ) : null}
            <p className="mt-2 text-[9px] leading-snug text-mist/45">
              LIVE means this check saw the feed updating: changing bytes, a fresh provider Last-Modified, or an HLS media playlist that advanced between two fetches 11 s apart. SNAPSHOT means a still answered but nothing showed it was updating, including when HLS did not advance but a still still worked. UNAVAILABLE means a completed check was refused, timed out, or had no still. NOT CHECKED means the sweep did not reach this feed or its batch failed; it says nothing about the camera. {camera.licence}
            </p>
          </section>

          <section className="border-b border-line/70 px-4 py-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">Nearest cameras</h3>
              <span className="text-[9px] text-mist/45">{nearest.length} nearby</span>
            </div>
            <div className="mb-2 flex gap-1.5">
              <button type="button" onClick={() => step(-1)} className="flex-1 rounded-md border border-line bg-deep/60 px-2 py-1.5 text-[10px] text-foam hover:border-aqua/60">
                ← Previous
              </button>
              <button type="button" onClick={() => step(1)} className="flex-1 rounded-md border border-line bg-deep/60 px-2 py-1.5 text-[10px] text-foam hover:border-aqua/60">
                Next →
              </button>
            </div>
            <ol className="space-y-1">
              {nearest.map((candidate) => (
                <li key={candidate.id}>
                  <button type="button" onClick={() => onSelect(candidate)} className="w-full rounded-md border border-line/60 bg-deep/40 px-2 py-1.5 text-left hover:border-aqua/40">
                    <span className="block truncate text-[10px] text-foam">{candidate.name}</span>
                    <span className="tabular block text-[9px] text-mist/50">
                      {cameraDistanceKm(camera, candidate).toFixed(1)} km · {candidate.provider}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </section>

          <section className="px-4 py-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">Street-level photo</h3>
              <button type="button" onClick={() => void findStreetPhoto()} className="rounded border border-line px-2 py-0.5 text-[9px] text-mist hover:border-aqua/50 hover:text-foam">
                {street.state === "loading" ? "Searching…" : "Find KartaView"}
              </button>
            </div>
            {street.state === "idle" ? (
              <p className="text-[9px] leading-snug text-mist/50">Optional dated still near this camera. KartaView is crowd-sourced, not live, and its coverage is thin.</p>
            ) : null}
            {street.state === "loading" ? <p className="text-[10px] text-mist/60">Asking KartaView…</p> : null}
            {street.state === "empty" || street.state === "error" ? (
              <p className="text-[10px] leading-snug text-mist/65">{street.message}</p>
            ) : null}
            {street.state === "ready" ? (
              <figure>
                <img src={street.photo.imageUrl} alt={`KartaView photo near ${camera.name}`} className="w-full rounded-md border border-line/70" />
                <figcaption className="mt-1 space-y-0.5 text-[9px] leading-snug text-mist/50">
                  <span className="block">
                    {street.photo.projection === "SPHERICAL"
                      ? "KartaView labels this photo spherical, but this viewer shows a flat image. It is not a look-around panorama."
                      : "Flat street-level photo, not a 360° panorama."}
                  </span>
                  <span className="block">
                    {street.photo.capturedAt ? `Captured ${formatStamp(street.photo.capturedAt)}` : "Capture date unknown"}
                    {street.photo.heading != null ? ` · heading ${Math.round(street.photo.heading)}°` : ""}
                    {street.photo.distanceM != null ? ` · ${Math.round(street.photo.distanceM)} m away` : ""}
                  </span>
                  <span className="block">KartaView contributors · CC BY-SA 4.0 · dated still, not live</span>
                </figcaption>
              </figure>
            ) : null}
          </section>

          <p className="px-4 pb-4 text-[9px] leading-snug text-mist/35">
            This camera is one fixed public traffic viewpoint. It is not a lake sensor, cannot be panned, and is not evidence of a bloom.
          </p>
        </aside>
      </div>
    </div>
  );
}
