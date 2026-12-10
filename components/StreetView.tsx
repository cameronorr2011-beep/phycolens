"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import { bearingToCompass, formatCoord, haversineKm } from "@/lib/geo";

interface SequenceImage {
  id: string;
  lat: number;
  lon: number;
  heading: number | null;
  isPano: boolean;
  capturedAt: string | null;
}

interface Sequence {
  id: string;
  index: number;
  total: number;
  images: SequenceImage[];
}

interface Shot {
  provider: "mapillary" | "google" | "kartaview";
  providerLabel?: string;
  imageUrl: string;
  capturedAt: string | null;
  distanceM: number;
  attribution: string;
  licence: string;
  note: string;
  id: string;
  lat: number;
  lon: number;
  isPano: boolean;
  heading: number | null;
}

interface Ready extends Shot {
  available: true;
  sequence: Sequence | null;
  nearby: Shot[];
  radiusM: number;
  notes?: string[];
}

interface Miss {
  available: false;
  reason: string;
  nearby: Shot[];
  radiusM?: number;
  notes?: string[];
}

interface Props {
  lat: number;
  lon: number;
  /** Keep the message cards clear of the species panel on a wide screen. */
  panelOpen?: boolean;
  /** Called when a step lands on a new photo, so the map pin follows. */
  onMove: (lat: number, lon: number) => void;
  onClose: () => void;
}

const STEP_IMAGE_SIZE = (isPano: boolean) => (isPano ? "2048" : "1024");

function imageUrlFor(image: { id: string; isPano: boolean }): string {
  return `/api/streetimagery/photo?imageId=${encodeURIComponent(image.id)}&size=${STEP_IMAGE_SIZE(image.isPano)}`;
}

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const p1 = lat1 * toRad;
  const p2 = lat2 * toRad;
  const dl = (lon2 - lon1) * toRad;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

function metres(aLat: number, aLon: number, bLat: number, bLon: number): number {
  return haversineKm(aLat, aLon, bLat, bLon) * 1000;
}

/**
 * Full-screen street-level view.
 *
 * A 360° Mapillary photo is drawn as an equirectangular sphere in WebGL, so the
 * view really turns and tilts. A flat photo falls back to a pan surface. Steps
 * walk the same Mapillary sequence, and a miss explains itself with the nearest
 * photos instead of an empty frame.
 */
export default function StreetView({ lat, lon, panelOpen = false, onMove, onClose }: Props) {
  const [status, setStatus] = useState<"loading" | "ready" | "none" | "error">("loading");
  const [payload, setPayload] = useState<Ready | null>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  const [miss, setMiss] = useState<Miss | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [forceFlat, setForceFlat] = useState(false);
  const [bearing, setBearing] = useState(0);
  const [fovDeg, setFovDeg] = useState(70);
  const [layers, setLayers] = useState<{ key: string; shot: Shot }[]>([]);
  const [shotLoading, setShotLoading] = useState(false);
  const [reload, setReload] = useState(0);

  const shotRef = useRef<Shot | null>(null);
  shotRef.current = shot;
  const payloadRef = useRef<Ready | null>(null);
  payloadRef.current = payload;

  // Load the best photo for the point. A step moves the map pin, which changes
  // `lat`/`lon`; when they already match the current shot, do not reload it.
  useEffect(() => {
    const current = shotRef.current;
    if (current && Math.abs(current.lat - lat) < 1e-7 && Math.abs(current.lon - lon) < 1e-7) return;
    let cancelled = false;
    setStatus("loading");
    setFailure(null);
    setMiss(null);
    setImageError(false);
    setForceFlat(false);
    const load = async () => {
      try {
        const response = await fetch(`/api/streetimagery?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&radius=300`, {
          cache: "no-store",
        });
        const body = (await response.json()) as Ready | Miss | { error?: string };
        if (cancelled) return;
        if (!response.ok) throw new Error((body as { error?: string }).error || `HTTP ${response.status}`);
        const result = body as Ready | Miss;
        if (result.available) {
          setPayload(result);
          setShot(result);
          setStatus("ready");
          setBearing(result.heading ?? 0);
        } else {
          setPayload(null);
          setShot(null);
          setMiss(result as Miss);
          setStatus("none");
        }
      } catch (error) {
        if (cancelled) return;
        setFailure((error as Error).message);
        setStatus("error");
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [lat, lon, reload]);

  const openPhoto = useCallback(async (photo: Shot) => {
    setStatus("loading");
    setFailure(null);
    setMiss(null);
    try {
      const response = await fetch(
        `/api/streetimagery?lat=${photo.lat.toFixed(6)}&lon=${photo.lon.toFixed(6)}&imageId=${encodeURIComponent(photo.id)}&radius=300`,
        { cache: "no-store" },
      );
      const body = (await response.json()) as Ready | Miss | { error?: string };
      if (!response.ok) throw new Error((body as { error?: string }).error || `HTTP ${response.status}`);
      const result = body as Ready | Miss;
      if (result.available) {
        setPayload(result);
        setShot(result);
        setStatus("ready");
        setBearing(result.heading ?? 0);
        onMove(result.lat, result.lon);
      } else {
        setMiss(result as Miss);
        setStatus("none");
      }
    } catch (error) {
      setFailure((error as Error).message);
      setStatus("error");
    }
  }, [onMove]);

  const sequence = payload?.sequence ?? null;
  const index = sequence && shot ? sequence.images.findIndex((image) => image.id === shot.id) : -1;
  const previous = index > 0 ? sequence!.images[index - 1] : null;
  const next = sequence && index >= 0 && index < sequence.images.length - 1 ? sequence.images[index + 1] : null;

  const goTo = useCallback(
    (image: SequenceImage) => {
      const parent = payloadRef.current;
      if (!parent) return;
      setImageError(false);
      setForceFlat(false);
      setShotLoading(true);
      setShot({
        provider: parent.provider,
        providerLabel: parent.providerLabel,
        attribution: parent.attribution,
        licence: parent.licence,
        note: parent.note,
        distanceM: 0,
        imageUrl: imageUrlFor(image),
        id: image.id,
        lat: image.lat,
        lon: image.lon,
        heading: image.heading,
        isPano: image.isPano,
        capturedAt: image.capturedAt,
      });
      setBearing(image.heading ?? 0);
      onMove(image.lat, image.lon);
    },
    [onMove],
  );

  const stepRef = useRef({ previous: null as SequenceImage | null, next: null as SequenceImage | null });
  stepRef.current = { previous, next };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft" && stepRef.current.previous) {
        event.preventDefault();
        goTo(stepRef.current.previous);
      } else if (event.key === "ArrowRight" && stepRef.current.next) {
        event.preventDefault();
        goTo(stepRef.current.next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goTo, onClose]);

  // Two layers at most: the old photo stays under the new one until it is ready.
  useEffect(() => {
    if (!shot) {
      setLayers([]);
      return;
    }
    setLayers((prev) => {
      if (prev[prev.length - 1]?.shot.id === shot.id) return prev;
      return [...prev.slice(-1), { key: `${shot.id}-${Date.now()}`, shot }];
    });
  }, [shot]);

  const handleReady = useCallback((key: string) => {
    setShotLoading(false);
    // Keep the old frame underneath for the length of the fade, then drop it.
    window.setTimeout(() => {
      setLayers((prev) => (prev[prev.length - 1]?.key === key ? prev.slice(-1) : prev));
    }, 380);
  }, []);

  const handleView = useCallback((relativeDeg: number, fov: number) => {
    const heading = shotRef.current?.heading ?? 0;
    const absolute = ((heading + relativeDeg) % 360 + 360) % 360;
    setBearing((previous) => (Math.abs(previous - absolute) < 0.5 ? previous : Math.round(absolute)));
    setFovDeg((previous) => (Math.abs(previous - fov) < 1 ? previous : Math.round(fov)));
  }, []);

  const nextInfo = next && shot ? { m: metres(shot.lat, shot.lon, next.lat, next.lon), b: bearingDeg(shot.lat, shot.lon, next.lat, next.lon) } : null;
  const compass = bearingToCompass(bearing);
  const layered = layers.length > 0;

  return (
    <div
      className={`fixed inset-x-0 top-0 z-30 overflow-hidden bg-abyss ${panelOpen ? "bottom-[46dvh] lg:bottom-0" : "bottom-0"}`}
      role="dialog"
      aria-modal="true"
      aria-label="Street-level view"
    >
      <div className="absolute inset-0">
        {layers.map((layer, i) => {
          const top = i === layers.length - 1;
          const visible = forceFlat || !layer.shot.isPano;
          return (
            <div key={layer.key} className="street-fade absolute inset-0">
              {visible ? (
                <FlatPhoto
                  src={layer.shot.imageUrl}
                  onReady={() => handleReady(layer.key)}
                  onError={() => {
                    if (top) setImageError(true);
                  }}
                  onView={top ? handleView : undefined}
                />
              ) : (
                <PanoSphere
                  src={layer.shot.imageUrl}
                  onReady={() => handleReady(layer.key)}
                  onError={() => {
                    if (top) setImageError(true);
                  }}
                  onView={top ? handleView : undefined}
                />
              )}
            </div>
          );
        })}
      </div>

      {!layered && status !== "ready" ? <div className="absolute inset-0 bg-deep" /> : null}

      {/* top bar */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 p-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <div className="glass pointer-events-auto rounded-lg px-2.5 py-1.5">
          <div className="flex items-center gap-1.5 text-[10px] text-foam">
            <span className={`h-1.5 w-1.5 rounded-full ${shot?.isPano && !forceFlat ? "bg-aqua" : "bg-sky"}`} />
            {shot ? (shot.isPano && !forceFlat ? "360° street view" : "Street photo · flat") : "Street view"}
            {shot ? (
              <span className="text-mist/50">
                · {shot.providerLabel ?? (shot.provider === "mapillary" ? "Mapillary" : shot.provider === "kartaview" ? "KartaView" : "Street View")}
              </span>
            ) : null}
          </div>
          {shot ? (
            <div className="tabular text-[9px] text-mist/60">
              {formatCoord(shot.lat, shot.lon)}
              {shot.distanceM > 0 ? ` · ${shot.distanceM} m from your point` : ""}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="glass pointer-events-auto rounded-lg px-2.5 py-1.5 text-[10px] text-foam hover:border-aqua/50"
        >
          ← Back to map
        </button>
      </div>

      {status === "loading" ? (
        <div className={`absolute inset-0 z-10 flex items-center justify-center p-3 ${panelOpen ? "lg:pr-[464px]" : ""}`}>
          <div className="glass flex items-center gap-2 rounded-lg px-3 py-2 text-[11px] text-mist">
            <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" />
            Looking for a street-level photo near this point…
          </div>
        </div>
      ) : null}

      {status === "none" || status === "error" ? (
        <div className={`absolute inset-0 z-10 flex items-center justify-center p-3 ${panelOpen ? "lg:pr-[464px]" : ""}`}>
          <div className="glass max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-xl p-4">
            <h2 className="text-sm font-semibold text-foam">
              {status === "none" ? "No street-level photo here" : "The photo check failed"}
            </h2>
            <p className="mt-1 text-[11px] leading-relaxed text-mist/80">
              {status === "none" ? miss?.reason : `${failure}. Nothing is drawn rather than a broken image.`}
            </p>
            {miss?.notes?.length ? (
              <ul className="mt-2 space-y-0.5 text-[9px] leading-snug text-mist/45">
                {miss.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            ) : null}

            {miss?.nearby?.length ? (
              <div className="mt-3">
                <div className="text-[9px] uppercase tracking-[0.14em] text-mist/60">Nearest photos</div>
                <ul className="mt-1 space-y-1">
                  {miss.nearby.map((photo) => {
                    const direction = bearingDeg(lat, lon, photo.lat, photo.lon);
                    return (
                      <li key={photo.id} className="flex items-center justify-between gap-2 rounded-md border border-line/70 bg-deep/60 px-2 py-1.5">
                        <span className="min-w-0">
                          <span className="tabular block text-[10px] text-foam">
                            {photo.distanceM} m · {bearingToCompass(direction)}
                          </span>
                          <span className="block text-[9px] text-mist/50">
                            {photo.capturedAt ? photo.capturedAt.slice(0, 10) : "date not given"}
                            {photo.isPano ? " · 360°" : " · flat"}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => void openPhoto(photo)}
                          className="shrink-0 rounded border border-aqua/40 bg-aqua/10 px-2 py-1 text-[10px] text-aqua hover:bg-aqua/20"
                        >
                          Open
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <p className="mt-3 text-[10px] leading-snug text-mist/50">
                There are no other photos to open near this point.
              </p>
            )}

            <div className="mt-3 flex gap-1.5">
              {status === "error" ? (
                <button
                  type="button"
                  onClick={() => setReload((value) => value + 1)}
                  className="flex-1 rounded-md border border-line bg-deep/70 py-1.5 text-[11px] text-foam hover:border-aqua/60"
                >
                  Try again
                </button>
              ) : null}
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-md bg-aqua py-1.5 text-[11px] font-semibold text-abyss hover:brightness-110"
              >
                Back to map
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {imageError ? (
        <div className="absolute inset-x-2 top-16 z-30 flex flex-wrap items-center gap-2 rounded-lg border border-amber/50 bg-panel/95 px-2.5 py-2 text-[10px] text-foam shadow-xl">
          <span className="min-w-0 flex-1">This photo did not load. It is shown as a plain dark frame, not a broken image.</span>
          {shot?.isPano ? (
            <button
              type="button"
              onClick={() => {
                setImageError(false);
                setForceFlat(true);
              }}
              className="rounded border border-line px-2 py-1 text-[10px] text-mist hover:border-aqua/50 hover:text-foam"
            >
              Show flat
            </button>
          ) : null}
          {next ? (
            <button
              type="button"
              onClick={() => goTo(next)}
              className="rounded border border-aqua/40 bg-aqua/10 px-2 py-1 text-[10px] text-aqua"
            >
              Next shot
            </button>
          ) : null}
        </div>
      ) : null}

      {/* bottom controls */}
      {status === "ready" && shot ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <div className="glass pointer-events-auto mx-auto flex max-w-md items-center gap-2 rounded-xl px-2 py-1.5">
            <div className="flex shrink-0 flex-col items-center" title={`Looking ${compass} ${Math.round(bearing)}°`}>
              <div className="relative h-10 w-10 rounded-full border border-line bg-abyss/70">
                <div className="absolute inset-0 transition-transform duration-150" style={{ transform: `rotate(${-bearing}deg)` }}>
                  <span className="absolute left-1/2 top-0.5 -translate-x-1/2 text-[7px] font-semibold text-aqua">N</span>
                  <span className="absolute left-1/2 top-1/2 h-2 w-px origin-bottom -translate-x-1/2 -translate-y-full bg-aqua" />
                </div>
              </div>
              <span className="tabular mt-0.5 text-[8px] text-mist/70">
                {compass} {Math.round(bearing)}°
              </span>
            </div>

            <button
              type="button"
              onClick={() => previous && goTo(previous)}
              disabled={!previous}
              aria-label="Previous photo in this sequence"
              className="h-10 w-11 shrink-0 rounded-lg border border-line bg-deep/80 text-[15px] text-foam disabled:opacity-30"
            >
              ◀
            </button>

            <div className="min-w-0 flex-1 text-center">
              <div className="text-[10px] font-medium text-foam">
                {sequence && index >= 0 ? `Shot ${index + 1} of ${sequence.total}` : shot.isPano ? "360° photo" : "Street photo"}
              </div>
              <div className="truncate text-[9px] text-mist/60">
                {shotLoading
                  ? "loading the next shot…"
                  : nextInfo
                    ? `next ${Math.max(1, Math.round(nextInfo.m))} m · ${bearingToCompass(nextInfo.b)}`
                    : sequence
                      ? "last shot in this sequence"
                      : "no sequence to step through"}
              </div>
              <div className="text-[8px] text-mist/40">{shot.isPano && !forceFlat ? "drag to look · wheel to zoom" : "drag to pan"}</div>
            </div>

            <button
              type="button"
              onClick={() => next && goTo(next)}
              disabled={!next}
              aria-label="Next photo in this sequence"
              className="h-10 w-11 shrink-0 rounded-lg border border-line bg-deep/80 text-[15px] text-foam disabled:opacity-30"
            >
              ▶
            </button>

            <div className="flex shrink-0 flex-col gap-1">
              <button
                type="button"
                onClick={() => zoomBy(-10)}
                aria-label="Zoom in"
                className="h-5 w-7 rounded border border-line bg-deep/80 text-[9px] text-mist"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => zoomBy(10)}
                aria-label="Zoom out"
                className="h-5 w-7 rounded border border-line bg-deep/80 text-[9px] text-mist"
              >
                −
              </button>
            </div>
          </div>
          <p className="mt-1 truncate text-center text-[8px] text-mist/45">
            {shot.capturedAt ? `${shot.capturedAt.slice(0, 10)} · ` : ""}
            {shot.attribution} · {shot.licence}
            {fovDeg ? ` · ${Math.round(fovDeg)}° view` : ""}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** Change the field of view of the active panorama or flat photo. */
const zoomListeners = new Set<(delta: number) => void>();
function zoomBy(delta: number) {
  for (const listener of zoomListeners) listener(delta);
}

type ViewProps = {
  src: string;
  onReady: () => void;
  onError: () => void;
  onView?: (relativeDeg: number, fovDeg: number) => void;
};

/** Equirectangular panorama on a WebGL sphere. No extra library, one texture. */
function PanoSphere({ src, onReady, onError, onView }: ViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const callbacks = useRef({ onReady, onError, onView });
  callbacks.current = { onReady, onError, onView };
  const glRef = useRef<WebGLRenderingContext | null>(null);
  const textureRef = useRef<WebGLTexture | null>(null);
  const renderRef = useRef<() => void>(() => {});
  const yaw = useRef(0);
  const pitch = useRef(0);
  const fov = useRef((70 * Math.PI) / 180);
  const drag = useRef<{ id: number; x: number; y: number; yaw: number; pitch: number } | null>(null);
  const uniforms = useRef<Record<string, WebGLUniformLocation | null>>({});

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { antialias: true, alpha: false, premultipliedAlpha: false });
    if (!gl) {
      callbacks.current.onError();
      return;
    }
    glRef.current = gl;

    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("shader");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      return shader;
    };

    let program: WebGLProgram;
    try {
      program = gl.createProgram() as WebGLProgram;
      gl.attachShader(
        program,
        compile(
          gl.VERTEX_SHADER,
          `attribute vec2 a_pos;
           varying vec2 v_uv;
           void main(){ v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }`,
        ),
      );
      gl.attachShader(
        program,
        compile(
          gl.FRAGMENT_SHADER,
          `precision mediump float;
           varying vec2 v_uv;
           uniform sampler2D u_tex;
           uniform float u_yaw, u_pitch, u_fov, u_aspect;
           const float PI = 3.141592653589793;
           void main(){
             float t = tan(u_fov * 0.5);
             vec2 p = vec2(v_uv.x * 2.0 - 1.0, 1.0 - v_uv.y * 2.0);
             vec3 dir = normalize(vec3(p.x * u_aspect * t, p.y * t, -1.0));
             float cp = cos(u_pitch), sp = sin(u_pitch);
             dir = vec3(dir.x, dir.y * cp - dir.z * sp, dir.y * sp + dir.z * cp);
             float cy = cos(u_yaw), sy = sin(u_yaw);
             dir = vec3(dir.x * cy - dir.z * sy, dir.y, dir.x * sy + dir.z * cy);
             float u = atan(dir.x, -dir.z) / (2.0 * PI) + 0.5;
             float v = 0.5 + asin(clamp(dir.y, -1.0, 1.0)) / PI;
             gl_FragColor = texture2D(u_tex, vec2(u, clamp(v, 0.0, 1.0)));
           }`,
        ),
      );
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
    } catch {
      callbacks.current.onError();
      return;
    }
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    uniforms.current = {
      texture: gl.getUniformLocation(program, "u_tex"),
      yaw: gl.getUniformLocation(program, "u_yaw"),
      pitch: gl.getUniformLocation(program, "u_pitch"),
      fov: gl.getUniformLocation(program, "u_fov"),
      aspect: gl.getUniformLocation(program, "u_aspect"),
    };

    const texture = gl.createTexture();
    textureRef.current = texture;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    const draw = () => {
      if (!canvasRef.current || canvasRef.current.clientWidth === 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(canvasRef.current.clientWidth * dpr));
      const height = Math.max(1, Math.round(canvasRef.current.clientHeight * dpr));
      if (canvasRef.current.width !== width || canvasRef.current.height !== height) {
        canvasRef.current.width = width;
        canvasRef.current.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uniforms.current.texture, 0);
      gl.uniform1f(uniforms.current.yaw, yaw.current);
      gl.uniform1f(uniforms.current.pitch, pitch.current);
      gl.uniform1f(uniforms.current.fov, fov.current);
      gl.uniform1f(uniforms.current.aspect, width / height);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    renderRef.current = draw;
    draw();

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw: yaw.current, pitch: pitch.current };
    };
    const onPointerMove = (event: PointerEvent) => {
      const active = drag.current;
      if (!active || active.id !== event.pointerId) return;
      yaw.current = active.yaw - (event.clientX - active.x) * 0.0034;
      pitch.current = Math.max(-1.3, Math.min(1.3, active.pitch + (event.clientY - active.y) * 0.0034));
      draw();
      callbacks.current.onView?.((yaw.current * 180) / Math.PI, (fov.current * 180) / Math.PI);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (drag.current?.id === event.pointerId) drag.current = null;
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      fov.current = Math.max(0.62, Math.min(1.75, fov.current + event.deltaY * 0.0012));
      draw();
      callbacks.current.onView?.((yaw.current * 180) / Math.PI, (fov.current * 180) / Math.PI);
    };
    const zoom = (delta: number) => {
      fov.current = Math.max(0.62, Math.min(1.75, fov.current + (delta * Math.PI) / 180));
      draw();
      callbacks.current.onView?.((yaw.current * 180) / Math.PI, (fov.current * 180) / Math.PI);
    };

    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    zoomListeners.add(zoom);

    return () => {
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      zoomListeners.delete(zoom);
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      glRef.current = null;
      textureRef.current = null;
    };
    // Setup runs once per mounted canvas; the image effect below swaps textures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const gl = glRef.current;
    const texture = textureRef.current;
    if (!gl || !texture) return;
    let cancelled = false;
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      if (cancelled) return;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      } catch {
        callbacks.current.onError();
        return;
      }
      yaw.current = 0;
      pitch.current = 0;
      fov.current = (72 * Math.PI) / 180;
      renderRef.current();
      callbacks.current.onView?.(0, (fov.current * 180) / Math.PI);
      callbacks.current.onReady();
    };
    image.onerror = () => {
      if (!cancelled) callbacks.current.onError();
    };
    image.src = src;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [src]);

  return <canvas ref={canvasRef} className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing" style={{ touchAction: "none" }} aria-label="360 degree street photo. Drag to look around." />;
}

/** Flat photo, panned by dragging. Used when the photo is not spherical. */
function FlatPhoto({ src, onReady, onError, onView }: ViewProps) {
  const box = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; panX: number; panY: number } | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [ready, setReady] = useState(false);

  const update = (next: { x: number; y: number }) => {
    const width = box.current?.clientWidth ?? 0;
    const relative = width ? -(next.x / width) * 120 : 0;
    setPan(next);
    onView?.(relative, 75);
  };

  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const width = box.current?.clientWidth ?? 1;
    const limitX = (width * 0.17) / 1;
    update({
      x: Math.max(-limitX, Math.min(limitX, active.panX + (event.clientX - active.x))),
      y: Math.max(-70, Math.min(70, active.panY + (event.clientY - active.y) * 0.35)),
    });
  };
  const end = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === event.pointerId) drag.current = null;
  };

  const zoom = (delta: number) => {
    // A flat photo cannot zoom out to anything new, so a small scale nod is all it gets.
    update({ x: Math.max(-60, Math.min(60, pan.x)), y: pan.y - delta * 0.4 });
  };
  useEffect(() => {
    zoomListeners.add(zoom);
    return () => {
      zoomListeners.delete(zoom);
    };
  });

  return (
    <div
      ref={box}
      className="absolute inset-0 overflow-hidden bg-black"
      style={{ touchAction: "none", cursor: "grab" }}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      role="img"
      aria-label="Street-level photo. Drag to pan."
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt="Street-level photo near this point"
        draggable={false}
        onLoad={() => {
          setReady(true);
          onView?.(0, 75);
          onReady();
        }}
        onError={onError}
        className={`absolute left-1/2 top-1/2 max-w-none select-none object-cover transition-opacity duration-300 ${ready ? "opacity-100" : "opacity-0"}`}
        style={{
          width: "160%",
          height: "132%",
          transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px)`,
        }}
      />
    </div>
  );
}
