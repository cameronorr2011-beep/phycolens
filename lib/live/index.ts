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

export const LIVE_GROUP_TIMEOUT_MS = 4000;
export const LIVE_GROUP_CACHE_MS = 5 * 60 * 1000;
/**
 * Hard ceiling for outbound requests in one click. The platform cap is about 18
 * per invocation; this route stops at 14 so one click can never come close. The
 * test counts a cold live click and fails above 14.
 */
export const MAX_SUBREQUESTS = 14;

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

type CacheEntry = { at: number; group: LiveGroup };
type LandEntry = { at: number; land: LandReading };

const store = globalThis as unknown as {
  __phycoLiveGroups?: Map<string, CacheEntry>;
  __phycoLiveLand?: Map<string, LandEntry>;
};
const groups = store.__phycoLiveGroups ?? new Map<string, CacheEntry>();
const landCache = store.__phycoLiveLand ?? new Map<string, LandEntry>();
store.__phycoLiveGroups = groups;
store.__phycoLiveLand = landCache;

/** Test-only: forget every cached group. */
export function clearLiveCache(): void {
  groups.clear();
  landCache.clear();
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
  if (hit && Date.now() - hit.at < LIVE_GROUP_CACHE_MS) {
    const age = Math.max(1, Math.round((Date.now() - hit.at) / 1000));
    return { ...hit.group, note: withCacheAge(hit.group.note, age) };
  }
  const group = await build();
  groups.set(key, { at: Date.now(), group });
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
      },
      note: section.scene.cloudPct == null ? "newest clear scene" : `newest clear scene, ${section.scene.cloudPct}% cloud`,
    };
  }
  return {
    title: "Bloom",
    values: { ndci: null, sceneDate: null, status: section.status },
    note: section.summary,
  };
}

function bloomGroupFromMonth(read: Awaited<ReturnType<typeof readHistoryMonth>>, date: string): LiveGroup {
  if (read.status === "measured" && read.ndci != null && read.date != null) {
    return {
      title: "Bloom",
      values: { ndci: round(read.ndci, 3), sceneDate: read.date, status: bandForNdci(read.ndci) },
      note: `newest clear scene on or before ${date}`,
    };
  }
  return {
    title: "Bloom",
    values: { ndci: null, sceneDate: null, status: read.status },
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
    },
    note: reading.note,
  };
}

function speciesGroup(reading: Awaited<ReturnType<typeof readSpecies>>): LiveGroup {
  return {
    title: "Species",
    values: { records: reading.records, newest: reading.newest },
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
    },
    note: reading.notes.join(" "),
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

  const wet = land.onWater !== false;
  // A dry point costs no bloom or water request, and its note says why.
  const dryNote = land.note || "not water";

  // Wave two: bloom and water both need the point to be water.
  const [bloom, water] = await Promise.all([
    wet
      ? cachedGroup(key("bloom"), () => readBloomGroup(lat, lon, mode, date, timeoutMs, budget, baseFetch))
      : Promise.resolve(notWaterGroup("Bloom", dryNote)),
    wet
      ? cachedGroup(key("water"), async () => waterGroup(await readWater(lat, lon, mode, date, deps)))
      : Promise.resolve(notWaterGroup("Water", dryNote)),
  ]);

  return { ok: true, mode, lat, lon, groups: [bloom, weather, species, water] };
}
