/**
 * The data behind the reading panel's satellite history chart.
 *
 * One point is one clear monthly Sentinel-2 scene. A month with no clear scene
 * is absent, not zero, and the line breaks across it. This file is pure so the
 * gap, sort and short-history rules can be checked without a browser or network.
 */

export interface HistoryReading {
  /** YYYY-MM-DD of the satellite pass. */
  date: string;
  /** Median NDCI over water pixels. Missing values are dropped, never set to 0. */
  ndci: number | null;
  /** YYYY-MM of the monthly window. */
  month?: string | null;
  /** Present only when the stored scene carries a chlorophyll value. */
  chlorophyllMgM3?: number | null;
  sceneId?: string | null;
  collection?: string | null;
  passTime?: string | null;
  tileId?: string | null;
  cloudPct?: number | null;
  windowKm?: number | null;
}

export interface NormalizedHistoryReading extends HistoryReading {
  ndci: number;
}

export interface HistoryPoint extends NormalizedHistoryReading {
  x: number;
  y: number;
}

export interface HistoryChartModel {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  plotWidth: number;
  plotHeight: number;
  points: HistoryPoint[];
  /** One line per run of adjacent months. A null month breaks the run. */
  segments: HistoryPoint[][];
  yMin: number;
  yMax: number;
  zeroY: number;
  yTicks: { value: number; y: number }[];
  xLabels: { x: number; text: string; anchor: "start" | "middle" | "end" }[];
  missingMonths: string[];
}

export interface HistoryVerdict {
  kind: "none" | "short" | "enough";
  count: number;
  from: string | null;
  to: string | null;
  spanDays: number;
  firstValue: number | null;
  lastValue: number | null;
  change: number | null;
  sentence: string;
}

/** At least this many clear scenes... */
export const MIN_TREND_SCENES = 4;
/** ...over at least this many days, before the panel describes a change. */
export const MIN_TREND_SPAN_DAYS = 90;
/** The history source reads a 3 km window at 20 m. */
export const HISTORY_WINDOW_KM = 3;
export const HISTORY_GRID_M = 20;

const DAY_MS = 86_400_000;
const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;

function utcDay(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS;
}

function monthOrdinal(date: string): number {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

function monthText(ordinal: number): string {
  const year = Math.floor(ordinal / 12);
  const month = (ordinal % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Drop unusable readings, de-duplicate by date, and sort oldest first.
 *
 * A duplicate date keeps the reading with a source scene when one copy has it.
 * A null or non-finite NDCI is never turned into a zero.
 */
export function normalizeHistory(readings: readonly HistoryReading[]): NormalizedHistoryReading[] {
  const byDate = new Map<string, NormalizedHistoryReading>();
  for (const reading of readings) {
    if (!VALID_DATE.test(reading.date)) continue;
    if (reading.ndci == null || !Number.isFinite(reading.ndci)) continue;
    const clean: NormalizedHistoryReading = {
      ...reading,
      date: reading.date.slice(0, 10),
      ndci: reading.ndci,
      month: reading.month ?? reading.date.slice(0, 7),
    };
    const existing = byDate.get(clean.date);
    if (!existing || (!existing.sceneId && clean.sceneId)) byDate.set(clean.date, clean);
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * Split sorted readings into line runs that do not cross a missing month.
 *
 * A point in July and a point in September have August missing, so they are in
 * separate runs and no line is drawn through August. Two points in the same or
 * adjacent months share one run.
 */
export function historySegments(readings: readonly HistoryReading[]): NormalizedHistoryReading[][] {
  const clean = normalizeHistory(readings);
  const segments: NormalizedHistoryReading[][] = [];
  for (const reading of clean) {
    const last = segments[segments.length - 1];
    const previous = last?.[last.length - 1];
    if (!last || !previous || monthOrdinal(reading.date) - monthOrdinal(previous.date) > 1) {
      segments.push([reading]);
    } else {
      last.push(reading);
    }
  }
  return segments;
}

/** Monthly windows with no clear scene, within the windows the app asked for. */
export function missingHistoryMonths(readings: readonly HistoryReading[], windows?: readonly string[]): string[] {
  const clean = normalizeHistory(readings);
  const present = new Set(clean.map((reading) => reading.date.slice(0, 7)));
  if (windows?.length) {
    return windows
      .filter((month) => !present.has(month))
      .slice()
      .sort((a, b) => a.localeCompare(b));
  }

  if (clean.length < 2) return [];
  const first = monthOrdinal(clean[0].date);
  const last = monthOrdinal(clean[clean.length - 1].date);
  const missing: string[] = [];
  for (let ordinal = first; ordinal <= last; ordinal += 1) {
    const month = monthText(ordinal);
    if (!present.has(month)) missing.push(month);
  }
  return missing;
}

/**
 * The chart geometry. The width is clamped so the SVG can use a viewBox and
 * scale to its container without a fixed minimum width on a phone.
 */
export function buildHistoryChart(
  readings: readonly HistoryReading[],
  options: { width?: number; windowMonths?: readonly string[] } = {},
): HistoryChartModel {
  const width = Math.max(280, Math.min(720, options.width ?? 360));
  const height = 180;
  const left = 34;
  const right = 10;
  const top = 12;
  const bottom = 28;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const clean = normalizeHistory(readings);

  if (!clean.length) {
    return {
      width,
      height,
      left,
      right,
      top,
      bottom,
      plotWidth,
      plotHeight,
      points: [],
      segments: [],
      yMin: -0.1,
      yMax: 0.1,
      zeroY: top + plotHeight / 2,
      yTicks: [],
      xLabels: [],
      missingMonths: missingHistoryMonths([], options.windowMonths),
    };
  }

  const values = clean.map((reading) => reading.ndci);
  let yMin = Math.min(0, ...values);
  let yMax = Math.max(0, ...values);
  const pad = Math.max(0.05, (yMax - yMin) * 0.15);
  yMin -= pad;
  yMax += pad;

  const firstDay = utcDay(clean[0].date);
  const lastDay = utcDay(clean[clean.length - 1].date);
  const span = lastDay - firstDay;
  const xFor = (date: string) => (span <= 0 ? left + plotWidth / 2 : left + ((utcDay(date) - firstDay) / span) * plotWidth);
  const yFor = (value: number) => top + ((yMax - value) / (yMax - yMin)) * plotHeight;

  const points: HistoryPoint[] = clean.map((reading) => ({
    ...reading,
    x: round3(xFor(reading.date)),
    y: round3(yFor(reading.ndci)),
  }));
  const pointByDate = new Map(points.map((point) => [point.date, point]));
  const segments = historySegments(clean).map((segment) => segment.map((reading) => pointByDate.get(reading.date) as HistoryPoint));

  const tickValues = [...new Set([round3(yMax), 0, round3(yMin)])].sort((a, b) => b - a);
  const yTicks = tickValues.map((value) => ({ value, y: round3(yFor(value)) }));

  const xLabels =
    points.length === 1
      ? [{ x: points[0].x, text: points[0].date, anchor: "middle" as const }]
      : [
          { x: left, text: points[0].date, anchor: "start" as const },
          { x: left + plotWidth, text: points[points.length - 1].date, anchor: "end" as const },
        ];

  return {
    width,
    height,
    left,
    right,
    top,
    bottom,
    plotWidth,
    plotHeight,
    points,
    segments,
    yMin: round3(yMin),
    yMax: round3(yMax),
    zeroY: round3(yFor(0)),
    yTicks,
    xLabels,
    missingMonths: missingHistoryMonths(clean, options.windowMonths),
  };
}

/**
 * Say whether a trend can be judged, and print the numbers behind a change.
 *
 * Fewer than MIN_TREND_SCENES clear scenes, or a span under MIN_TREND_SPAN_DAYS,
 * gets no direction. A long enough series gets a first-to-last change, clearly
 * labelled as descriptive rather than a fitted trend or a forecast.
 */
export function historyVerdict(readings: readonly HistoryReading[]): HistoryVerdict {
  const clean = normalizeHistory(readings);
  if (!clean.length) {
    return {
      kind: "none",
      count: 0,
      from: null,
      to: null,
      spanDays: 0,
      firstValue: null,
      lastValue: null,
      change: null,
      sentence: "No clear scene is stored for this point in these monthly windows, so there is no series and no trend. That is missing data, not zero.",
    };
  }

  const first = clean[0];
  const last = clean[clean.length - 1];
  const spanDays = Math.max(0, Math.round(utcDay(last.date) - utcDay(first.date)));
  const firstValue = first.ndci;
  const lastValue = last.ndci;
  const count = clean.length;

  if (count < MIN_TREND_SCENES || spanDays < MIN_TREND_SPAN_DAYS) {
    return {
      kind: "short",
      count,
      from: first.date,
      to: last.date,
      spanDays,
      firstValue: round3(firstValue),
      lastValue: round3(lastValue),
      change: round3(lastValue - firstValue),
      sentence: `${count} clear scene${count === 1 ? "" : "s"} over ${spanDays} day${spanDays === 1 ? "" : "s"}. That is too short to judge a trend; at least ${MIN_TREND_SCENES} clear scenes over ${MIN_TREND_SPAN_DAYS} days are needed.`,
    };
  }

  const change = round3(lastValue - firstValue);
  const sign = change > 0 ? "+" : "";
  return {
    kind: "enough",
    count,
    from: first.date,
    to: last.date,
    spanDays,
    firstValue: round3(firstValue),
    lastValue: round3(lastValue),
    change,
    sentence: `First-to-last change: ${sign}${change.toFixed(3)} NDCI from ${firstValue.toFixed(3)} on ${first.date} to ${lastValue.toFixed(3)} on ${last.date}, across ${count} clear scenes. This is a descriptive change, not a fitted trend or a forecast.`,
  };
}

export const HISTORY_UNIT = "NDCI (unitless)";
export const HISTORY_CAPTION = `A Sentinel-2 satellite reading of a ${HISTORY_WINDOW_KM} km window around this point, not a measurement at the exact point. The window is sampled at ${HISTORY_GRID_M} m. A monthly window with no clear scene is a gap, never zero.`;
