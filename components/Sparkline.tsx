"use client";

export default function Sparkline({
  values,
  label,
  unit,
  color = "#35e0c4",
  width = 220,
  height = 38,
}: {
  values: (number | null)[];
  label: string;
  unit: string;
  color?: string;
  width?: number;
  height?: number;
}) {
  const clean = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (clean.length < 2) {
    return (
      <div className="rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
        <div className="text-[10px] uppercase tracking-wider text-mist/60">{label}</div>
        <div className="text-[10px] text-mist/50">no hourly history supplied</div>
      </div>
    );
  }

  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;
  const stepX = width / Math.max(1, values.length - 1);
  const points: string[] = [];
  values.forEach((v, i) => {
    if (typeof v !== "number") return;
    const x = i * stepX;
    const y = height - ((v - min) / span) * (height - 6) - 3;
    points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  });

  const first = points[0]?.split(",")[0] ?? "0";
  const last = points[points.length - 1]?.split(",")[0] ?? String(width);
  const areaPath = `M${points.join(" L")} L${last},${height} L${first},${height} Z`;

  return (
    <div className="rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-[10px] uppercase tracking-wider text-mist/70">{label}</span>
        <span className="tabular text-[10px] text-mist/70">
          {min.toFixed(1)}–{max.toFixed(1)} {unit}
        </span>
      </div>
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={`${label} last 24 hours`}>
        <path d={areaPath} fill={color} opacity="0.12" />
        <polyline points={points.join(" ")} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <div className="flex justify-between text-[9px] text-mist/45">
        <span>24 h ago</span>
        <span>now</span>
      </div>
    </div>
  );
}
