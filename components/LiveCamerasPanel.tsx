"use client";

import type { CameraLiveness, LiveCamera } from "@/lib/live-cameras";
import { liveStateLabel, liveStateTone } from "@/lib/live-cameras";
import { Badge } from "./ui";

const ORDER: Record<string, number> = { live: 0, snapshot: 1, unavailable: 2, unchecked: 3, checking: 4 };

export default function LiveCamerasPanel({
  cameras,
  liveness,
  liveOnly,
  onToggleLiveOnly,
  onRefresh,
  checking,
  checked,
  total,
  error,
  onSelect,
  onClose,
}: {
  cameras: LiveCamera[];
  liveness: Record<string, CameraLiveness>;
  liveOnly: boolean;
  onToggleLiveOnly: () => void;
  onRefresh: () => void;
  checking: boolean;
  checked: number;
  total: number;
  error: string | null;
  onSelect: (camera: LiveCamera) => void;
  onClose: () => void;
}) {
  const live = cameras.filter((camera) => liveness[camera.id]?.state === "live");
  const shown = liveOnly ? live : cameras;
  const sorted = [...shown].sort((a, b) => {
    const order = (ORDER[liveness[a.id]?.state ?? "checking"] ?? 3) - (ORDER[liveness[b.id]?.state ?? "checking"] ?? 3);
    return order || a.name.localeCompare(b.name);
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start justify-between border-b border-line/80 px-4 py-3">
        <div>
          <div className="flex items-center gap-1.5">
            <Badge tone="aqua">{live.length} live now</Badge>
            <Badge tone="neutral">of {total}</Badge>
          </div>
          <h2 className="mt-1 text-sm font-semibold text-foam">Fixed public cameras</h2>
          <p className="text-[10px] text-mist/60">
            TfL JamCams and Caltrans CCTV · checked {checked}/{total}
            {checking ? " · checking…" : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close camera list"
          className="rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam"
        >
          ✕
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-line/70 px-4 py-2">
        <button
          type="button"
          onClick={onToggleLiveOnly}
          aria-pressed={liveOnly}
          className={`rounded-full border px-2.5 py-1 text-[10px] transition ${
            liveOnly ? "border-aqua/60 bg-aqua/15 text-aqua" : "border-line text-mist hover:border-aqua/40 hover:text-foam"
          }`}
        >
          {liveOnly ? "Live only" : "All states"}
        </button>
        <button
          type="button"
          onClick={onRefresh}
          disabled={checking}
          className="rounded-full border border-line px-2.5 py-1 text-[10px] text-mist hover:border-aqua/40 hover:text-foam disabled:opacity-50"
        >
          {checking ? "Checking…" : "Re-check all"}
        </button>
      </div>

      {error ? (
        <div className="mx-3 mt-2 rounded border border-amber/35 bg-amber/10 px-2.5 py-2 text-[10px] leading-snug text-amber/90">
          {error}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {sorted.length === 0 ? (
          <p className="px-4 py-6 text-[11px] text-mist/60">
            {liveOnly ? "No feed is demonstrably live right now. Switch back to all states to see snapshots and unavailable feeds." : "No cameras loaded."}
          </p>
        ) : null}
        {sorted.map((camera) => {
          const status = liveness[camera.id];
          const state = status?.state ?? "checking";
          const tone = liveStateTone(state);
          return (
            <button
              key={camera.id}
              type="button"
              onClick={() => onSelect(camera)}
              className="block w-full border-b border-line/50 px-4 py-2.5 text-left transition hover:bg-line/25"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[11px] font-medium text-foam">{camera.name}</span>
                <Badge tone={tone}>{liveStateLabel(state)}</Badge>
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-2 text-[9px] text-mist/55">
                <span className="truncate">
                  {camera.provider} · {camera.kind === "hls" ? "HLS video" : "refresh still"}
                </span>
                <span className="tabular shrink-0">
                  {camera.lat.toFixed(3)}, {camera.lon.toFixed(3)}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 text-[9px] leading-snug text-mist/45">
                {status?.reason ?? "Waiting for the liveness check…"}
              </p>
            </button>
          );
        })}
      </div>

      <p className="border-t border-line/70 px-4 py-2 text-[9px] leading-snug text-mist/40">
        These are fixed road-traffic cameras. None is aimed at a lake, and LIVE only means the feed is updating now.
      </p>
    </div>
  );
}
