/**
 * BLOOM HISTORY for the body of water under a click.
 *
 * BLOOM NOW answers "what does the water look like in the newest clear scene".
 * This module answers the other question: "how often did this water look
 * elevated before" — then turns the counts into a plain probability.
 *
 * How it works: one monthly window per month for the last 24 months, each read
 * by /api/bloom/history in its own Worker invocation (a 24-scene read cannot
 * fit in the 18-subrequest cap), then added up in lib/bloom-history-stats.ts.
 * Places are named from OpenStreetMap, so the panel talks about the water body,
 * not the map pin.
 *
 * The probability is the share of clear scenes that were elevated. It is an
 * estimate from past satellite colour, not a forecast, and no model ever writes
 * or changes a number here.
 */
import type { BloomHistoryMonth, BloomHistorySection, PredictionReadout } from "./predict/types";
import { summarizeHistory, historyMonths, HISTORY_WINDOW_MONTHS, MIN_CLEAR_SCENES, type HistoryMonthRead } from "./bloom-history-stats";
import { BLOOM_SAFETY, BLOOM_THRESHOLDS } from "./predict/bloom-view";

export { historyMonths, HISTORY_WINDOW_MONTHS };
/** A second look within a day is served from this browser's cache. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_PREFIX = "phycolens:bloom-history:v1";
const READ_TIMEOUT_MS = 30_000;
const DEFAULT_BUDGET_MS = 110_000;
const DEFAULT_CONCURRENCY = 3;
const MAX_SCENES = 24;

export interface BloomHistoryOptions {
  lat: number;
  lon: number;
  /** Base URL for the app's own routes. Empty in the browser. */
  baseUrl?: string;
  /** AI mode. When false no Groq request is made and the fixed sentence is used. */
  ai?: boolean;
  signal?: AbortSignal;
  now?: Date;
  timeBudgetMs?: number;
  concurrency?: number;
  /** Ignore a cached answer for this area. */
  force?: boolean;
  onProgress?: (detail: string) => void;
}

export interface RecentNdciReading {
  date: string;
  ndci: number;
  /** YYYY-MM window the reading came from. */
  month?: string;
  /** The Sentinel-2 scene and collection behind this monthly reading. */
  sceneId?: string | null;
  collection?: string | null;
  passTime?: string | null;
  tileId?: string | null;
  cloudPct?: number | null;
  windowKm?: number | null;
  /** Present only when the stored reading carries a chlorophyll value. */
  chlorophyllMgM3?: number | null;
}

export type BloomWindowStatus = "measured" | "no-scene" | "no-water-pixels" | "incomplete";

export interface BloomWindowState {
  month: string;
  status: BloomWindowStatus;
}

export interface RecentBloomReadings {
  readings: RecentNdciReading[];
  monthsAsked: number;
  /** The monthly windows asked for, newest first. */
  months: string[];
  /** Every window's outcome, so a gap can say why it is a gap. */
  states: BloomWindowState[];
  error: string | null;
}

/**
 * The newest clear NDCI readings for one point, for the trend line and the AI
 * summary. Each month is its own /api/bloom/history call, because one Worker
 * invocation cannot read eight scenes inside the subrequest cap. Three months
 * run at a time; the newest month is asked for first. Never throws.
 */
export async function readRecentBloomReadings(
  lat: number,
  lon: number,
  options: { count?: number; maxMonths?: number; baseUrl?: string; now?: Date } = {},
): Promise<RecentBloomReadings> {
  const want = Math.max(1, Math.min(8, options.count ?? 5));
  const months = historyMonths(options.now ?? new Date()).slice(0, Math.max(want, options.maxMonths ?? 8));
  const queue = [...months];
  const readings: RecentNdciReading[] = [];
  const states: BloomWindowState[] = [];
  let error: string | null = null;

  const worker = async () => {
    while (queue.length) {
      const month = queue.shift();
      if (!month) return;
      try {
        const body = (await getJson(
          `${options.baseUrl ?? ""}/api/bloom/history?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&month=${month}`,
          { headers: { accept: "application/json" }, cache: "no-store" },
          20_000,
        )) as {
          status?: string;
          month?: string;
          date?: string | null;
          ndci?: number | null;
          sceneId?: string | null;
          collection?: string | null;
          passTime?: string | null;
          tileId?: string | null;
          cloudPct?: number | null;
          windowKm?: number | null;
          chlorophyllMgM3?: number | null;
          error?: string | null;
        } | null;
        const status =
          body?.status === "measured" ||
          body?.status === "no-scene" ||
          body?.status === "no-water-pixels" ||
          body?.status === "incomplete"
            ? body.status
            : "incomplete";
        if (status === "measured" && typeof body?.ndci === "number" && Number.isFinite(body.ndci)) {
          const date = typeof body?.date === "string" ? body.date.slice(0, 10) : null;
          if (date) {
            readings.push({
              date,
              ndci: body.ndci,
              month: typeof body.month === "string" ? body.month : month,
              sceneId: typeof body.sceneId === "string" ? body.sceneId : null,
              collection: typeof body.collection === "string" ? body.collection : null,
              passTime: typeof body.passTime === "string" ? body.passTime : null,
              tileId: typeof body.tileId === "string" ? body.tileId : null,
              cloudPct: typeof body.cloudPct === "number" && Number.isFinite(body.cloudPct) ? body.cloudPct : null,
              windowKm: typeof body.windowKm === "number" && Number.isFinite(body.windowKm) ? body.windowKm : null,
              chlorophyllMgM3:
                typeof body?.chlorophyllMgM3 === "number" && Number.isFinite(body.chlorophyllMgM3)
                  ? body.chlorophyllMgM3
                  : null,
            });
            states.push({ month, status: "measured" });
            continue;
          }
        }
        states.push({ month, status: status === "measured" ? "incomplete" : status });
      } catch (caught) {
        states.push({ month, status: "incomplete" });
        error = (caught as Error).message;
      }
    }
  };

  await Promise.all([worker(), worker(), worker()]);
  readings.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  states.sort((a, b) => a.month.localeCompare(b.month));
  return {
    readings: readings.slice(0, want),
    monthsAsked: months.length,
    months,
    states,
    error: readings.length ? null : error,
  };
}

export function historyCacheKey(lat: number, lon: number): string {
  return `${CACHE_PREFIX}:${lat.toFixed(2)},${lon.toFixed(2)}`;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** A cached answer for this 1 km area, or null when it is older than a day. */
export function readCachedHistory(lat: number, lon: number): BloomHistorySection | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(historyCacheKey(lat, lon));
    if (!raw) return null;
    const value = JSON.parse(raw) as BloomHistorySection & { cachedAt?: string };
    if (!value || typeof value.cachedAt !== "string") return null;
    if (Date.now() - Date.parse(value.cachedAt) > CACHE_TTL_MS) return null;
    if (!Array.isArray(value.months)) return null;
    return { ...value, fromCache: true };
  } catch {
    return null;
  }
}

function writeCachedHistory(lat: number, lon: number, value: BloomHistorySection): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(historyCacheKey(lat, lon), JSON.stringify({ ...value, fromCache: false }));
  } catch {
    // A full or blocked storage is not a reason to lose the answer.
  }
}

async function getJson(url: string, init?: RequestInit, timeoutMs = READ_TIMEOUT_MS): Promise<unknown> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

interface WaterLookup {
  name: string | null;
  kind: string | null;
  hasPolygon: boolean;
}

async function lookupWater(baseUrl: string, lat: number, lon: number): Promise<WaterLookup> {
  try {
    const data = (await getJson(`${baseUrl}/api/water/at?lat=${lat}&lon=${lon}`, { cache: "no-store" }, 16_000)) as {
      name?: string | null;
      kind?: string | null;
      geojson?: unknown;
      reason?: string;
    } | null;
    return {
      name: typeof data?.name === "string" && data.name.trim() ? data.name.trim() : null,
      kind: typeof data?.kind === "string" ? data.kind : null,
      hasPolygon: Boolean(data?.geojson),
    };
  } catch {
    // A naming failure must not stop the history; the panel says it is unnamed.
    return { name: null, kind: null, hasPolygon: false };
  }
}

function displayName(water: WaterLookup, openSea: boolean): string {
  if (water.name) return water.name;
  if (openSea) return "the open sea at this point (no OSM water-body name)";
  return "this unnamed water body";
}

function templateReadout(section: {
  status: BloomHistorySection["status"];
  clearScenes: number;
  elevatedScenes: number;
  windowMonths: number;
  lastElevated: { date: string } | null;
  name: string;
}): string {
  if (section.status === "measured" || section.status === "thin") {
    const sample = `${section.elevatedScenes} of ${section.clearScenes} clear Sentinel-2 scenes over ${section.name} had an elevated NDCI`;
    const tail = section.lastElevated
      ? `the last was ${section.lastElevated.date}.`
      : "none reached the low cut-off in that window.";
    return `${sample}; ${tail} That is an estimate from past satellite colour, not a forecast.`;
  }
  return `No usable clear-scene history was read for ${section.name}, so no probability is given.`;
}

/**
 * Read, add up and word the bloom history for one point.
 *
 * Never throws: a failed month is a missing month, and the panel always gets a
 * section that says what was and was not read.
 */
export async function readBloomHistory(options: BloomHistoryOptions): Promise<BloomHistorySection> {
  const { lat, lon, baseUrl = "", ai = false, signal, now = new Date() } = options;
  const onProgress = options.onProgress;
  const cached = options.force ? null : readCachedHistory(lat, lon);
  if (cached) return cached;

  const started = Date.now();
  const budget = options.timeBudgetMs ?? DEFAULT_BUDGET_MS;
  const concurrency = Math.max(1, Math.min(6, options.concurrency ?? DEFAULT_CONCURRENCY));
  const months = historyMonths(now).slice(0, HISTORY_WINDOW_MONTHS);
  const period = { from: `${months[months.length - 1]}-01`, to: `${months[0]}-28` };

  onProgress?.("Naming the water body from OpenStreetMap…");
  const water = await lookupWater(baseUrl, lat, lon);

  const readings: HistoryMonthRead[] = [];
  const raw: BloomHistoryMonth[] = [];
  let index = 0;
  let stoppedForTime = false;
  let stoppedForSignal = false;

  const worker = async () => {
    while (index < months.length) {
      const month = months[index];
      index += 1;
      if (signal?.aborted) {
        stoppedForSignal = true;
        return;
      }
      if (Date.now() - started > budget) {
        stoppedForTime = true;
        return;
      }
      let read: BloomHistoryMonth;
      try {
        const body = (await getJson(
          `${baseUrl}/api/bloom/history?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&month=${month}`,
          { headers: { accept: "application/json" }, cache: "no-store" },
        )) as { ok?: boolean; status?: BloomHistoryMonth["status"]; date?: string | null; ndci?: number | null; cloudPct?: number | null; error?: string | null };
        const status = body?.status ?? "incomplete";
        read = {
          month,
          status,
          date: typeof body?.date === "string" ? body.date : null,
          ndci: typeof body?.ndci === "number" && Number.isFinite(body.ndci) ? body.ndci : null,
          cloudPct: typeof body?.cloudPct === "number" && Number.isFinite(body.cloudPct) ? body.cloudPct : null,
          error: typeof body?.error === "string" ? body.error : body?.ok === false ? "The month route refused the request." : null,
        };
      } catch (error) {
        read = {
          month,
          status: "incomplete",
          date: null,
          ndci: null,
          cloudPct: null,
          error: `The ${month} window could not be read: ${(error as Error).message}`,
        };
      }
      raw.push(read);
      readings.push(read);
      onProgress?.(
        `${readings.length} of ${months.length} months read · ${readings.filter((entry) => entry.status === "measured").length} clear scenes so far`,
      );
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, months.length) }, () => worker()));
  raw.sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));

  const summary = summarizeHistory(readings, BLOOM_THRESHOLDS.low);
  const openSea = !water.name && summary.clearScenes > 0;
  const name = displayName(water, openSea);

  // Every scene that was read said "no water at this point": that is a finding
  // about the point, not a failed look, so no history is claimed for it.
  const waterless =
    summary.clearScenes === 0 &&
    readings.length > 0 &&
    readings.length === months.length &&
    readings.every((entry) => entry.status === "no-water-pixels");

  let status: BloomHistorySection["status"] = summary.status;
  let summaryLine: string;
  if (waterless) {
    status = "not-water";
    summaryLine =
      "Every clear scene read had no JRC water pixels at this point, so there is no body of water here to give a bloom history for.";
  } else if (summary.clearScenes === 0) {
    status = "incomplete";
    summaryLine = `No clear Sentinel-2 scene with water pixels was read for ${name} in ${months.length} monthly windows, so no history is shown.`;
  } else if (summary.status === "thin") {
    summaryLine = `${name}: only ${summary.clearScenes} clear scene${summary.clearScenes === 1 ? "" : "s"} with water pixels, which is below the ${MIN_CLEAR_SCENES} needed for a probability. Counts only.`;
  } else {
    summaryLine = `${name}: elevated in ${summary.elevatedScenes} of ${summary.clearScenes} clear scenes over ${months.length} months.`;
  }

  const readout: PredictionReadout = {
    text: templateReadout({
      status,
      clearScenes: summary.clearScenes,
      elevatedScenes: summary.elevatedScenes,
      windowMonths: months.length,
      lastElevated: summary.lastElevated,
      name,
    }),
    source: "template",
    model: null,
    cause: ai ? "call-failed" : "ai-off",
  };

  const notes: string[] = [
    `Elevated means the scene's median NDCI is at or above ${BLOOM_THRESHOLDS.low}. Bands: none < ${BLOOM_THRESHOLDS.low} · low ${BLOOM_THRESHOLDS.low}–${BLOOM_THRESHOLDS.moderate} · moderate ${BLOOM_THRESHOLDS.moderate}–${BLOOM_THRESHOLDS.high} · high ≥ ${BLOOM_THRESHOLDS.high}.`,
    "A clear scene is a dated Sentinel-2 L2A scene under 30% scene cloud that was read with JRC water pixels and a usable NDCI in the 3 km window.",
    `One monthly window per month for ${months.length} months; the newest scene under the cloud cut in each window is read, and at most ${MAX_SCENES} scenes are read.`,
    "The probability is the share of clear scenes that were elevated. It is an estimate from past satellite colour, not a forecast.",
    "Green-looking water is not proof of a toxin. NDCI is an optical proxy, not a chlorophyll-a concentration.",
    "Months and seasons are labelled for the northern hemisphere.",
    "Cached in this browser for one day per 1 km area.",
  ];
  if (stoppedForTime) notes.push(`The read stopped after ${Math.round(budget / 1000)} s; only the months read above are counted.`);
  if (stoppedForSignal) notes.push("The read was cancelled; only the months read above are counted.");
  if (summary.scenesTried !== summary.clearScenes) {
    notes.push(
      `${summary.scenesTried} scene${summary.scenesTried === 1 ? " was" : "s were"} read but had no usable water pixels and are not counted as clear scenes.`,
    );
  }

  const section: BloomHistorySection = {
    status,
    waterName: water.name,
    waterKind: water.kind,
    openSea,
    windowMonths: months.length,
    period,
    monthsTried: months.length,
    scenesTried: summary.scenesTried,
    clearScenes: summary.clearScenes,
    elevatedScenes: summary.elevatedScenes,
    elevatedShare: summary.elevatedShare,
    medianNdci: summary.medianNdci,
    maxNdci: summary.maxNdci,
    strongest: summary.strongest,
    lastElevated: summary.lastElevated,
    probability: summary.probability,
    summary: summaryLine,
    safety: BLOOM_SAFETY,
    thresholds: { ...BLOOM_THRESHOLDS },
    cachedAt: new Date().toISOString(),
    fromCache: false,
    readout,
    notes,
    months: raw,
  };

  if (status !== "incomplete") writeCachedHistory(lat, lon, section);

  // Words about the final numbers, and only when AI mode is on. A null answer
  // keeps the fixed sentence above.
  if (ai && status !== "not-water") {
    onProgress?.("Writing the plain-words reading of these numbers…");
    try {
      const note = (await getJson(
        `${baseUrl}/api/bloom/history/note`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: water.name,
            openSea,
            clearScenes: summary.clearScenes,
            elevatedScenes: summary.elevatedScenes,
            medianNdci: summary.medianNdci,
            maxNdci: summary.maxNdci,
            strongest: summary.strongest ? `${summary.strongest.label} (${summary.strongest.kind}), mean NDCI ${summary.strongest.meanNdci} over ${summary.strongest.scenes} clear scenes` : null,
            lastElevated: summary.lastElevated?.date ?? null,
            probabilityText: summary.probability?.text ?? null,
            thin: summary.status === "thin",
          }),
        },
        24_000,
      )) as { text?: string | null; source?: string; model?: string | null; cause?: string | null } | null;
      if (note && typeof note.text === "string" && note.text.trim()) {
        section.readout = { text: note.text.trim(), source: "groq", model: note.model ?? null, cause: null };
      } else {
        section.readout = { ...readout, cause: (note?.cause as PredictionReadout["cause"]) ?? "call-failed" };
      }
    } catch {
      // The template stands.
    }
  }

  return section;
}
