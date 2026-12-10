import type { EnvironmentSnapshot } from "./types";

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const MARINE = "https://marine-api.open-meteo.com/v1/marine";
const FLOOD = "https://flood-api.open-meteo.com/v1/flood";
const TTL_MS = 5 * 60 * 1000;

type CacheEntry = { expires: number; value: EnvironmentSnapshot };
const globalCache = globalThis as unknown as { __phycolensEnvCache?: Map<string, CacheEntry> };
const cache: Map<string, CacheEntry> = globalCache.__phycolensEnvCache ?? new Map();
globalCache.__phycolensEnvCache = cache;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function getJson(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4500), headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function sliceToNow(times: string[], values: (number | null)[], nowIso: string | null): { time: string[]; values: (number | null)[] } {
  if (!Array.isArray(times) || !times.length) return { time: [], values: [] };
  let idx = times.length - 1;
  if (nowIso) {
    const prefix = nowIso.slice(0, 13);
    const found = times.findIndex((t) => typeof t === "string" && t.slice(0, 13) === prefix);
    if (found >= 0) idx = found;
  }
  const start = Math.max(0, idx - 23);
  return { time: times.slice(start, idx + 1), values: values.slice(start, idx + 1) };
}

export interface EnvFetchResult {
  snapshot: EnvironmentSnapshot | null;
  error: string | null;
}

export async function fetchEnvironment(lat: number, lon: number): Promise<EnvFetchResult> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return { snapshot: hit.value, error: null };

  const forecastUrl =
    `${FORECAST}?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,relative_humidity_2m,precipitation,cloud_cover,wind_speed_10m,wind_direction_10m,uv_index,shortwave_radiation,pressure_msl` +
    `&hourly=temperature_2m,precipitation,wind_speed_10m,uv_index,shortwave_radiation` +
    `&daily=sunrise,sunset,daylight_duration,uv_index_max,temperature_2m_max,temperature_2m_min,precipitation_sum,sunshine_duration` +
    `&past_days=1&forecast_days=1&timezone=auto`;

  const forecast = await getJson(forecastUrl);
  if (!forecast?.current) {
    return { snapshot: null, error: "Open-Meteo forecast did not return current conditions for this point." };
  }

  const marineUrl =
    `${MARINE}?latitude=${lat}&longitude=${lon}` +
    `&current=sea_surface_temperature,wave_height,ocean_current_velocity` +
    `&hourly=sea_surface_temperature&past_days=1&forecast_days=1&timezone=auto`;
  const floodUrl = `${FLOOD}?latitude=${lat}&longitude=${lon}&daily=river_discharge&past_days=1&forecast_days=1&timezone=auto`;

  const [marine, flood] = await Promise.all([getJson(marineUrl), getJson(floodUrl)]);

  const notes: string[] = [];
  const sources = [
    { label: "Open-Meteo forecast API (air temperature, wind, precipitation, humidity, cloud, UV, radiation)", url: forecastUrl },
  ];

  const waterTemp = num(marine?.current?.sea_surface_temperature);
  const marineAvailable = waterTemp != null;
  if (marine) {
    sources.push({ label: "Open-Meteo Marine API (sea-surface temperature, wave height, currents)", url: marineUrl });
    if (!marineAvailable) notes.push("Marine API has no sea-surface data here — the point is inland or outside its ocean grid.");
  } else {
    notes.push("Marine API request failed; sea-surface temperature is unavailable.");
  }

  let riverDischarge: number | null = null;
  if (flood?.daily?.river_discharge) {
    sources.push({ label: "Open-Meteo Flood API (modelled river discharge)", url: floodUrl });
    const arr = flood.daily.river_discharge as (number | null)[];
    for (let i = arr.length - 1; i >= 0; i -= 1) {
      if (typeof arr[i] === "number") {
        riverDischarge = arr[i] as number;
        break;
      }
    }
    if (riverDischarge == null) notes.push("No river-discharge grid cell for this point (normal offshore or in arid terrain).");
  }

  const currentTime = typeof forecast.current.time === "string" ? forecast.current.time : null;
  const airSeries = sliceToNow(forecast.hourly?.time ?? [], forecast.hourly?.temperature_2m ?? [], currentTime);
  const waterSeries = sliceToNow(marine?.hourly?.time ?? [], marine?.hourly?.sea_surface_temperature ?? [], currentTime);

  const waterByTime = new Map<string, number | null>();
  waterSeries.time.forEach((t, i) => waterByTime.set(t.slice(0, 13), waterSeries.values[i] ?? null));
  const historyTime = airSeries.time.length ? airSeries.time : waterSeries.time;
  const airAligned = historyTime.map((t, i) => airSeries.values[i] ?? null);
  const waterAligned = historyTime.map((t) => waterByTime.get(t.slice(0, 13)) ?? null);

  const daylightSeconds = num(forecast.daily?.daylight_duration?.[0]);

  const snapshot: EnvironmentSnapshot = {
    lat,
    lon,
    fetchedAt: new Date().toISOString(),
    observedAt: currentTime,
    utcOffsetSeconds: num(forecast.utc_offset_seconds),
    timezone: forecast.timezone ?? null,
    timezoneAbbr: forecast.timezone_abbreviation ?? null,
    current: {
      airTempC: num(forecast.current.temperature_2m),
      waterTempC: waterTemp,
      waveHeightM: num(marine?.current?.wave_height),
      windKph: num(forecast.current.wind_speed_10m),
      windDirDeg: num(forecast.current.wind_direction_10m),
      precipMm: num(forecast.current.precipitation),
      humidityPct: num(forecast.current.relative_humidity_2m),
      cloudPct: num(forecast.current.cloud_cover),
      uvIndex: num(forecast.current.uv_index),
      shortwaveWm2: num(forecast.current.shortwave_radiation),
      pressureHpa: num(forecast.current.pressure_msl),
    },
    today: {
      sunrise: forecast.daily?.sunrise?.[0] ?? null,
      sunset: forecast.daily?.sunset?.[0] ?? null,
      daylightHours: daylightSeconds != null ? Math.round((daylightSeconds / 3600) * 10) / 10 : null,
      uvMax: num(forecast.daily?.uv_index_max?.[0]),
      tMaxC: num(forecast.daily?.temperature_2m_max?.[0]),
      tMinC: num(forecast.daily?.temperature_2m_min?.[0]),
      precipSumMm: num(forecast.daily?.precipitation_sum?.[0]),
      sunshineHours: (() => {
        const s = num(forecast.daily?.sunshine_duration?.[0]);
        return s != null ? Math.round((s / 3600) * 10) / 10 : null;
      })(),
    },
    history:
      historyTime.length > 1
        ? {
            time: historyTime,
            airTempC: airAligned,
            waterTempC: waterAligned.some((v) => v != null) ? waterAligned : [],
          }
        : null,
    riverDischargeM3s: riverDischarge,
    marineAvailable,
    sources,
    notes,
  };

  cache.set(key, { expires: Date.now() + TTL_MS, value: snapshot });
  return { snapshot, error: null };
}
