/**
 * The panel answer for one clicked point: GET /api/live.
 *
 * The route answers one point in one of two modes:
 *   live   — as close to now as each keyless source allows; `date` is ignored.
 *   legacy — the past, on the requested date, where a source keeps history.
 *
 * The answer is a fixed list of groups, and every value carries the real date it
 * stands for under its own key. A value that cannot be read is null, with the
 * reason in that group's note. A source that is slow gets about four seconds and
 * a note; it never holds the other groups or fails the response.
 *
 * Bloom reuses lib/predict/bloomnow.ts (Sentinel-2 L2A NDCI, newest clear scene
 * within 20 days; for a past date, the same reader over that month). There is no
 * second Sentinel-2 query in this route.
 *
 * Groups are cached in memory for five minutes per rounded point (three
 * decimals). A cached group says its age in the note.
 */
import { bandForNdci, readBloomNow, readHistoryMonth } from "@/lib/predict/bloomnow";
import { findNearestWater } from "@/lib/predict/waternear";
import { estimateBloom } from "@/lib/predict/bloom-estimate";
import type { BloomNowSection } from "@/lib/predict/types";
import { readLand, readSpecies, readWater, readWeather, SourceTimeout, type LandReading } from "./sources";

export type LiveMode = "live" | "legacy";

/** One group the panel renders: a title, values, and one note line. */
export interface LiveGroup {
  title: string;
  values: Record<string, number | string | null>;
  note: string;
}

export interface LiveAnswer {
  ok: true;
  mode: LiveMode;
  lat: number;
  lon: number;
  groups: LiveGroup[];
}

export interface LiveOptions {
  /** Per-source timeout. About four seconds, as the panel promises. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Test seam: decide land without reading a JRC tile. */
  landCheck?: (lat: number, lon: number) => Promise<LandReading>;
}

export const LIVE_GROUP_TIMEOUT_MS = 8000;
export const LIVE_GROUP_CACHE_MS = 5 * 60 * 1000;
/** A last good value is kept this long per coordinate, so a timeout is not a hole. */
export const LAST_GOOD_MS = 24 * 60 * 60 * 1000;
/**
 * Hard ceiling for outbound requests in one click. The platform cap is about 18
 * per invocation; this route stops at 16, leaving room for one retry or one
 * coarser-cell fallback. The test counts a cold live click and fails above 16.
 */
export const MAX_SUBREQUESTS = 16;

/**
 * Hosts the Sentinel-2 bloom reader talks to. The global wrapper below counts
 * and refuses only these, so a concurrent request to another source is not
 * touched by another click's budget.
 */
const BLOOM_HOSTS = ["earth-search.aws.element84.com", "sentinel-cogs", "storage.googleapis.com"];

type Budget = { used: number; limit: number; refused: boolean };

function budgetExceeded(limit: number): Error {
  return new Error(`the subrequest budget of ${limit} for this click was used`);
}

/** A fetch that counts every call and refuses one past the budget. */
function countedFetch(baseFetch: typeof fetch, budget: Budget, onlyHosts?: string[]): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (onlyHosts && !onlyHosts.some((host) => url.includes(host))) return baseFetch(input, init);
    if (budget.used >= budget.limit) {
      budget.refused = true;
      return Promise.reject(budgetExceeded(budget.limit));
    }
    budget.used += 1;
    return baseFetch(input, init);
  }) as typeof fetch;
}

/**
 * Run the bloom reader under the same counter. It calls the global fetch, so the
 * wrapper is installed for the length of this one call and removed after it.
 * The wrapper ignores every host except the Sentinel-2 ones, so another request
 * served by the same isolate keeps its own fetches untouched.
 */
async function underBudget<T>(budget: Budget, baseFetch: typeof fetch, task: () => Promise<T>): Promise<T> {
  const previous = globalThis.fetch;
  const wrapped = countedFetch(baseFetch, budget, BLOOM_HOSTS);
  globalThis.fetch = wrapped;
  try {
    return await task();
  } finally {
    if (globalThis.fetch === wrapped) globalThis.fetch = previous;
  }
}

type CacheEntry = { at: number; group: LiveGroup; ttl?: number };
type LandEntry = { at: number; land: LandReading };
type GoodEntry = { at: number; values: Record<string, number | string | null>; note: string };

const store = globalThis as unknown as {
  __phycoLiveGroups?: Map<string, CacheEntry>;
  __phycoLiveLand?: Map<string, LandEntry>;
  __phycoLiveWater?: Map<string, GoodEntry>;
  __phycoLiveBloom?: Map<string, GoodEntry>;
};
const groups = store.__phycoLiveGroups ?? new Map<string, CacheEntry>();
const landCache = store.__phycoLiveLand ?? new Map<string, LandEntry>();
const lastWater = store.__phycoLiveWater ?? new Map<string, GoodEntry>();
const lastBloom = store.__phycoLiveBloom ?? new Map<string, GoodEntry>();
store.__phycoLiveGroups = groups;
store.__phycoLiveLand = landCache;
store.__phycoLiveWater = lastWater;
store.__phycoLiveBloom = lastBloom;

/** Test-only: forget every cached group and every last good value. */
export function clearLiveCache(): void {
  groups.clear();
  landCache.clear();
  lastWater.clear();
  lastBloom.clear();
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function withCacheAge(note: string, ageSeconds: number): string {
  const line = `cached ${ageSeconds} s ago`;
  return note ? `${note}; ${line}` : line;
}

/** A promise that gives up after `ms`, so one source cannot hold the answer. */
async function limit<T>(label: string, task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SourceTimeout(label)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isTimeout(error: unknown): boolean {
  const name = (error as Error)?.name;
  return name === "SourceTimeout" || name === "TimeoutError" || name === "AbortError";
}

async function cachedGroup(key: string, build: () => Promise<LiveGroup>): Promise<LiveGroup> {
  const hit = groups.get(key);
  const ttl = hit?.ttl ?? LIVE_GROUP_CACHE_MS;
  if (hit && Date.now() - hit.at < ttl) {
    const age = Math.max(1, Math.round((Date.now() - hit.at) / 1000));
    return { ...hit.group, note: withCacheAge(hit.group.note, age) };
  }
  const group = await build();
  // A failed scene is a moment, not a fact for five minutes: let the next click
  // try again after half a minute instead of repeating the same failure.
  const status = group.values.status;
  const failedNote = /did not answer|no answer|failed|timed out|timeout/i.test(group.note);
  const transient =
    status === "incomplete" || status === "no-scene" || status === "error" || status === "timeout" || failedNote;
  groups.set(key, { at: Date.now(), group, ttl: transient ? 30_000 : LIVE_GROUP_CACHE_MS });
  return group;
}

// ---------------------------------------------------------------------------
// Bloom — the existing BLOOM NOW reader, not a second NDCI query
// ---------------------------------------------------------------------------

function bloomGroupFromNow(section: BloomNowSection): LiveGroup {
  if (section.status === "measured" && section.ndci != null && section.scene != null) {
    return {
      title: "Bloom",
      values: {
        ndci: round(section.ndci, 3),
        sceneDate: section.scene.date,
        status: bandForNdci(section.ndci),
        cloudPct: section.scene.cloudPct,
        waterPixels: section.observedPixels,
        sceneSource: "Sentinel-2 L2A via Element 84 Earth Search",
        sceneId: section.scene.id,
        sceneCollection: section.scene.collection ?? null,
        scenePassTime: section.scene.datetime ?? null,
        sceneWindowKm: section.windowKm,
      },
      note: section.scene.cloudPct == null ? "newest clear scene" : `newest clear scene, ${section.scene.cloudPct}% cloud`,
    };
  }
  return {
    title: "Bloom",
    values: {
      ndci: null,
      sceneDate: section.lastClearScene?.date ?? null,
      status: section.status,
      cloudPct: section.lastClearScene?.cloudPct ?? null,
      sceneSource: "Sentinel-2 L2A via Element 84 Earth Search",
    },
    note: section.summary,
  };
}

function bloomGroupFromMonth(read: Awaited<ReturnType<typeof readHistoryMonth>>, date: string): LiveGroup {
  if (read.status === "measured" && read.ndci != null && read.date != null) {
    return {
      title: "Bloom",
      values: {
        ndci: round(read.ndci, 3),
        sceneDate: read.date,
        status: bandForNdci(read.ndci),
        cloudPct: read.cloudPct,
        waterPixels: read.observedPixels,
        sceneSource: "Sentinel-2 L2A via Element 84 Earth Search",
        sceneId: read.sceneId,
        sceneCollection: read.collection,
        scenePassTime: read.passTime,
        sceneWindowKm: read.windowKm,
      },
      note: `newest clear scene on or before ${date}`,
    };
  }
  return {
    title: "Bloom",
    values: { ndci: null, sceneDate: null, status: read.status, cloudPct: read.cloudPct },
    note: read.error ?? `No clear Sentinel-2 scene on or before ${date} in this month.`,
  };
}

async function readBloomGroup(
  lat: number,
  lon: number,
  mode: LiveMode,
  date: string | null,
  timeoutMs: number,
  budget: Budget,
  baseFetch: typeof fetch,
): Promise<LiveGroup> {
  try {
    if (mode === "legacy" && date) {
      const month = date.slice(0, 7);
      const read = await underBudget(budget, baseFetch, () =>
        limit("Bloom", readHistoryMonth(lat, lon, month, date), timeoutMs),
      );
      return bloomGroupFromMonth(read, date);
    }
    // One scene, not two: the subrequest budget covers exactly one Sentinel-2
    // read per click, and the note says so when that scene has no water pixels.
    const section = await underBudget(budget, baseFetch, () =>
      limit("Bloom", readBloomNow(lat, lon, { maxScenes: 1 }), timeoutMs),
    );
    return bloomGroupFromNow(section);
  } catch (error) {
    return {
      title: "Bloom",
      values: { ndci: null, sceneDate: null, status: "timeout" },
      note: isTimeout(error) ? "Bloom did not answer in time." : `Bloom failed: ${(error as Error).message}.`,
    };
  }
}

// ---------------------------------------------------------------------------
// The groups
// ---------------------------------------------------------------------------

function weatherGroup(reading: Awaited<ReturnType<typeof readWeather>>): LiveGroup {
  return {
    title: "Weather",
    // tempC is the same 2 m air temperature under the plain key a reader may
    // expect. Water temperature lives in the Water group, never here.
    values: {
      tempC: reading.airTempC,
      airTempC: reading.airTempC,
      windKph: reading.windKph,
      precipMm: reading.precipMm,
      observedAt: reading.observedAt,
      source: "Open-Meteo forecast API",
      sourceUrl: "https://api.open-meteo.com/v1/forecast",
    },
    note: reading.note,
  };
}

function speciesGroup(reading: Awaited<ReturnType<typeof readSpecies>>): LiveGroup {
  return {
    title: "Species",
    values: {
      records: reading.records,
      newest: reading.newest,
      source: "iNaturalist observations within 10 km",
      sourceUrl: "https://api.inaturalist.org/v1/observations",
    },
    note: reading.note,
  };
}

function waterGroup(reading: Awaited<ReturnType<typeof readWater>>): LiveGroup {
  return {
    title: "Water",
    values: {
      chlorophyllMgM3: reading.chlorophyllMgM3,
      chlorophyllAt: reading.chlorophyllAt,
      sstC: reading.sstC,
      sstAt: reading.sstAt,
      chlorophyllSource: "NOAA CoastWatch ERDDAP, VIIRS chlorophyll-a",
      sstSource: reading.sstSource,
    },
    note: [...new Set(reading.notes)].join(" "),
  };
}

function notWaterGroup(title: string, reason: string): LiveGroup {
  if (title === "Bloom") {
    return { title: "Bloom", values: { ndci: null, sceneDate: null, status: "not-water" }, note: reason };
  }
  return {
    title: "Water",
    values: { chlorophyllMgM3: null, chlorophyllAt: null, sstC: null, sstAt: null },
    note: reason,
  };
}

function numberValue(values: Record<string, number | string | null>, key: string): number | null {
  const value = values[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringValue(values: Record<string, number | string | null>, key: string): string | null {
  const value = values[key];
  return typeof value === "string" && value.trim() !== "" && value !== "null" ? value.trim() : null;
}

/**
 * Add the probability, confidence, severity and reason to the Bloom group. The
 * estimate is computed here, after Weather and Water are known, so it can use
 * the temperature and the chlorophyll that this click actually read.
 */
function withBloomEstimate(bloom: LiveGroup, water: LiveGroup, weather: LiveGroup, lat: number): LiveGroup {
  const ndci = numberValue(bloom.values, "ndci");
  const sceneDate = stringValue(bloom.values, "sceneDate");
  const status = stringValue(bloom.values, "status") ?? "incomplete";
  const cloudPct = numberValue(bloom.values, "cloudPct");
  const sstC = numberValue(water.values, "sstC");
  const airTempC = numberValue(weather.values, "airTempC") ?? numberValue(weather.values, "tempC");
  const temperatureC = sstC ?? airTempC;
  const chlorophyll = numberValue(water.values, "chlorophyllMgM3");
  const chlorophyllDate = stringValue(water.values, "chlorophyllAt");
  const ageDays =
    sceneDate != null && /^\d{4}-\d{2}-\d{2}/.test(sceneDate)
      ? Math.max(0, Math.floor((Date.now() - Date.parse(`${sceneDate.slice(0, 10)}T00:00:00Z`)) / 86_400_000))
      : null;
  const estimate = estimateBloom({
    ndci,
    sceneDate,
    sceneAgeDays: ageDays,
    cloudPct,
    status,
    chlorophyll,
    chlorophyllDate,
    temperatureC,
    temperatureIsProxy: sstC == null && airTempC != null,
    month: new Date().getUTCMonth() + 1,
    iceLikely: temperatureC != null && temperatureC <= -2 && lat > 45,
  });

  return {
    ...bloom,
    values: {
      ...bloom.values,
      probabilityPct: estimate.probabilityPct,
      severity: estimate.severity,
      confidence: estimate.confidence,
      basis: estimate.basis,
      estimate: "yes",
      estimateReason: estimate.reason,
      evidenceNdci: estimate.evidence.ndci,
      evidenceDate: estimate.evidence.sceneDate,
      chlorophyllMgM3: estimate.evidence.chlorophyllMgM3,
      chlorophyllDate: estimate.evidence.chlorophyllDate,
      temperatureC: estimate.evidence.temperatureC,
      temperatureProxy: estimate.evidence.temperatureIsProxy ? "air proxy" : "water grid",
    },
  };
}

async function landFor(
  lat: number,
  lon: number,
  deps: { fetchImpl: typeof fetch; timeoutMs: number },
  pointKey: string,
  landCheck?: (lat: number, lon: number) => Promise<LandReading>,
): Promise<LandReading> {
  const hit = landCache.get(pointKey);
  if (hit && Date.now() - hit.at < LIVE_GROUP_CACHE_MS) {
    const age = Math.max(1, Math.round((Date.now() - hit.at) / 1000));
    return { ...hit.land, note: withCacheAge(hit.land.note, age) };
  }
  const land = landCheck ? await landCheck(lat, lon) : await readLand(lat, lon, deps);
  landCache.set(pointKey, { at: Date.now(), land });
  return land;
}

/**
 * Read one point. Never rejects: a source that fails is a null value with a
 * note, and a point that is not water still answers Weather and Species.
 */
export async function readLive(
  lat: number,
  lon: number,
  mode: LiveMode,
  date: string | null,
  options: LiveOptions = {},
): Promise<LiveAnswer> {
  const timeoutMs = options.timeoutMs ?? LIVE_GROUP_TIMEOUT_MS;
  // Predict installs its own counted fetch on globalThis for the length of a
  // prediction. Live weather must not be charged to that budget, so unwrap it.
  let baseFetch = options.fetchImpl ?? globalThis.fetch;
  while ((baseFetch as unknown as { __phycoBaseFetch?: typeof fetch }).__phycoBaseFetch) {
    baseFetch = (baseFetch as unknown as { __phycoBaseFetch: typeof fetch }).__phycoBaseFetch;
  }
  const budget: Budget = { used: 0, limit: MAX_SUBREQUESTS, refused: false };
  // Our own readers count against the same budget, without the global wrapper.
  const deps = { fetchImpl: countedFetch(baseFetch, budget), timeoutMs };
  const stamp = mode === "legacy" ? (date ?? "no-date") : "now";
  const pointKey = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const key = (name: string) => `${name}:${mode}:${stamp}:${pointKey}`;

  // Wave one: land, weather and species have nothing in common and run at once.
  const [land, weather, species] = await Promise.all([
    landFor(lat, lon, deps, pointKey, options.landCheck),
    cachedGroup(key("weather"), async () => weatherGroup(await readWeather(lat, lon, mode, date, deps))),
    cachedGroup(key("species"), async () => speciesGroup(await readSpecies(lat, lon, mode, date, deps))),
  ]);

  let wet = land.onWater !== false;
  // A dry point costs no bloom or water request, and its note says why.
  const dryNote = land.note || "not water";

  // A point just off the water still gets the nearest-water read, labelled with
  // its distance. This is the same 10 km JRC scan the habitat engine uses, and
  // it is why a city park or a frozen river bank is not a dead end. The test
  // seam skips it so the land case stays deterministic and cheap.
  let waterPoint = { lat, lon };
  let nearNote = "";
  if (land.onWater === false && !options.landCheck) {
    const near = await findNearestWater(lat, lon, 10, { maxTileRequests: 4 }).catch(() => null);
    if (near?.ok && near.nearest) {
      wet = true;
      waterPoint = { lat: near.nearest.lat, lon: near.nearest.lon };
      nearNote = `No water at the exact point; reading the nearest water ${near.nearest.distanceKm < 1 ? `${Math.round(near.nearest.distanceKm * 1000)} m` : `${near.nearest.distanceKm.toFixed(1)} km`} away.`;
    }
  }

  // Wave two: bloom and water both need the point to be water.
  const [bloomRaw, waterRaw] = await Promise.all([
    wet
      ? cachedGroup(key("bloom"), () =>
          readBloomGroup(waterPoint.lat, waterPoint.lon, mode, date, timeoutMs, budget, baseFetch),
        )
      : Promise.resolve(notWaterGroup("Bloom", dryNote)),
    wet
      ? cachedGroup(key("water"), async () => waterGroup(await readWater(waterPoint.lat, waterPoint.lon, mode, date, deps)))
      : Promise.resolve(notWaterGroup("Water", dryNote)),
  ]);

  if (!wet) return { ok: true, mode, lat, lon, groups: [bloomRaw, weather, species, waterRaw] };
  if (nearNote) {
    bloomRaw.note = `${nearNote} ${bloomRaw.note}`.trim();
    waterRaw.note = `${nearNote} ${waterRaw.note}`.trim();
  }

  // A last good value per coordinate: a timeout is never a hole in the panel.
  const goodKey = `${mode}:${pointKey}`;
  let water = waterRaw;
  const waterHasValue =
    numberValue(waterRaw.values, "chlorophyllMgM3") != null || numberValue(waterRaw.values, "sstC") != null;
  if (waterHasValue) {
    lastWater.set(goodKey, { at: Date.now(), values: waterRaw.values, note: waterRaw.note });
  } else {
    const cached = lastWater.get(goodKey);
    if (cached && Date.now() - cached.at < LAST_GOOD_MS) {
      const when = new Date(cached.at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
      water = {
        ...waterRaw,
        values: { ...cached.values, fallback: `last good value from ${when}` },
        note: `${waterRaw.note} The live water read failed, so this is the last good value for this coordinate, from ${when}.`.trim(),
      };
    }
  }

  let bloom = bloomRaw;
  const bloomHasScene = numberValue(bloomRaw.values, "ndci") != null;
  if (bloomHasScene) {
    lastBloom.set(goodKey, { at: Date.now(), values: bloomRaw.values, note: bloomRaw.note });
  } else {
    const cached = lastBloom.get(goodKey);
    if (cached && Date.now() - cached.at < LAST_GOOD_MS) {
      const when = new Date(cached.at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
      bloom = {
        ...bloomRaw,
        values: {
          ...bloomRaw.values,
          ndci: cached.values.ndci ?? null,
          sceneDate: cached.values.sceneDate ?? null,
          cloudPct: cached.values.cloudPct ?? null,
          fallback: `last clear scene for this point, read ${when}`,
        },
        note: `${bloomRaw.note} The newest scene did not answer, so this uses the last clear scene for this point, read ${when}.`.trim(),
      };
    }
  }

  bloom = withBloomEstimate(bloom, water, weather, lat);

  return { ok: true, mode, lat, lon, groups: [bloom, weather, species, water] };
}
