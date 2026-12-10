/**
 * Live wind, currents, surface temperature, hourly values and tropical systems.
 *
 * Every source is keyless and comes from lib/live/endpoints.ts. Each value keeps
 * the timestamp of the observation or forecast hour it stands for, and the
 * source name is returned beside it so the panel can print both.
 *
 * The storm list is NOAA NHC's public CurrentStorms.json. NHC covers the
 * Atlantic, eastern Pacific and central Pacific; other basins are not in this
 * feed, and the report says so.
 */
import { KEYLESS_ENDPOINTS, NHC_BASINS } from "./endpoints";

const FETCH_TIMEOUT_MS = 8000;

export type LayerKey =
  | "wind"
  | "currents"
  | "storms"
  | "surfaceTemp"
  | "hourly"
  | "sstHeat"
  | "chlorophyllHeat"
  | "suitabilityHeat";

export interface LayerToggles {
  wind: boolean;
  currents: boolean;
  storms: boolean;
  surfaceTemp: boolean;
  hourly: boolean;
  /** Heatmap fields. Off by default; each is independent of the arrow layers. */
  sstHeat: boolean;
  chlorophyllHeat: boolean;
  suitabilityHeat: boolean;
}

export const DEFAULT_LAYERS: LayerToggles = {
  // The map starts with only the temperature labels on. Wind, currents and
  // storms are one tap away and make no request until they are switched on.
  wind: false,
  currents: false,
  storms: false,
  surfaceTemp: true,
  hourly: false,
  sstHeat: false,
  chlorophyllHeat: false,
  suitabilityHeat: false,
};

export interface HourlyCondition {
  /** The forecast hour this row stands for, ISO UTC. */
  time: string;
  airTempC: number | null;
  windKph: number | null;
  windDirDeg: number | null;
  gustKph: number | null;
  rainMm: number | null;
  sstC: number | null;
  waveHeightM: number | null;
  currentKph: number | null;
  currentDirDeg: number | null;
}

export interface Storm {
  id: string;
  name: string;
  classification: string;
  basin: string;
  lat: number | null;
  lon: number | null;
  maxWindKph: number | null;
  pressureHpa: number | null;
  movementDirDeg: number | null;
  movementKph: number | null;
  updatedAt: string | null;
  source: string;
  url: string | null;
}

export interface StormReport {
  storms: Storm[];
  updatedAt: string;
  source: string;
  sourceUrl: string;
  basins: string;
  note: string;
}

export interface WeatherLayers {
  ok: true;
  lat: number;
  lon: number;
  /** The grid point Open-Meteo answered for, which can differ slightly. */
  gridLat: number | null;
  gridLon: number | null;
  current: {
    airTempC: number | null;
    windKph: number | null;
    windDirDeg: number | null;
    gustKph: number | null;
    rainMm: number | null;
    observedAt: string | null;
    source: string;
    sourceUrl: string;
    sstC: number | null;
    waveHeightM: number | null;
    currentKph: number | null;
    currentDirDeg: number | null;
    marineObservedAt: string | null;
    marineSource: string;
    marineSourceUrl: string;
    marineGridLat: number | null;
    marineGridLon: number | null;
  };
  hourly: HourlyCondition[];
  sources: { label: string; url: string; keyless: true }[];
  notes: string[];
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function getJson(url: string): Promise<{ body: unknown; status: number; error: string | null }> {
  let lastError = "no answer";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { accept: "application/json", "user-agent": "PhycoLens/1.0 keyless live layers" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS + attempt * 4000),
      });
      if (!response.ok) {
        // A 4xx will not get better on a retry; say what it was.
        return { body: null, status: response.status, error: `HTTP ${response.status}` };
      }
      return { body: await response.json(), status: response.status, error: null };
    } catch (error) {
      lastError = (error as Error).name === "TimeoutError" ? "no answer in time" : (error as Error).message;
    }
  }
  return { body: null, status: 0, error: lastError };
}

function isoUtc(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:?\d{2})$/.test(value)) return value;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return `${value}Z`;
  return null;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** The hourly arrays, aligned to the first 24 hours from now. */
function hourlyRows(
  forecast: any,
  marine: any,
  startIso: string | null,
  marineStartIso: string | null,
): HourlyCondition[] {
  const times: unknown[] = Array.isArray(forecast?.hourly?.time) ? forecast.hourly.time : [];
  if (!times.length) return [];

  const startKey = (startIso ?? new Date().toISOString()).slice(0, 13);
  let start = times.findIndex((value) => typeof value === "string" && value.slice(0, 13) >= startKey);
  if (start < 0) start = 0;
  const end = Math.min(times.length, start + 24);

  const marineTimes: unknown[] = Array.isArray(marine?.hourly?.time) ? marine.hourly.time : [];
  const marineByHour = new Map<string, number>();
  marineTimes.forEach((value, index) => {
    if (typeof value === "string") marineByHour.set(value.slice(0, 13), index);
  });

  const rows: HourlyCondition[] = [];
  for (let index = start; index < end; index += 1) {
    const time = isoUtc(times[index]);
    if (!time) continue;
    const marineIndex = marineByHour.get(time.slice(0, 13));
    rows.push({
      time,
      airTempC: num(forecast?.hourly?.temperature_2m?.[index]),
      windKph: num(forecast?.hourly?.wind_speed_10m?.[index]),
      windDirDeg: num(forecast?.hourly?.wind_direction_10m?.[index]),
      gustKph: num(forecast?.hourly?.wind_gusts_10m?.[index]),
      rainMm: num(forecast?.hourly?.precipitation?.[index]),
      sstC: marineIndex == null ? null : num(marine?.hourly?.sea_surface_temperature?.[marineIndex]),
      waveHeightM: marineIndex == null ? null : num(marine?.hourly?.wave_height?.[marineIndex]),
      currentKph: marineIndex == null ? null : num(marine?.hourly?.ocean_current_velocity?.[marineIndex]),
      currentDirDeg: marineIndex == null ? null : num(marine?.hourly?.ocean_current_direction?.[marineIndex]),
    });
  }
  return rows;
}

export async function readWeatherLayers(lat: number, lon: number): Promise<WeatherLayers> {
  const forecastUrl =
    `${KEYLESS_ENDPOINTS.forecast.url}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    "&current=temperature_2m,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m" +
    "&hourly=temperature_2m,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m" +
    "&timezone=UTC&past_days=0&forecast_days=2";
  const marineUrl =
    `${KEYLESS_ENDPOINTS.marine.url}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    "&current=sea_surface_temperature,wave_height,ocean_current_velocity,ocean_current_direction" +
    "&hourly=sea_surface_temperature,wave_height,ocean_current_velocity,ocean_current_direction" +
    "&timezone=UTC&past_days=0&forecast_days=2";

  const [forecast, marine] = await Promise.all([getJson(forecastUrl), getJson(marineUrl)]);
  const notes: string[] = [];
  const sources: WeatherLayers["sources"] = [];

  if (forecast.body == null) {
    notes.push(`The Open-Meteo forecast did not answer (${forecast.error ?? "no answer"}). Wind and air temperature are missing for this point.`);
  } else {
    sources.push({ label: "Open-Meteo forecast API (keyless)", url: KEYLESS_ENDPOINTS.forecast.url, keyless: true });
  }

  if (marine.body == null) {
    notes.push(`The Open-Meteo Marine API did not answer (${marine.error ?? "no answer"}). Current, wave and sea-surface temperature are missing for this point.`);
  } else {
    sources.push({ label: "Open-Meteo Marine API (keyless)", url: KEYLESS_ENDPOINTS.marine.url, keyless: true });
  }

  const forecastBody: any = forecast.body;
  const marineBody: any = marine.body;
  const observedAt = isoUtc(forecastBody?.current?.time);
  const marineObservedAt = isoUtc(marineBody?.current?.time);
  const sstC = num(marineBody?.current?.sea_surface_temperature);
  const currentKph = num(marineBody?.current?.ocean_current_velocity);
  const currentDirDeg = num(marineBody?.current?.ocean_current_direction);

  if (marine.body != null && sstC == null) {
    notes.push("The Marine API has no ocean grid cell at this point, which is normal inland. Surface temperature falls back to the air temperature and says so.");
  }

  return {
    ok: true,
    lat,
    lon,
    gridLat: num(forecastBody?.latitude),
    gridLon: num(forecastBody?.longitude),
    current: {
      airTempC: num(forecastBody?.current?.temperature_2m),
      windKph: num(forecastBody?.current?.wind_speed_10m),
      windDirDeg: num(forecastBody?.current?.wind_direction_10m),
      gustKph: num(forecastBody?.current?.wind_gusts_10m),
      rainMm: num(forecastBody?.current?.precipitation),
      observedAt,
      source: "Open-Meteo forecast API",
      sourceUrl: KEYLESS_ENDPOINTS.forecast.url,
      sstC,
      waveHeightM: num(marineBody?.current?.wave_height),
      currentKph,
      currentDirDeg,
      marineObservedAt,
      marineSource: "Open-Meteo Marine API",
      marineSourceUrl: KEYLESS_ENDPOINTS.marine.url,
      marineGridLat: num(marineBody?.latitude),
      marineGridLon: num(marineBody?.longitude),
    },
    hourly: hourlyRows(forecastBody, marineBody, observedAt, marineObservedAt),
    sources,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Tropical systems — NOAA NHC, keyless
// ---------------------------------------------------------------------------

function parseHemisphere(value: unknown, positive: "N" | "E", negative: "S" | "W"): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*([NSEW])$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const side = match[2].toUpperCase();
  if (side === positive) return amount;
  if (side === negative) return -amount;
  return null;
}

function stormFrom(entry: any): Storm | null {
  const lat = parseHemisphere(entry?.latitude, "N", "S");
  const lon = parseHemisphere(entry?.longitude, "E", "W");
  const id = str(entry?.id) ?? str(entry?.binNumber) ?? null;
  if (!id) return null;

  // NHC reports intensity in knots. The panel shows km/h, with the source name.
  const intensity = num(entry?.intensity);
  const maxWindKph = intensity == null ? null : Math.round(intensity * 1.852);
  const movementKt = num(entry?.movementSpeed);
  return {
    id,
    name: str(entry?.name) ?? "Unnamed system",
    classification: str(entry?.classification) ?? "tropical system",
    basin: str(entry?.basin) ?? "NHC basin",
    lat,
    lon,
    maxWindKph,
    pressureHpa: num(entry?.pressure),
    movementDirDeg: num(entry?.movementDir),
    movementKph: movementKt == null ? null : Math.round(movementKt * 1.852),
    updatedAt: str(entry?.lastUpdate) ?? isoUtc(entry?.lastUpdate),
    source: "NOAA National Hurricane Center",
    url: str(entry?.publicAdvisory) ?? KEYLESS_ENDPOINTS.nhcStorms.url,
  };
}

export async function readStorms(): Promise<StormReport> {
  const got = await getJson(KEYLESS_ENDPOINTS.nhcStorms.url);
  if (got.body == null) {
    return {
      storms: [],
      updatedAt: new Date().toISOString(),
      source: "NOAA National Hurricane Center",
      sourceUrl: KEYLESS_ENDPOINTS.nhcStorms.url,
      basins: NHC_BASINS,
      note: `The NHC storm feed did not answer (${got.error ?? "no answer"}). No storm is shown, because a failed read is not a quiet ocean.`,
    };
  }
  const active: any[] = Array.isArray((got.body as any)?.activeStorms) ? (got.body as any).activeStorms : [];
  const storms = active.map(stormFrom).filter((storm): storm is Storm => storm != null);
  return {
    storms,
    updatedAt: new Date().toISOString(),
    source: "NOAA National Hurricane Center",
    sourceUrl: KEYLESS_ENDPOINTS.nhcStorms.url,
    basins: NHC_BASINS,
    note:
      storms.length === 0
        ? `No active tropical system in the ${NHC_BASINS} basins right now. The NHC feed does not cover every ocean.`
        : `${storms.length} active tropical system${storms.length === 1 ? "" : "s"} in the ${NHC_BASINS} basins. The NHC feed does not cover every ocean.`,
  };
}

/** A compass word for a bearing, so the panel never shows a bare number. */
export function compassWord(degrees: number | null): string | null {
  if (degrees == null || !Number.isFinite(degrees)) return null;
  const words = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return words[Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16];
}

export { round as roundLayerValue };
