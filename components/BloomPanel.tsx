"use client";

import { useEffect, useState } from "react";
import type { BloomResult, BloomStage } from "@/lib/bloom-scene";
import { formatStamp } from "@/lib/format";
import { Badge, Callout } from "./ui";

export type BloomUiState =
  | { state: "idle" }
  | { state: "loading"; stage: BloomStage; detail: string }
  | { state: "ready"; result: BloomResult }
  | { state: "error"; message: string; detail?: string };

export interface BloomTarget {
  label: string;
  bbox: [number, number, number, number];
  sampleNote?: string;
  /** The full searched area, when this target is a smaller Sentinel-2 sample. */
  areaBbox?: [number, number, number, number];
  /** True when bbox is a centre sample of a larger searched area. */
  sampled?: boolean;
}

export interface BloomRange {
  from: string;
  to: string;
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

export default function BloomPanel({
  state,
  target,
  range,
  visible,
  overlayError,
  onRun,
  onClose,
  onRetry,
  onCancel,
  onToggleVisible,
}: {
  state: BloomUiState;
  target: BloomTarget;
  range: BloomRange;
  visible: boolean;
  overlayError: string | null;
  onRun: (from: string, to: string) => void;
  onClose: () => void;
  onRetry: () => void;
  onCancel: () => void;
  onToggleVisible: () => void;
}) {
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  useEffect(() => {
    setFrom(range.from);
    setTo(range.to);
  }, [range.from, range.to]);

  const invalid = !from || !to || from > to;
  const loading = state.state === "loading";
  const sampled = Boolean(target.sampled);
  const dirty = state.state === "ready" && (from !== range.from || to !== range.to);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start justify-between border-b border-line/80 px-4 py-3">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="aqua">Sentinel-2 L2A</Badge>
            <Badge tone="neutral">{sampled ? "55 km sample" : "single scene"}</Badge>
            {state.state === "ready" ? <Badge tone="amber">{state.result.scene.datetime.slice(0, 10)}</Badge> : null}
            {dirty ? <Badge tone="amber">dates changed</Badge> : null}
          </div>
          <h2 className="mt-1 text-sm font-semibold text-foam">
            {sampled ? `Bloom sample near ${target.label}` : `Bloom evidence over ${target.label}`}
          </h2>
          <p className="text-[10px] text-mist/60">
            NDCI chlorophyll-a proxy · one dated scene {sampled ? "from a 55 km sample box" : "inside your date range"}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close bloom panel" className="rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam">
          ✕
        </button>
      </div>

      <div className="border-b border-line/70 px-4 py-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[9px] uppercase tracking-wider text-mist/50">Search area</div>
            <div className="truncate text-[11px] text-foam">{target.label}</div>
            {target.areaBbox ? (
              <div className="tabular text-[9px] text-mist/45">
                {target.areaBbox[0].toFixed(3)}, {target.areaBbox[1].toFixed(3)}, {target.areaBbox[2].toFixed(3)}, {target.areaBbox[3].toFixed(3)}
              </div>
            ) : null}
            <div className="mt-1 text-[9px] uppercase tracking-wider text-mist/50">Sentinel-2 sample box</div>
            <div className="tabular text-[9px] text-mist/45">
              {target.bbox[0].toFixed(3)}, {target.bbox[1].toFixed(3)}, {target.bbox[2].toFixed(3)}, {target.bbox[3].toFixed(3)}
              {target.sampleNote ? ` · ${target.sampleNote}` : ""}
            </div>
          </div>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-0.5 block text-[9px] uppercase tracking-wider text-mist/50">From</span>
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(event) => setFrom(event.target.value)}
              className="tabular w-full rounded border border-line bg-deep/70 px-2 py-1 text-[11px] text-foam [color-scheme:dark]"
            />
          </label>
          <label className="block">
            <span className="mb-0.5 block text-[9px] uppercase tracking-wider text-mist/50">To</span>
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(event) => setTo(event.target.value)}
              className="tabular w-full rounded border border-line bg-deep/70 px-2 py-1 text-[11px] text-foam [color-scheme:dark]"
            />
          </label>
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <button
            type="button"
            disabled={invalid || loading}
            onClick={() => onRun(from, to)}
            className="rounded-md bg-aqua px-2.5 py-1.5 text-[10px] font-semibold text-abyss hover:brightness-110 disabled:opacity-40"
          >
            {dirty ? "Query new dates" : state.state === "ready" ? "Query this range" : "Read scene"}
          </button>
          {loading ? (
            <button type="button" onClick={onCancel} className="rounded-md border border-line px-2.5 py-1.5 text-[10px] text-mist hover:border-rose/50 hover:text-rose">
              Cancel
            </button>
          ) : null}
          {invalid ? <span className="text-[9px] text-rose/80">Start date must be on or before end date.</span> : null}
        </div>
        <p className="mt-1 text-[9px] leading-snug text-mist/40">
          The query uses a single Sentinel-2 sample box centred on the searched area and your exact dates. A large search is reduced to a 55 km sample because
          one tile cannot cover it; both boxes are shown above. No scene is invented if none qualifies.
        </p>
        {dirty ? (
          <p className="mt-1.5 rounded border border-amber/30 bg-amber/10 px-2 py-1 text-[9px] leading-snug text-amber/90">
            The scene below is still the applied range {range.from} to {range.to}. Press “Query new dates” to replace it; the fields alone do not change the
            result.
          </p>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.state === "idle" ? (
          <div className="px-4 py-5 text-[11px] leading-relaxed text-mist/70">
            No scene is loaded for this area and range. Choose dates and press <strong className="text-foam">Read scene</strong> to read one dated
            Sentinel-2 scene.
          </div>
        ) : null}

        {state.state === "loading" ? (
          <div className="px-4 py-5">
            <div className="flex items-center gap-2 text-[11px] text-foam">
              <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" />
              <strong>Reading one Sentinel-2 scene</strong>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-mist/70">{state.detail}</p>
            <p className="mt-2 text-[9px] leading-snug text-mist/45">
              Earth Search finds the scene; B04, B05 and SCL COGs are read through HTTP range requests, then NDCI is computed in this browser. It can take
              10–40 s.
            </p>
            <button type="button" onClick={onCancel} className="mt-3 rounded-md border border-line px-2.5 py-1.5 text-[11px] text-mist hover:border-rose/50 hover:text-rose">
              Cancel
            </button>
          </div>
        ) : null}

        {state.state === "error" ? (
          <div className="px-4 py-4">
            <Callout tone="warn">
              <strong className="block text-amber">Bloom layer could not be built</strong>
              <span className="mt-1 block">{state.message}</span>
              {state.detail ? <span className="mt-1 block break-words text-[9px] text-amber/70">{state.detail}</span> : null}
            </Callout>
            <p className="mt-2 text-[10px] leading-snug text-mist/55">
              No alternative “bloom” is drawn. An empty or invented layer would be worse than this error. Try a wider date range or a smaller area.
            </p>
            <button type="button" onClick={onRetry} className="mt-2 rounded-md bg-aqua px-2.5 py-1.5 text-[11px] font-semibold text-abyss hover:brightness-110">
              Try again
            </button>
          </div>
        ) : null}

        {state.state === "ready" ? (
          <>
            {overlayError ? (
              <div className="px-4 pt-3">
                <Callout tone="warn">
                  <strong className="block text-amber">The statistics are valid, but the overlay did not draw</strong>
                  <span className="mt-1 block">{overlayError}</span>
                </Callout>
              </div>
            ) : null}
            <BloomDetails
              result={state.result}
              label={target.label}
              sampled={sampled}
              visible={visible}
              onToggleVisible={onToggleVisible}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

function BloomDetails({
  result,
  label,
  sampled,
  visible,
  onToggleVisible,
}: {
  result: BloomResult;
  label: string;
  sampled: boolean;
  visible: boolean;
  onToggleVisible: () => void;
}) {
  const { scene, stats } = result;
  const [w, s, e, n] = result.bbox;
  const hasSignal = stats.positiveShare >= 0.05;
  const hasColour = !result.washed;
  const sceneDate = scene.datetime.slice(0, 10);

  return (
    <>
      <div className="px-4 py-3">
        <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[10px]">
          <dt className="text-mist/60">Scene</dt>
          <dd className="tabular break-all text-right text-foam">{scene.id}</dd>
          <dt className="text-mist/60">Acquired</dt>
          <dd className="text-right text-foam">{formatStamp(scene.datetime)}</dd>
          <dt className="text-mist/60">Cloud cover</dt>
          <dd className="tabular text-right text-foam">{Number.isFinite(scene.cloudCover) ? `${scene.cloudCover.toFixed(2)}%` : "not reported"}</dd>
          <dt className="text-mist/60">Sample box (W,S,E,N)</dt>
          <dd className="tabular text-right text-foam">
            {w.toFixed(3)}, {s.toFixed(3)}, {e.toFixed(3)}, {n.toFixed(3)}
          </dd>
          <dt className="text-mist/60">Water analysed</dt>
          <dd className="text-right text-foam">
            ≈{Math.round(stats.waterAreaKm2).toLocaleString("en-US")} km² · {pct(stats.waterPixels / (result.size * result.size))} of the box
          </dd>
          <dt className="text-mist/60">Valid pixels</dt>
          <dd className="tabular text-right text-foam">
            {stats.validPixels.toLocaleString("en-US")} / {stats.waterPixels.toLocaleString("en-US")}
          </dd>
          <dt className="text-mist/60">NDCI median</dt>
          <dd className="tabular text-right text-foam">{stats.median.toFixed(3)}</dd>
          <dt className="text-mist/60">NDCI p90 / max</dt>
          <dd className="tabular text-right text-foam">
            {stats.p90.toFixed(3)} / {stats.max.toFixed(3)}
          </dd>
        </dl>
      </div>

      <div className="mx-4 rounded-lg border border-line/70 bg-deep/50 p-2.5">
        <p className="text-[10px] leading-relaxed text-mist/75">
          <strong className="text-foam">
            This is one dated scene over {sampled ? `a 55 km sample box near ${label}` : `the ${label} sample box`}
          </strong>
          , not a global bloom layer and not a time series. It is the latest
          low-cloud scene found inside the date range you chose. NDCI is a chlorophyll-a proxy; it is not a toxin measurement and does not by itself prove a
          harmful bloom event.
        </p>
        <p className={`mt-1.5 text-[10px] leading-snug ${hasSignal ? "text-amber" : "text-mist/55"}`}>
          {hasSignal
            ? `${pct(stats.positiveShare)} of valid water pixels have NDCI above 0.10 in this scene.`
            : "No elevated NDCI is present in this scene. That is a clear-water result, not evidence of a bloom."}
        </p>
      </div>

      <div className="px-4 py-3">
        <div className="mb-1 text-[10px] uppercase tracking-wider text-mist/60">NDCI colour on the map</div>
        {hasColour ? (
          <>
            <div className="h-2 rounded-full" style={{ background: "linear-gradient(90deg, rgba(250,230,120,0.5), #f7be3c, #f07823, #c82332)" }} />
            <div className="tabular mt-1 flex justify-between text-[8px] text-mist/45">
              <span>0.05</span>
              <span>0.10</span>
              <span>0.20</span>
              <span>0.30+</span>
            </div>
            <p className="mt-1 text-[9px] leading-snug text-mist/45">
              Colours: pale yellow above 0.05, amber above 0.10, orange above 0.20, red above 0.30. Bands: low 0.05, moderate 0.15, high 0.30.
              Transparent = water at or below 0.05, land, cloud or no valid retrieval. Scene {sceneDate}.
            </p>
          </>
        ) : (
          <>
            <div className="h-2 rounded-full" style={{ background: "rgba(110,132,152,0.45)" }} />
            <p className="mt-1 text-[9px] leading-snug text-mist/45">
              No colour: this scene reads at or below the low cut-off (0.05) — median NDCI {stats.median.toFixed(3)}. The faint grey-blue wash shows
              the water that was measured. Land, cloud and unread water stay clear. Scene {sceneDate}.
            </p>
          </>
        )}
        <button type="button" onClick={onToggleVisible} className="mt-2 w-full rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60">
          {visible ? "Hide bloom overlay" : "Show bloom overlay"}
        </button>
      </div>

      <div className="border-t border-line/70 px-4 py-3">
        <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">Sources and what this is</h3>
        <ul className="space-y-1 text-[9px] leading-snug text-mist/60">
          <li>
            <a href={scene.stacItemUrl} target="_blank" rel="noreferrer" className="text-sky/80 underline decoration-sky/30">
              Earth Search STAC item {scene.id}
            </a>{" "}
            · Element84 · Sentinel-2 L2A (ESA Copernicus)
          </li>
          <li>NDCI = (B05 red-edge − B04 red) / (B05 + B04), computed from the scene&rsquo;s COG windows.</li>
          <li>SCL class 6 is the water mask; cloud classes are excluded. No land is painted.</li>
          <li>No bloom date, toxicity, species or “event” claim is made. Check the relevant regional agency for an official HAB forecast.</li>
        </ul>
      </div>
    </>
  );
}
