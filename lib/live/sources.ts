/**
 * The keyless sources behind GET /api/live, one reader each.
 *
 *   Weather — Open-Meteo forecast (live) or archive (legacy), no key.
 *   Species — iNaturalist observations within 10 km, no key.
 *   Water   — NOAA CoastWatch ERDDAP: VIIRS chlorophyll-a (NRT, 4 km) and
 *             MUR sea-surface temperature (1 km). No key.
 *   Land    — JRC Global Surface Water at the point, through the same cached
 *             tile reader the click's water check uses. No key.
 *
 * Every reader has its own timeout and returns a value or null with the reason.
 * A timeout is reported as "did not answer in time" and is never turned into a
 * number. Each value carries the date it stands for, not the request time.
 *
 * Chlorophyll is a proxy for algal biomass, not a nutrient measurement, and the
 * ERDDAP ocean grids cover the sea, not lakes. The Water group omits a value it
 * cannot read; it never borrows one from the nearest coast.
 */
import { readJrcOccurrenceMask } from "@/lib/predict/jrc";
import { JRC_WATER_PCT } from "@/lib/predict/bloom-view";

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const ARCHIVE = "https://archive-api.open-meteo.com/v1/archive";
const INAT = "https://api.inaturalist.org/v1/observations";
const ERDDAP = "https://coastwatch.pfeg.noaa.gov/erddap/griddap";
/** VIIRS daily near-real-time chlorophyll, global, 0–360 longitude, ~4 km. */
const CHLA_DATASET = "nesdisVHNchlaDaily_Lon0360";
/** MUR sea-surface temperature, 1 km, global ocean (no lakes). */
const SST_DATASET = "jplMURSST41";
const USER_AGENT = "PhycoLens/0.1 (+https://phycolens-oqzu1s.freebuff.site)";

export interface SourceDeps {
  fetchImpl: typeof fetch;
  /** About four seconds per source, as the panel promises. */
  timeoutMs: number;
}

export class SourceTimeout extends Error {
  constructor(label: string) {
    super(`${label} did not answer in time`);
    this.name = "SourceTimeout";
  }
}

function isTimeout(error: unknown): boolean {
  const name = (error as Error)?.name;
  return name === "SourceTimeout" || name === "TimeoutError" || name === "AbortError";
}

async function request(
  label: string,
  url: string,
  deps: SourceDeps,
  headers: Record<string, string> = {},
): Promise<{ ok: boolean; status: number; text: string }> {
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), deps.timeoutMs + 50);
  let raceTimer: ReturnType<typeof setTimeout> | undefined;
  const race = new Promise<never>((_, reject) => {
    raceTimer = setTimeout(() => reject(new SourceTimeout(label)), deps.timeoutMs);
  });
  try {
    const response = await Promise.race([
      deps.fetchImpl(url, { signal: controller.signal, headers: { accept: "application/json", ...headers } }),
      race,
    ]);
    const text = await Promise.race([response.text(), race]);
    return { ok: response.ok, status: response.status, text };
  } finally {
    clearTimeout(abortTimer);
    if (raceTimer) clearTimeout(raceTimer);
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Open-Meteo gives a local-naive ISO hour; the request asks for UTC. */
function isoUtc(time: unknown): string | null {
  if (typeof time !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:?\d{2})$/.test(time)) return time;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(time)) return `${time}Z`;
  return null;
}

// ---------------------------------------------------------------------------
// Weather
// ---------------------------------------------------------------------------

export interface WeatherReading {
  airTempC: number | null;
  windKph: number | null;
  /** Rain now, in mm for the current hour. Always read for this exact point. */
  precipMm: number | null;
  observedAt: string | null;
  note: string;
}

/**
 * One request. Live asks for current conditions; legacy asks the archive for
 * the requested date and takes its 12:00 UTC hour, so the timestamp is real.
 */
export async function readWeather(
  lat: number,
  lon: number,
  mode: "live" | "legacy",
  date: string | null,
  deps: SourceDeps,
): Promise<WeatherReading> {
  const legacy = mode === "legacy" && date != null;
  const url = legacy
    ? `${ARCHIVE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&start_date=${date}&end_date=${date}` +
      "&hourly=temperature_2m,wind_speed_10m,precipitation&timezone=UTC"
    : `${FORECAST}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      "&current=temperature_2m,wind_speed_10m,precipitation&timezone=UTC";

  try {
    const got = await request("Weather", url, deps);
    if (!got.ok) {
      return { airTempC: null, windKph: null, precipMm: null, observedAt: null, note: `Weather did not answer (HTTP ${got.status}).` };
    }
    const body = JSON.parse(got.text) as any;

    if (legacy) {
      const times: unknown[] = Array.isArray(body?.hourly?.time) ? body.hourly.time : [];
      const temps: unknown[] = Array.isArray(body?.hourly?.temperature_2m) ? body.hourly.temperature_2m : [];
      const winds: unknown[] = Array.isArray(body?.hourly?.wind_speed_10m) ? body.hourly.wind_speed_10m : [];
      const rain: unknown[] = Array.isArray(body?.hourly?.precipitation) ? body.hourly.precipitation : [];
      let index = times.findIndex((time) => typeof time === "string" && time.slice(11, 13) === "12");
      if (index < 0 && times.length) index = times.length - 1;
      const time = index >= 0 ? isoUtc(times[index]) : null;
      const airTempC = index >= 0 ? numberOrNull(temps[index]) : null;
      const windKph = index >= 0 ? numberOrNull(winds[index]) : null;
      const precip = index >= 0 ? numberOrNull(rain[index]) : null;
      if (!time) {
        return { airTempC: null, windKph: null, precipMm: null, observedAt: null, note: "The archive answer had no readable hour." };
      }
      const values = {
        airTempC: airTempC == null ? null : round(airTempC, 1),
        windKph: windKph == null ? null : Math.round(windKph),
        precipMm: precip == null ? null : round(precip, 1),
      };
      return {
        ...values,
        observedAt: time,
        note:
          values.airTempC == null
            ? "The archive has no air temperature for that hour."
            : `${legacy ? "Archive" : "Model"} value at that hour, not a station measurement.`,
      };
    }

    const time = isoUtc(body?.current?.time);
    const airTempC = numberOrNull(body?.current?.temperature_2m);
    const windKph = numberOrNull(body?.current?.wind_speed_10m);
    if (!time) {
      return { airTempC: null, windKph: null, precipMm: null, observedAt: null, note: "The forecast answer had no time, so no value is dated." };
    }
    const precip = numberOrNull(body?.current?.precipitation);
    return {
      airTempC: airTempC == null ? null : round(airTempC, 1),
      windKph: windKph == null ? null : Math.round(windKph),
      precipMm: precip == null ? null : round(precip, 1),
      observedAt: time,
      note: "Modelled value at that hour, not a station measurement.",
    };
  } catch (error) {
    if (isTimeout(error)) return { airTempC: null, windKph: null, precipMm: null, observedAt: null, note: "Weather did not answer in time." };
    return { airTempC: null, windKph: null, precipMm: null, observedAt: null, note: `Weather failed: ${(error as Error).message}.` };
  }
}

// ---------------------------------------------------------------------------
// Species
// ---------------------------------------------------------------------------

export interface SpeciesReading {
  records: number | null;
  newest: string | null;
  note: string;
}

/** Algae words, so a note can name a taxon that is algae rather than guess. */
const ALGAE = /algae|algal|cyanobact|diatom|dinoflagellat|chlorophyt|euglen|spirulina|arthrospira|chlorella|nannochlor|dunaliella|haematococcus|porphyridium|tetraselmis|isochrysis|botryococcus|scenedesmus|microcystis|anabaena|nostoc|oscillatoria|ulva|sargassum|kelp|seaweed|phytoplankton/i;

function taxonName(entry: any): string | null {
  const names = [entry?.taxon?.name, entry?.taxon?.preferred_common_name, entry?.species_guess];
  for (const name of names) if (typeof name === "string" && name.trim()) return name.trim();
  return null;
}

/**
 * Observations within 10 km, newest first. Legacy asks for records observed on
 * or before the date (`d2`), so a past answer cannot include later records.
 */
export async function readSpecies(
  lat: number,
  lon: number,
  mode: "live" | "legacy",
  date: string | null,
  deps: SourceDeps,
): Promise<SpeciesReading> {
  const cutoff = mode === "legacy" && date ? `&d2=${date}` : "";
  const url =
    `${INAT}?lat=${lat.toFixed(4)}&lng=${lon.toFixed(4)}&radius=10&order_by=observed_on&per_page=5` + cutoff;

  try {
    const got = await request("Species", url, deps, { "user-agent": USER_AGENT });
    if (!got.ok) {
      return { records: null, newest: null, note: `Species did not answer (HTTP ${got.status}).` };
    }
    const body = JSON.parse(got.text) as any;
    const results: any[] = Array.isArray(body?.results) ? body.results : [];
    const total = Number(body?.total_results);
    if (!Number.isFinite(total)) {
      return { records: null, newest: null, note: "The iNaturalist answer had no total, so no count is shown." };
    }

    const dates = results
      .map((entry) => entry?.observed_on ?? entry?.created_at?.slice?.(0, 10) ?? null)
      .filter((value): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value))
      .map((value) => value.slice(0, 10))
      .sort();
    const newest = dates.length ? dates[dates.length - 1] : null;

    const seen = new Set<string>();
    const algae: string[] = [];
    for (const entry of results) {
      const name = taxonName(entry);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      if (ALGAE.test(name)) algae.push(name);
    }

    const when = cutoff ? ` observed on or before ${date}` : "";
    const note =
      total === 0
        ? `No iNaturalist observations within 10 km${when}. That is observer coverage, not proof nothing lives here.`
        : `${total} observation${total === 1 ? "" : "s"} within 10 km${when}.` +
          (newest ? ` Newest of the five returned: ${newest}.` : "") +
          (algae.length ? ` Algae taxa seen: ${algae.join(", ")}.` : " No algae taxon in the five returned.");

    return { records: total, newest, note };
  } catch (error) {
    if (isTimeout(error)) return { records: null, newest: null, note: "Species did not answer in time." };
    return { records: null, newest: null, note: `Species failed: ${(error as Error).message}.` };
  }
}

// ---------------------------------------------------------------------------
// Water: chlorophyll-a and sea-surface temperature
// ---------------------------------------------------------------------------

export interface WaterReading {
  chlorophyllMgM3: number | null;
  chlorophyllAt: string | null;
  sstC: number | null;
  sstAt: string | null;
  notes: string[];
}

interface Csv {
  header: string[];
  rows: string[][];
}

/** ERDDAP CSV: a header, a units row, then data. Numeric cells never contain commas. */
function csv(text: string): Csv | null {
  const lines = text.trim().split(/\r?\n/).filter((line) => line.trim() !== "" && line !== "#" && !line.startsWith("# "));
  if (lines.length < 2) return null;
  const header = lines[0].split(",");
  const rows = lines
    .slice(1)
    .map((line) => line.split(","))
    .filter((cells) => /^\d{4}-\d{2}-\d{2}/.test(cells[0]?.trim() ?? "") || Number.isFinite(Number(cells[0])));
  return { header, rows };
}

function lon0360(lon: number): number {
  return ((lon % 360) + 360) % 360;
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

function chlaUrl(lat: number, lon: number, range: { start: string; end: string } | null): string {
  const latMin = clamp(lat - 0.1, -89.9, 89.9).toFixed(2);
  const latMax = clamp(lat + 0.1, -89.9, 89.9).toFixed(2);
  const centre = lon0360(lon);
  const lonMin = clamp(centre - 0.1, 0, 359.9).toFixed(2);
  const lonMax = clamp(centre + 0.1, 0.1, 359.98).toFixed(2);
  const time = range ? `%5B(${range.start}):1:(${range.end})%5D` : "%5B(last)%5D";
  return `${ERDDAP}/${CHLA_DATASET}.csv?chlor_a${time}%5B(0.0):1:(0.0)%5D%5B(${latMin}):1:(${latMax})%5D%5B(${lonMin}):1:(${lonMax})%5D`;
}

interface Hit {
  value: number;
  time: string;
}

/** The newest time that carries a finite cell inside the box. */
function pick(text: string, column: string): Hit | null {
  const parsed = csv(text);
  if (!parsed) return null;
  const iTime = parsed.header.indexOf("time");
  const iValue = parsed.header.indexOf(column);
  if (iTime < 0 || iValue < 0) return null;
  let best: Hit | null = null;
  for (const cells of parsed.rows) {
    const time = (cells[iTime] ?? "").trim();
    const raw = (cells[iValue] ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}/.test(time) || raw === "") continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    if (!best || time > best.time) best = { value, time };
  }
  return best;
}

function isNoMatch(got: { status: number; text: string }): boolean {
  return got.status === 404 && /no matching results/i.test(got.text);
}

function shiftDays(date: Date, days: number): string {
  const copy = new Date(date.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy.toISOString().slice(0, 10);
}

/** The newest time in the answer, even when every cell on it is NaN. */
function latestTime(text: string): string | null {
  const parsed = csv(text);
  if (!parsed) return null;
  const iTime = parsed.header.indexOf("time");
  if (iTime < 0) return null;
  let latest: string | null = null;
  for (const cells of parsed.rows) {
    const time = (cells[iTime] ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}/.test(time)) continue;
    if (!latest || time > latest) latest = time;
  }
  return latest;
}

async function readChlorophyll(lat: number, lon: number, deps: SourceDeps, notes: string[]): Promise<Hit | null> {
  const firstUrl = chlaUrl(lat, lon, null);
  try {
    const first = await request("Water", firstUrl, deps, { accept: "text/csv" });
    if (!first.ok) {
      notes.push(
        isNoMatch(first)
          ? "Chlorophyll has no cell in the 0.2° box at this point."
          : `Chlorophyll did not answer (HTTP ${first.status}).`,
      );
      return null;
    }

    const newest = pick(first.text, "chlor_a");
    if (newest) return newest;

    // The newest pass is often a partly processed day of NaN: look back eight
    // days from that pass in one request instead of inventing a value.
    const latest = latestTime(first.text);
    if (!latest) {
      notes.push("The chlorophyll answer had no time column, so no value is dated.");
      return null;
    }
    const range = { start: shiftDays(new Date(latest), -8), end: latest.slice(0, 10) };
    const second = await request("Water", chlaUrl(lat, lon, range), deps, { accept: "text/csv" });
    if (!second.ok) {
      notes.push(
        isNoMatch(second)
          ? `Chlorophyll has no valid cell in the 0.2° box in the 8 days to ${range.end}.`
          : `Chlorophyll did not answer (HTTP ${second.status}).`,
      );
      return null;
    }
    const older = pick(second.text, "chlor_a");
    if (!older) {
      notes.push(`Chlorophyll has no valid cell in the 0.2° box in the 8 days to ${range.end} (cloud or no retrieval).`);
      return null;
    }
    return older;
  } catch (error) {
    notes.push(isTimeout(error) ? "Water did not answer in time." : `Chlorophyll failed: ${(error as Error).message}.`);
    return null;
  }
}

function sstUrl(lat: number, lon: number, date: string | null): string {
  // MUR runs on a -180..180 longitude axis, unlike the VIIRS chlorophyll grid.
  const latMin = clamp(lat - 0.05, -89.9, 89.9).toFixed(3);
  const latMax = clamp(lat + 0.05, -89.9, 89.9).toFixed(3);
  const lonMin = clamp(lon - 0.05, -179.99, 179.99).toFixed(3);
  const lonMax = clamp(lon + 0.05, -179.99, 179.99).toFixed(3);
  // MUR is a daily 09:00 UTC analysis, so a legacy date names its exact slice.
  const time = date ? `%5B(${date}T09:00:00Z):1:(${date}T09:00:00Z)%5D` : "%5B(last)%5D";
  return `${ERDDAP}/${SST_DATASET}.csv?analysed_sst${time}%5B(${latMin}):1:(${latMax})%5D%5B(${lonMin}):1:(${lonMax})%5D`;
}

async function readSst(lat: number, lon: number, date: string | null, deps: SourceDeps, notes: string[]): Promise<Hit | null> {
  const url = sstUrl(lat, lon, date);
  try {
    const got = await request("Water", url, deps, { accept: "text/csv" });
    if (!got.ok) {
      notes.push(
        isNoMatch(got)
          ? date
            ? `Sea-surface temperature has no MUR cell here on ${date}.`
            : "Sea-surface temperature has no MUR cell at this point."
          : `Sea-surface temperature did not answer (HTTP ${got.status}).`,
      );
      return null;
    }
    const hit = pick(got.text, "analysed_sst");
    if (!hit) {
      notes.push("Sea-surface temperature has no readable cell here.");
      return null;
    }
    // MUR's analysed_sst is already in degrees Celsius.
    return { value: round(hit.value, 1), time: hit.time };
  } catch (error) {
    notes.push(isTimeout(error) ? "Water did not answer in time." : `Sea-surface temperature failed: ${(error as Error).message}.`);
    return null;
  }
}

/**
 * Chlorophyll and sea-surface temperature. A legacy date can have sea-surface
 * temperature (MUR keeps an archive) but not chlorophyll: the VIIRS NRT product
 * is a rolling near-real-time grid with no keyless history, and that is said.
 */
export async function readWater(
  lat: number,
  lon: number,
  mode: "live" | "legacy",
  date: string | null,
  deps: SourceDeps,
): Promise<WaterReading> {
  const notes: string[] = [];
  const legacy = mode === "legacy" && date != null;

  const [chl, sst] = await Promise.all([
    legacy ? Promise.resolve(null) : readChlorophyll(lat, lon, deps, notes),
    readSst(lat, lon, legacy ? date : null, deps, notes),
  ]);

  if (legacy) notes.unshift("Chlorophyll is a near-real-time product with no keyless archive, so it is not shown for a past date.");

  return {
    chlorophyllMgM3: chl ? round(chl.value, 2) : null,
    chlorophyllAt: chl ? chl.time.slice(0, 10) : null,
    sstC: sst ? round(sst.value, 1) : null,
    sstAt: sst ? sst.time.slice(0, 10) : null,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Land
// ---------------------------------------------------------------------------

export interface LandReading {
  /** true on water, false on dry land, null when the water check failed. */
  onWater: boolean | null;
  note: string;
}

/**
 * One JRC occurrence tile at the exact point. Occurrence at or above the draft
 * 50% cut counts as water, the same cut the bloom reader uses.
 */
export async function readLand(lat: number, lon: number, deps: SourceDeps): Promise<LandReading> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const mask = await Promise.race([
      readJrcOccurrenceMask(lat, lon, 0),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SourceTimeout("Water")), deps.timeoutMs);
      }),
    ]);
    if (!mask.ok) return { onWater: null, note: `The water check failed: ${mask.reason}.` };
    const occurrence = mask.mask.at(lat, lon);
    if (occurrence == null) return { onWater: null, note: "The water check could not read this pixel, so no land claim is made." };
    if (occurrence < JRC_WATER_PCT) {
      return { onWater: false, note: `not water (JRC surface water ${occurrence}% of the record at this point)` };
    }
    return { onWater: true, note: "" };
  } catch (error) {
    return {
      onWater: null,
      note: isTimeout(error) ? "Water did not answer in time." : `The water check failed: ${(error as Error).message}.`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
