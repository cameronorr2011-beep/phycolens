/**
 * Keyless live context for an observation: weather, sea colour, imagery, tides.
 *
 * Every function returns the URL it called, when it was called and the date the
 * value describes, because the panel renders "what a person saw" beside "what a
 * satellite measured" and neither is allowed to appear without its source.
 *
 * Verified live on 2026-12-08 (statuses in docs/observations.md):
 *   Open-Meteo forecast    200  {"current":{"temperature_2m":-1.2,...}}
 *   Open-Meteo marine      200  {"current":{"sea_surface_temperature":15.9,...}}
 *   ERDDAP (CoastWatch)    200  CSV rows, chlor_a in mg m^-3
 *   NASA GIBS WMTS         200  image/jpeg tile for an available date
 *   NOAA Tides & Currents  200  {"data":[{"t":"2026-12-08 18:30","v":"2.148",...}]}
 *
 * Nothing here needs a key, an account or a card.
 */

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const MARINE = "https://marine-api.open-meteo.com/v1/marine";
const ERDDAP = "https://coastwatch.noaa.gov/erddap";
const GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
const TIDES = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter";
const UA = { "user-agent": "PhycoLens/1.0 observation context" };

async function getJson(url: string, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; json: any | null }> {
  try {
    const res = await fetch(url, { headers: { accept: "application/json", ...UA }, signal: AbortSignal.timeout(timeoutMs) });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: null };
  }
}

export interface WeatherSnapshot {
  source: string;
  url: string;
  fetchedAt: string;
  /** Model hour the values describe. */
  time: string;
  timezone: string | null;
  airTempC: number | null;
  precipitationMm: number | null;
  windKph: number | null;
  cloudPct: number | null;
  /** Marine API values, null inland or when the request failed. */
  waterTempC: number | null;
  waveHeightM: number | null;
  note: string;
}

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Hourly weather at the hour the observation describes. */
export async function weatherAt(lat: number, lon: number, observedAt: string): Promise<WeatherSnapshot> {
  const target = new Date(observedAt);
  const day = target.toISOString().slice(0, 10);
  const url =
    `${FORECAST}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&hourly=temperature_2m,precipitation,wind_speed_10m,cloud_cover&start_date=${day}&end_date=${day}&timezone=UTC`;
  const { ok, json } = await getJson(url);
  const marineUrl =
    `${MARINE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&hourly=sea_surface_temperature,wave_height&start_date=${day}&end_date=${day}&timezone=UTC`;
  const marine = await getJson(marineUrl);

  if (!ok || !json?.hourly?.time) {
    return {
      source: "Open-Meteo forecast API",
      url,
      fetchedAt: new Date().toISOString(),
      time: observedAt,
      timezone: null,
      airTempC: null,
      precipitationMm: null,
      windKph: null,
      cloudPct: null,
      waterTempC: null,
      waveHeightM: null,
      note: "Open-Meteo did not answer, so no modelled weather is attached to this observation.",
    };
  }

  const times: string[] = json.hourly.time;
  const wantHour = target.toISOString().slice(0, 13);
  let idx = times.findIndex((t) => t.slice(0, 13) === wantHour);
  if (idx < 0) idx = Math.max(0, Math.min(times.length - 1, Math.round((target.getTime() - Date.parse(times[0])) / 3_600_000)));

  let waterTempC: number | null = null;
  let waveHeightM: number | null = null;
  if (marine.ok && marine.json?.hourly?.time) {
    const mTimes: string[] = marine.json.hourly.time;
    const mIdx = mTimes.findIndex((t) => t.slice(0, 13) === wantHour);
    const i = mIdx >= 0 ? mIdx : idx;
    waterTempC = n(marine.json.hourly.sea_surface_temperature?.[i]);
    waveHeightM = n(marine.json.hourly.wave_height?.[i]);
  }

  return {
    source: "Open-Meteo forecast API" + (waterTempC != null ? " + Marine API" : ""),
    url,
    fetchedAt: new Date().toISOString(),
    time: times[idx],
    timezone: json.timezone ?? "UTC",
    airTempC: n(json.hourly.temperature_2m?.[idx]),
    precipitationMm: n(json.hourly.precipitation?.[idx]),
    windKph: n(json.hourly.wind_speed_10m?.[idx]),
    cloudPct: n(json.hourly.cloud_cover?.[idx]),
    waterTempC,
    waveHeightM,
    note:
      waterTempC != null
        ? "Weather is modelled for this point and hour; sea-surface temperature comes from the marine grid."
        : "Weather is modelled for this point and hour. No marine grid cell here, so no water temperature is implied.",
  };
}

export interface ChlorophyllResult {
  available: boolean;
  /** Median of the non-empty cells in a ~0.2° box, mg m^-3. */
  medianMgM3: number | null;
  minMgM3: number | null;
  maxMgM3: number | null;
  cells: number;
  /** The date the satellite value describes. */
  date: string | null;
  dataset: string;
  resolutionKm: number;
  url: string;
  fetchedAt: string;
  note: string;
}

/**
 * Chlorophyll from NOAA CoastWatch ERDDAP (state product, 4 km global, NRT).
 * Ocean colour only: a lake or a dry basin returns no cells, and we say so
 * rather than carrying a number over from the nearest coast.
 */
export async function chlorophyllAt(lat: number, lon: number, observedAt: string, daysBack = 7): Promise<ChlorophyllResult> {
  const dataset = "noaacwS3AOLCIchlaDaily";
  const base: ChlorophyllResult = {
    available: false,
    medianMgM3: null,
    minMgM3: null,
    maxMgM3: null,
    cells: 0,
    date: null,
    dataset,
    resolutionKm: 4,
    url: "",
    fetchedAt: new Date().toISOString(),
    note: "",
  };
  const start = new Date(observedAt);
  const west = Math.max(-179.95, lon - 0.1);
  const east = Math.min(179.95, lon + 0.1);
  const south = Math.max(-89.7, lat - 0.1);
  const north = Math.min(89.7, lat + 0.1);

  for (let back = 0; back <= daysBack; back += 1) {
    const day = new Date(start.getTime() - back * 86_400_000).toISOString().slice(0, 10);
    const query = `chlor_a[(${day}):1:(${day})][(0.0):1:(0.0)][(${south.toFixed(3)}):1:(${north.toFixed(3)})][(${west.toFixed(3)}):1:(${east.toFixed(3)})]`;
    const url = `${ERDDAP}/griddap/${dataset}.csv?${encodeURI(query)}`;
    let text = "";
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) continue;
      text = await res.text();
    } catch {
      continue;
    }
    const lines = text.trim().split("\n");
    if (lines.length <= 2) continue; // header + units only: no grid cells
    const values: number[] = [];
    for (const line of lines.slice(2)) {
      const parts = line.split(",");
      const v = Number(parts[parts.length - 1]);
      if (Number.isFinite(v)) values.push(v);
    }
    if (!values.length) continue; // land, or cloud with no retrieval
    values.sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)];
    return {
      ...base,
      available: true,
      medianMgM3: Math.round(median * 1000) / 1000,
      minMgM3: Math.round(values[0] * 1000) / 1000,
      maxMgM3: Math.round(values[values.length - 1] * 1000) / 1000,
      cells: values.length,
      date: day,
      url,
      note: `Chlorophyll (${dataset}) at 4 km on ${day}: ${values.length} grid cells in a 0.2° box around the point.`,
    };
  }

  return {
    ...base,
    url: `${ERDDAP}/griddap/${dataset}.csv`,
    note: `No chlorophyll cells at this point within ${daysBack} days of the observation. CoastWatch ocean colour covers the ocean, not inland lakes; no number is implied.`,
  };
}

export interface ImageryDate {
  layer: string;
  date: string;
  url: string;
  status: number;
  checkedAt: string;
}

/**
 * The newest date GIBS actually serves for a layer. Asking for "today" is not
 * enough: imagery lags, and a date with no file returns 404.
 */
export async function latestImageryDate(layer = "MODIS_Terra_CorrectedReflectance_TrueColor", maxBackDays = 12): Promise<ImageryDate | null> {
  const today = Date.now();
  for (let back = 0; back <= maxBackDays; back += 1) {
    const date = new Date(today - back * 86_400_000).toISOString().slice(0, 10);
    const url = gibsTileUrl(layer, date, 2, 1, 1);
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(10_000) });
      if (res.status === 200) {
        await res.arrayBuffer();
        return { layer, date, url, status: 200, checkedAt: new Date().toISOString() };
      }
    } catch {
      // try the previous day
    }
  }
  return null;
}

/** WMTS REST tile URL in GIBS's z/y/x order (its matrix set, not ours). */
export function gibsTileUrl(layer: string, date: string, z: number, y: number, x: number, level = 9): string {
  return `${GIBS}/${layer}/default/${date}/GoogleMapsCompatible_Level${level}/${z}/${y}/${x}.jpg`;
}

export interface TideReading {
  station: string;
  stationName: string | null;
  lat: number | null;
  lon: number | null;
  product: string;
  value: number | null;
  unit: string;
  /** NOAA's own timestamp for the reading, GMT. */
  at: string | null;
  url: string;
  fetchedAt: string;
  note: string;
}

const TIDE_UNITS: Record<string, string> = {
  water_level: "m (MLLW)",
  air_temperature: "°C",
  water_temperature: "°C",
  wind_speed: "m/s",
  conductivity: "mS/cm",
};

/** One reading from a known NOAA station. Products are station-dependent. */
export async function tideReading(station: string, product: "water_level" | "air_temperature" | "water_temperature" = "water_level"): Promise<TideReading> {
  const params = new URLSearchParams({ date: "latest", station, product, units: "metric", time_zone: "gmt", application: "phycolens", format: "json" });
  if (product === "water_level") params.set("datum", "MLLW");
  const url = `${TIDES}?${params.toString()}`;
  const { json } = await getJson(url);
  const row = json?.data?.[0];
  const value = row ? n(Number(row.v)) : null;
  return {
    station,
    stationName: json?.metadata?.name ?? null,
    lat: json?.metadata?.lat != null ? n(Number(json.metadata.lat)) : null,
    lon: json?.metadata?.lon != null ? n(Number(json.metadata.lon)) : null,
    product,
    value,
    unit: TIDE_UNITS[product] ?? "",
    at: row?.t ?? null,
    url,
    fetchedAt: new Date().toISOString(),
    note: value != null
      ? `NOAA Tides and Currents, station ${station}${json?.metadata?.name ? ` (${json.metadata.name})` : ""}.`
      : `NOAA returned no ${product.replace("_", " ")} for station ${station} at this time — this product is station-dependent, so nothing is shown rather than a guess.`,
  };
}
