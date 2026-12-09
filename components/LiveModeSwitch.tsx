"use client";

/**
 * One three-way switch for the map data: Live, Legacy, Live Predictions.
 * MapApp owns the chosen mode; this is only the control, so the same value is
 * shared by every panel that renders it.
 */
export type LiveMode = "live" | "legacy" | "predictions";

const OPTIONS: { id: LiveMode; label: string }[] = [
  { id: "live", label: "Live" },
  { id: "legacy", label: "Legacy" },
  { id: "predictions", label: "Live Predictions" },
];

export default function LiveModeSwitch({
  mode,
  onChange,
}: {
  mode: LiveMode;
  onChange: (mode: LiveMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Map data mode"
      className="flex flex-wrap items-center gap-1 border-b border-line/70 bg-deep/30 px-3 py-1.5"
    >
      <span className="mr-0.5 text-[9px] uppercase tracking-[0.14em] text-mist/50">Mode</span>
      {OPTIONS.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={mode === option.id}
          onClick={() => onChange(option.id)}
          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
            mode === option.id
              ? "border-aqua/60 bg-aqua/15 text-aqua"
              : "border-line/60 bg-panel/60 text-mist/70 hover:text-foam"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
