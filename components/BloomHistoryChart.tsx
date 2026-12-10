"use client";

import { Section } from "./ui";
import type { BloomWindowState } from "@/lib/bloom-history";
import {
  HISTORY_CAPTION,
  HISTORY_UNIT,
  HISTORY_WINDOW_KM,
  buildHistoryChart,
  historyVerdict,
  normalizeHistory,
  type HistoryReading,
} from "@/lib/bloom-history-chart";

/**
 * The historical satellite series for the selected point.
 *
 * One dot is one clear monthly Sentinel-2 scene. The line joins only adjacent
 * monthly windows; a month with no clear scene breaks it. There is no zero
 * point, and a short series says in words that it cannot show a trend.
 */
export default function BloomHistoryChart({
  readings,
  state,
  monthsAsked,
  windowMonths,
  states,
}: {
  readings: HistoryReading[];
  state: "loading" | "ready" | "unread";
  monthsAsked: number;
  windowMonths: string[];
  states: BloomWindowState[];
}) {
  if (state === "loading") {
    return (
      <Section title="Satellite history" hint="one clear scene per month">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-aqua" />
          Reading the last {monthsAsked || 8} monthly Sentinel-2 windows for this point…
        </p>
      </Section>
    );
  }

  const clean = normalizeHistory(readings);
  const allNoScene = states.length > 0 && states.every((window) => window.status === "no-scene");
  if (!clean.length) {
    return (
      <Section title="Satellite history" hint="one clear scene per month">
        <p className="break-words text-[10px] leading-snug text-mist/65">
          {state === "unread"
            ? "The monthly history route did not answer, so no series is drawn. Missing data is not zero."
            : allNoScene
              ? `No clear Sentinel-2 scene was stored for this point in the last ${monthsAsked || 8} monthly windows, so there is no series and no trend. Missing data is not zero.`
              : `No usable Sentinel-2 reading was stored for this point in the last ${monthsAsked || 8} monthly windows, so there is no series and no trend. Missing data is not zero.`}
        </p>
      </Section>
    );
  }

  const chart = buildHistoryChart(clean, { width: 360, windowMonths });
  const verdict = historyVerdict(clean);
  const first = clean[0];
  const last = clean[clean.length - 1];
  const missing = chart.missingMonths;
  const extraScenes = Math.max(0, clean.length - (monthsAsked || clean.length));
  const hasChlorophyll = clean.some((reading) => reading.chlorophyllMgM3 != null);
  const reasonCounts = states.reduce(
    (counts, window) => {
      if (window.status === "no-scene") counts.noScene += 1;
      if (window.status === "no-water-pixels") counts.noWater += 1;
      if (window.status === "incomplete") counts.incomplete += 1;
      return counts;
    },
    { noScene: 0, noWater: 0, incomplete: 0 },
  );
  const reasonText = [
    reasonCounts.noScene ? `${reasonCounts.noScene} no scene` : null,
    reasonCounts.noWater ? `${reasonCounts.noWater} scene${reasonCounts.noWater === 1 ? "" : "s"} with no usable water pixels` : null,
    reasonCounts.incomplete ? `${reasonCounts.incomplete} not read` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Section title="Satellite history" hint="Sentinel-2 L2A · one clear scene per month">
      <div className="grid min-w-0 grid-cols-2 gap-1">
        <div className="min-w-0 rounded border border-line/60 bg-deep/40 px-1.5 py-1">
          <div className="text-[8px] uppercase tracking-[0.1em] text-mist/45">Clear scenes</div>
          <div className="tabular text-[12px] font-medium text-foam">
            {clean.length}{" "}
            <span className="text-[8px] font-normal text-mist/45">
              {extraScenes
                ? `clear scenes · ${monthsAsked} windows + current`
                : `of ${monthsAsked || clean.length} windows`}
            </span>
          </div>
        </div>
        <div className="min-w-0 rounded border border-line/60 bg-deep/40 px-1.5 py-1">
          <div className="text-[8px] uppercase tracking-[0.1em] text-mist/45">Date range</div>
          <div className="tabular break-words text-[10px] font-medium leading-snug text-foam">
            {first.date} → {last.date}
          </div>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${chart.width} ${chart.height}`}
        className="mt-2 block w-full"
        role="img"
        aria-label={`NDCI history: ${clean.length} clear scenes from ${first.date} to ${last.date}. Missing months are gaps, not zero.`}
      >
        {chart.yTicks.map((tick) => (
          <g key={tick.value}>
            <line
              x1={chart.left}
              x2={chart.left + chart.plotWidth}
              y1={tick.y}
              y2={tick.y}
              stroke="#334155"
              strokeWidth="0.7"
              opacity={tick.value === 0 ? 0.9 : 0.45}
              strokeDasharray={tick.value === 0 ? "3 3" : undefined}
            />
            <text x={chart.left - 4} y={tick.y + 2.5} textAnchor="end" fontSize="9" fill="#94a3b8">
              {tick.value.toFixed(2)}
            </text>
          </g>
        ))}
        <line
          x1={chart.left}
          x2={chart.left + chart.plotWidth}
          y1={chart.top + chart.plotHeight}
          y2={chart.top + chart.plotHeight}
          stroke="#334155"
          strokeWidth="0.7"
        />
        {chart.segments.map((segment, index) =>
          segment.length > 1 ? (
            <polyline
              key={`segment-${index}`}
              points={segment.map((point) => `${point.x},${point.y}`).join(" ")}
              fill="none"
              stroke="#35e0c4"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null,
        )}
        {chart.points.map((point) => (
          <circle key={point.date} cx={point.x} cy={point.y} r="3.1" fill="#35e0c4" stroke="#081018" strokeWidth="1">
            <title>
              {`${point.date}: NDCI ${point.ndci.toFixed(3)} (unitless) · ${sourceLine(point)}`}
            </title>
          </circle>
        ))}
        {chart.xLabels.map((label) => (
          <text
            key={label.text}
            x={label.x}
            y={chart.height - 8}
            textAnchor={label.anchor}
            fontSize="9"
            fill="#94a3b8"
          >
            {label.text}
          </text>
        ))}
        <text x={chart.left} y={chart.top - 3} fontSize="9" fill="#94a3b8">
          {HISTORY_UNIT}
        </text>
      </svg>

      <p className="mt-1 break-words text-[9px] leading-snug text-mist/50">
        The line joins adjacent monthly windows only; no line crosses a gap.
      </p>

      <p className={`mt-1.5 break-words text-[9px] leading-snug ${verdict.kind === "short" ? "text-amber-200/80" : "text-mist/70"}`}>
        {verdict.sentence}
      </p>

      <p className="mt-1 break-words text-[9px] leading-snug text-mist/50">
        {missing.length
          ? `No usable reading in ${missing.join(", ")}${reasonText ? ` (${reasonText})` : ""}. The line breaks at each gap; no value is drawn there.`
          : `Every monthly window from ${first.date.slice(0, 7)} to ${last.date.slice(0, 7)} has a clear scene.`}
      </p>

      <div className="mt-2 text-[8px] uppercase tracking-[0.12em] text-mist/45">
        Readings and source {hasChlorophyll ? "· NDCI and chlorophyll" : "· NDCI"}
      </div>
      <ul className="mt-1 min-w-0 space-y-1">
        {clean.map((reading) => (
          <li key={reading.date} className="min-w-0 rounded border border-line/50 bg-deep/30 px-1.5 py-1 text-[9px] leading-snug">
            <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span className="tabular font-medium text-foam">{reading.date}</span>
              <span className="tabular text-aqua">NDCI {reading.ndci.toFixed(3)}</span>
              <span className="text-[8px] text-mist/40">unitless</span>
              {reading.chlorophyllMgM3 != null ? (
                <span className="tabular text-[#5eead4]">
                  Chlorophyll {reading.chlorophyllMgM3.toFixed(2)} mg/m³
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 break-words text-[8px] leading-snug text-mist/45">
              {collectionLabel(reading.collection)} · scene{" "}
              <span className="break-all">{reading.sceneId ?? "not returned"}</span> · pass{" "}
              {passLabel(reading.passTime)} · {reading.windowKm ?? HISTORY_WINDOW_KM} km window
            </div>
          </li>
        ))}
      </ul>

      <p className="mt-2 break-words text-[9px] leading-snug text-mist/50">{HISTORY_CAPTION}</p>
      {!hasChlorophyll ? (
        <p className="mt-1 break-words text-[8px] leading-snug text-mist/40">
          These scene records store NDCI only. Chlorophyll is shown when a stored reading carries it; no value is invented here.
        </p>
      ) : null}
    </Section>
  );
}

function collectionLabel(value: string | null | undefined): string {
  if (!value) return "collection not returned";
  if (value === "sentinel-2-l2a") return "Sentinel-2 L2A";
  return value;
}

function passLabel(value: string | null | undefined): string {
  if (!value) return "time not returned";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;
}

function sourceLine(reading: HistoryReading): string {
  return `${collectionLabel(reading.collection)}, scene ${reading.sceneId ?? "not returned"}, pass ${passLabel(reading.passTime)}, ${reading.windowKm ?? HISTORY_WINDOW_KM} km window`;
}
