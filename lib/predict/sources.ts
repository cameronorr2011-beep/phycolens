/**
 * Three keyless science sources for one click: chlorophyll-a, depth and what
 * has been observed nearby.
 *
 * Every source runs with its own timeout and a settled promise, so a slow or
 * dead source cannot break the click. A timeout is "not-read", an empty answer
 * is "no-value", and neither is turned into a number. Each check carries the
 * exact request URL, so the panel can show where the fact came from.
 *
 * NOAA CoastWatch ERDDAP and iNaturalist need no key, token or account. The
 * sources that were tested and dropped are listed in docs/prediction.md.
 *
 * Chlorophyll is a proxy for algal biomass, not a nutrient measurement. GEBCO
 * gives the seabed, not the water column. iNaturalist counts observations, not
 * abundance. Every one of those limits is printed with the value.
 */
import { haversineKm } from "@/lib/geo";
import type { SourceCheck, SourceSection, SourceStatus } from "./types";

const ERDDAP = "https://coastwatch.pfeg.noaa.gov/erddap/griddap";
/** VIIRS daily near-real-time chlorophyll, global, 0–360 longitude, ~4 km. */
const CHLA_DATASET = "nesdisVHNchlaDaily_Lon0360";
/** GEBCO 2020 bathymetry, 15 arc-second grid, public on the same ERDDAP. */
const GEBCO_DATASET = "GEBCO_2020";
const INAT = "https://api.inaturalist.org/v1/observations/species_counts";
const INAT_USER_AGENT = "PhycoLens/0.1 (+https://phycolens-oqzu1s.freebuff.site)";

/** A few seconds per source, as the panel promises. */
const TIMEOUT_MS = 4500;
/** The whole chlorophyll read (latest pass plus the look-back) stays under this. */
const CHLA_TOTAL_MS = 5500;
/** Chlorophyll changes slowly, so a repeat click on one point is cheap. */
const CACHE_TTL_MS = 10 * 60 * 1000;

const SOURCE_CHLA = "NOAA CoastWatch ERDDAP, VIIRS daily chlorophyll-a (NRT, 4 km)";
const SOURCE_GEBCO = "GEBCO 2020 bathymetry (15 arc-second), via NOAA ERDDAP";
const SOURCE_INAT = "iNaturalist research-grade observations";

const LABEL_CHLA = "Chlorophyll-a, productivity proxy";
const LABEL_GEBCO = "Water depth (GEBCO)";
const LABEL_INAT = "What has been observed nearby";

type CacheEntry = { expires: number; value: SourceSection };
const store = globalThis as unknown as { __phycoSourcesCache?: Map<string, CacheEntry> };
const cache = store.__phycoSourcesCache ?? new Map<string, CacheEntry>();
store.__phycoSourcesCache = cache;

interface FetchedText {
  ok: boolean;
  status: number | null;
  text: string | null;
  error: string | null;
  elapsedMs: number;
}

async function fetchText(url: string, headers: Record<string, string> = {}, timeoutMs = TIMEOUT_MS): Promise<FetchedText> {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "text/csv, application/json", ...headers },
    });
    const text = await response.text();
    return { ok: response.ok, status: response.status, text, error: null, elapsedMs: Date.now() - started };
  } catch (error) {
    const name = (error as Error).name;
    return {
      ok: false,
      status: null,
      text: null,
      error: name === "TimeoutError" ? `no answer within ${(timeoutMs / 1000).toFixed(1)} s` : (error as Error).message,
      elapsedMs: Date.now() - started,
    };
  }
}

/** The body ERDDAP sends when a grid has no cell inside the constraint. */
function isErddapNoMatch(got: FetchedText): boolean {
  return got.status === 404 && /no matching results/i.test(got.text ?? "");
}

function reasonOf(got: FetchedText): string {
  if (isErddapNoMatch(got)) return "no matching grid cell";
  if (got.error) return got.error;
  return got.status ? `HTTP ${got.status}` : "no answer";
}

/** A timeout means the source was not heard; it is not a failed request. */
function timedOut(got: FetchedText): boolean {
  return got.status === null && got.error != null && /^no answer within/.test(got.error);
}

interface Csv {
  header: string[];
  rows: string[][];
}

/** ERDDAP CSV: a header, a units row, then data. Numeric cells never contain commas. */
function csvRows(text: string): Csv | null {
  const lines = text.trim().split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length < 2) return null;
  const header = lines[0].split(",");
  const rows = lines
    .slice(1)
    .filter((line) => line !== "#" && !line.startsWith("# "))
    .map((line) => line.split(","))
    .filter((cells) => cells.some((cell) => cell.trim() !== ""));
  // The second row is units: no ISO time and no numeric coordinate.
  const body = rows.filter((cells) => {
    if (!cells.length) return false;
    const first = cells[0]?.trim() ?? "";
    return /^\d{4}-\d{2}-\d{2}/.test(first) || Number.isFinite(Number(first)) && first !== "";
  });
  return { header, rows: body };
}

function cellNumber(cells: string[], index: number): number | null {
  if (index < 0) return null;
  const raw = cells[index];
  if (raw == null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function lon0360(lon: number): number {
  return ((lon % 360) + 360) % 360;
}

function lon180(lon: number): number {
  return lon > 180 ? lon - 360 : lon;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function chlaUrl(lat: number, lon: number, range: { start: string; end: string } | null): string {
  const latMin = clamp(lat - 0.1, -85, 85).toFixed(2);
  const latMax = clamp(lat + 0.1, -85, 85).toFixed(2);
  const centre = lon0360(lon);
  const lonMin = clamp(centre - 0.1, 0, 359.9).toFixed(2);
  const lonMax = clamp(centre + 0.1, 0.1, 359.97).toFixed(2);
  const time = range ? `%5B(${range.start}):1:(${range.end})%5D` : "%5B(last)%5D";
  return `${ERDDAP}/${CHLA_DATASET}.csv?chlor_a${time}%5B(0.0):1:(0.0)%5D%5B(${latMin}):1:(${latMax})%5D%5B(${lonMin}):1:(${lonMax})%5D`;
}

function gebcoUrl(lat: number, lon: number): string {
  return `${ERDDAP}/${GEBCO_DATASET}.csv?elevation%5B(${lat.toFixed(4)}):1:(${lat.toFixed(4)})%5D%5B(${lon.toFixed(4)}):1:(${lon.toFixed(4)})%5D`;
}

function inatUrl(lat: number, lon: number): string {
  return `${INAT}?lat=${lat.toFixed(4)}&lng=${lon.toFixed(4)}&radius=25&quality_grade=research&per_page=5`;
}

interface ChlorophyllHit {
  value: number;
  time: string;
  atLat: number;
  atLon: number;
  distanceKm: number;
}

/** The nearest valid cell inside the 0.2° box, on one pass. */
function pickChlorophyll(text: string, lat: number, lon: number): ChlorophyllHit | null {
  const parsed = csvRows(text);
  if (!parsed) return null;
  const iTime = parsed.header.indexOf("time");
  const iLat = parsed.header.indexOf("latitude");
  const iLon = parsed.header.indexOf("longitude");
  const iValue = parsed.header.indexOf("chlor_a");
  if (iTime < 0 || iLat < 0 || iLon < 0 || iValue < 0) return null;

  let best: ChlorophyllHit | null = null;
  for (const cells of parsed.rows) {
    const value = cellNumber(cells, iValue);
    const rowLat = cellNumber(cells, iLat);
    const rowLon = cellNumber(cells, iLon);
    const time = cells[iTime] ?? "";
    if (value == null || rowLat == null || rowLon == null || !time) continue;
    const pointLon = lon180(rowLon);
    const distanceKm = haversineKm(lat, lon, rowLat, pointLon);
    if (!best || distanceKm < best.distanceKm) best = { value, time, atLat: rowLat, atLon: pointLon, distanceKm };
  }
  return best;
}

function latestTime(text: string): string | null {
  const parsed = csvRows(text);
  if (!parsed) return null;
  const iTime = parsed.header.indexOf("time");
  if (iTime < 0) return null;
  let latest: string | null = null;
  for (const cells of parsed.rows) {
    const time = cells[iTime];
    if (!time) continue;
    if (!latest || time > latest) latest = time;
  }
  return latest;
}

function shiftDays(iso: string, days: number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function chlaCheck(hit: ChlorophyllHit, url: string, elapsedMs: number, ageDays: number | null): SourceCheck {
  const when = hit.time.slice(0, 10);
  const timing =
    ageDays && ageDays > 0
      ? `on ${when}, ${ageDays} day${ageDays === 1 ? "" : "s"} before the latest pass`
      : `on the latest pass, ${when}`;
  return {
    id: "chla",
    label: LABEL_CHLA,
    status: "read",
    detail: `${hit.value.toFixed(2)} mg m⁻³ ${timing}. Nearest valid 4 km cell ${hit.distanceKm.toFixed(1)} km from the sample point. Proxy for algal biomass, not a nutrient measurement.`,
    observedAt: hit.time,
    source: SOURCE_CHLA,
    url,
    elapsedMs,
  };
}

async function readChlorophyll(lat: number, lon: number): Promise<SourceCheck> {
  const firstUrl = chlaUrl(lat, lon, null);
  const first = await fetchText(firstUrl);

  if (!first.ok) {
    return {
      id: "chla",
      label: LABEL_CHLA,
      status: isErddapNoMatch(first) ? "no-value" : timedOut(first) ? "not-read" : "failed",
      detail: isErddapNoMatch(first)
        ? "No chlorophyll cell inside the 0.2° box. The point is probably outside the ocean grid."
        : timedOut(first)
          ? `Not read: the chlorophyll request got ${reasonOf(first)}. No value is invented.`
          : `The chlorophyll request failed: ${reasonOf(first)}.`,
      observedAt: null,
      source: SOURCE_CHLA,
      url: firstUrl,
      elapsedMs: first.elapsedMs,
    };
  }

  const hit = pickChlorophyll(first.text ?? "", lat, lon);
  if (hit) return chlaCheck(hit, firstUrl, first.elapsedMs, null);

  // The newest pass is often a partially processed day of NaN. Look back
  // seven days in one request instead of inventing a value or giving up.
  const latest = latestTime(first.text ?? "");
  if (!latest) {
    return {
      id: "chla",
      label: LABEL_CHLA,
      status: "no-value",
      detail: "The chlorophyll answer had no time column, so no value was read.",
      observedAt: null,
      source: SOURCE_CHLA,
      url: firstUrl,
      elapsedMs: first.elapsedMs,
    };
  }

  const start = shiftDays(latest, -7);
  const secondUrl = chlaUrl(lat, lon, { start, end: latest });
  const second = await fetchText(secondUrl, {}, Math.max(1500, CHLA_TOTAL_MS - first.elapsedMs));
  const elapsedMs = first.elapsedMs + second.elapsedMs;

  if (!second.ok) {
    return {
      id: "chla",
      label: LABEL_CHLA,
      status: isErddapNoMatch(second) ? "no-value" : timedOut(second) ? "not-read" : "failed",
      detail: isErddapNoMatch(second)
        ? `No valid chlorophyll cell in the 0.2° box in the 8 days to ${latest.slice(0, 10)}. No value is invented.`
        : timedOut(second)
          ? `Not read: the look-back request got ${reasonOf(second)}. No value is invented.`
          : `The look-back request failed: ${reasonOf(second)}. No value is invented.`,
      observedAt: null,
      source: SOURCE_CHLA,
      url: secondUrl,
      elapsedMs,
    };
  }

  const older = pickChlorophyll(second.text ?? "", lat, lon);
  if (!older) {
    return {
      id: "chla",
      label: LABEL_CHLA,
      status: "no-value",
      detail: `No valid chlorophyll cell in the 0.2° box in the 8 days to ${latest.slice(0, 10)} (cloud or no retrieval). No value is invented.`,
      observedAt: null,
      source: SOURCE_CHLA,
      url: secondUrl,
      elapsedMs,
    };
  }

  const gap = Math.round((Date.parse(latest) - Date.parse(older.time)) / 86_400_000);
  return chlaCheck(older, secondUrl, elapsedMs, Number.isFinite(gap) ? gap : null);
}

async function readGebco(lat: number, lon: number): Promise<SourceCheck> {
  const url = gebcoUrl(lat, lon);
  const got = await fetchText(url);

  if (!got.ok) {
    return {
      id: "gebco",
      label: LABEL_GEBCO,
      status: isErddapNoMatch(got) ? "no-value" : timedOut(got) ? "not-read" : "failed",
      detail: isErddapNoMatch(got)
        ? "No GEBCO cell at this point."
        : timedOut(got)
          ? `Not read: the depth request got ${reasonOf(got)}. No depth is shown.`
          : `The depth request failed: ${reasonOf(got)}.`,
      observedAt: null,
      source: SOURCE_GEBCO,
      url,
      elapsedMs: got.elapsedMs,
    };
  }

  const parsed = csvRows(got.text ?? "");
  const iValue = parsed ? parsed.header.indexOf("elevation") : -1;
  const elevation = parsed && iValue >= 0 ? cellNumber(parsed.rows[0] ?? [], iValue) : null;

  if (elevation == null) {
    return {
      id: "gebco",
      label: LABEL_GEBCO,
      status: "no-value",
      detail: "The GEBCO answer had no readable elevation value. No depth is shown.",
      observedAt: null,
      source: SOURCE_GEBCO,
      url,
      elapsedMs: got.elapsedMs,
    };
  }

  if (elevation >= 0) {
    return {
      id: "gebco",
      label: LABEL_GEBCO,
      status: "no-value",
      detail: `No water depth here: GEBCO gives ${Math.round(elevation).toLocaleString("en-US")} m above sea level. The grid is 15 arc-seconds, so a shore click can land on a land cell.`,
      observedAt: null,
      source: SOURCE_GEBCO,
      url,
      elapsedMs: got.elapsedMs,
    };
  }

  return {
    id: "gebco",
    label: LABEL_GEBCO,
    status: "read",
    detail: `Water depth ${Math.round(-elevation).toLocaleString("en-US")} m at this point (seabed below sea level). A static 2020 grid; it has no pass time.`,
    observedAt: null,
    source: SOURCE_GEBCO,
    url,
    elapsedMs: got.elapsedMs,
  };
}

interface InatTaxon {
  name: string;
  count: number;
}

async function readInat(lat: number, lon: number): Promise<SourceCheck> {
  const url = inatUrl(lat, lon);
  const got = await fetchText(url, { accept: "application/json", "user-agent": INAT_USER_AGENT });

  if (!got.ok) {
    return {
      id: "inat",
      label: LABEL_INAT,
      status: timedOut(got) ? "not-read" : "failed",
      detail: timedOut(got)
        ? `Not read: the iNaturalist request got ${reasonOf(got)}. No count is shown.`
        : `The iNaturalist request failed: ${reasonOf(got)}.`,
      observedAt: null,
      source: SOURCE_INAT,
      url,
      elapsedMs: got.elapsedMs,
    };
  }

  let body: any;
  try {
    body = JSON.parse(got.text ?? "");
  } catch {
    return {
      id: "inat",
      label: LABEL_INAT,
      status: "failed",
      detail: "The iNaturalist answer was not JSON, so no observation count was read.",
      observedAt: null,
      source: SOURCE_INAT,
      url,
      elapsedMs: got.elapsedMs,
    };
  }

  const total = Number(body?.total_results);
  if (!Number.isFinite(total)) {
    return {
      id: "inat",
      label: LABEL_INAT,
      status: "failed",
      detail: "The iNaturalist answer had no total_results field, so no count was read.",
      observedAt: null,
      source: SOURCE_INAT,
      url,
      elapsedMs: got.elapsedMs,
    };
  }

  if (total === 0) {
    return {
      id: "inat",
      label: LABEL_INAT,
      status: "no-value",
      detail:
        "No research-grade iNaturalist observation within 25 km. That is a gap in observer coverage, not proof that nothing lives here.",
      observedAt: null,
      source: SOURCE_INAT,
      url,
      elapsedMs: got.elapsedMs,
    };
  }

  const top: InatTaxon[] = (Array.isArray(body?.results) ? body.results : [])
    .map((entry: any) => {
      const name = entry?.taxon?.preferred_common_name || entry?.taxon?.name;
      const count = Number(entry?.count);
      return typeof name === "string" && name && Number.isFinite(count) ? { name, count } : null;
    })
    .filter((entry: InatTaxon | null): entry is InatTaxon => entry != null)
    .slice(0, 5);

  const names = top.length
    ? `Most recorded: ${top.map((entry) => `${entry.name} (${entry.count.toLocaleString("en-US")} observations)`).join(", ")}.`
    : "The most-recorded species names were not returned.";

  return {
    id: "inat",
    label: LABEL_INAT,
    status: "read",
    detail: `${total.toLocaleString("en-US")} research-grade species within 25 km, all dates. ${names} Counts are observations, not abundance.`,
    observedAt: null,
    source: SOURCE_INAT,
    url,
    elapsedMs: got.elapsedMs,
  };
}

const ORDER: { id: SourceCheck["id"]; label: string; source: string }[] = [
  { id: "chla", label: LABEL_CHLA, source: SOURCE_CHLA },
  { id: "gebco", label: LABEL_GEBCO, source: SOURCE_GEBCO },
  { id: "inat", label: LABEL_INAT, source: SOURCE_INAT },
];

function skippedChecks(lat: number, lon: number, reason: string): SourceCheck[] {
  const urls: Record<SourceCheck["id"], string> = {
    chla: chlaUrl(lat, lon, null),
    gebco: gebcoUrl(lat, lon),
    inat: inatUrl(lat, lon),
  };
  return ORDER.map((entry) => ({
    id: entry.id,
    label: entry.label,
    status: "not-read" as SourceStatus,
    detail: `Not read: ${reason}.`,
    observedAt: null,
    source: entry.source,
    url: urls[entry.id],
    elapsedMs: 0,
  }));
}

function failedCheck(id: SourceCheck["id"], reason: string): SourceCheck {
  const entry = ORDER.find((item) => item.id === id)!;
  return {
    id,
    label: entry.label,
    status: "failed",
    detail: `The source check itself failed: ${reason}. No value is shown.`,
    observedAt: null,
    source: entry.source,
    url: null,
    elapsedMs: 0,
  };
}

export interface SourceRequest {
  lat: number;
  lon: number;
  /** True when the sample point is water: the click itself or the nearest wet pixel. */
  wet: boolean;
  /** Why the sources were skipped, when `wet` is false. */
  reason?: string;
}

/**
 * Read the three sources. Never rejects: every path returns a check with a
 * status, so the panel always has something honest to show.
 */
export async function readSourceChecks(args: SourceRequest): Promise<SourceSection> {
  const lat = Number(args.lat.toFixed(4));
  const lon = Number(args.lon.toFixed(4));
  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${args.wet ? "wet" : "dry"}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const checkedAt = new Date().toISOString();
  const point = { lat, lon };

  if (!args.wet) {
    const reason = (args.reason ?? "the click is dry land, so there is no water body to sample").slice(0, 220);
    const checks = skippedChecks(lat, lon, reason);
    const value: SourceSection = {
      point,
      checkedAt,
      checks,
      summary: `Not read: ${reason}. No value is shown rather than a guessed one.`,
      note: "A dry click costs no upstream request. The source URLs are shown so the same read can be checked on water.",
    };
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  }

  const settled = await Promise.allSettled([readChlorophyll(lat, lon), readGebco(lat, lon), readInat(lat, lon)]);
  const ids: SourceCheck["id"][] = ["chla", "gebco", "inat"];
  const checks = settled.map((result, index) =>
    result.status === "fulfilled" ? result.value : failedCheck(ids[index], (result.reason as Error)?.message ?? "unknown error"),
  );

  const read = checks.filter((check) => check.status === "read").length;
  const empty = checks.filter((check) => check.status === "no-value").length;
  const notRead = checks.filter((check) => check.status === "not-read").length;
  const value: SourceSection = {
    point,
    checkedAt,
    checks,
    summary:
      read === 0
        ? `None of the three sources had a value here${empty ? `; ${empty} answered with no value` : ""}${notRead ? `; ${notRead} not read` : ""}. Each line says why, and no value was guessed.`
        : `${read} of 3 sources answered with a value${empty ? `; ${empty} answered with no value here` : ""}${notRead ? `; ${notRead} not read` : ""}. Each value carries its own date and request URL.`,
    note: "Keyless sources only: NOAA CoastWatch ERDDAP and iNaturalist. Chlorophyll is a proxy for algal biomass, not a nutrient measurement. GEBCO depth is the seabed. iNaturalist counts observations, not abundance.",
  };
  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}
