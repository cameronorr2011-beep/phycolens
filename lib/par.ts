/**
 * Photosynthetically active radiation (PAR).
 *
 * The old light input was the UV index. UV is weighted for human skin and eyes;
 * it is not the waveband that drives photosynthesis. This module replaces it
 * with PAR (400–700 nm), from the first two sources that can be named honestly:
 *
 *   1. NASA POWER, parameter ALLSKY_SFC_PAR_TOT (community RE), hourly, keyless.
 *      POWER computes it with a radiative-transfer model from CERES SYN1deg
 *      satellite fluxes (Su et al. 2007; Rutan et al. 2015). It is a model
 *      product, not a ground measurement, so it is labelled "modelled".
 *   2. If POWER does not answer, surface PAR is estimated from Open-Meteo
 *      shortwave radiation as PAR = 0.45 × SW. About 45% of broadband solar
 *      energy falls in 400–700 nm; the factor is a stated convention, not a
 *      measurement. This is also labelled "modelled".
 *
 * If neither is available the value stays missing. No default PAR is invented.
 *
 * Units: POWER hourly ALLSKY_SFC_PAR_TOT is Wh/m² per hour, which is the same
 * number as a one-hour mean in W/m². The daylight mean is the mean of the
 * positive hourly values, which is the honest average a cell receives while
 * there is light. W/m² converts to µmol m⁻² s⁻¹ with 4.57 (the usual factor for
 * PAR over 400–700 nm).
 */

const POWER_URL = "https://power.larc.nasa.gov/api/temporal/hourly/point";
const POWER_PARAMETER = "ALLSKY_SFC_PAR_TOT";
const TTL_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 6_000;

/** Share of broadband shortwave radiation that falls in 400–700 nm. */
export const PAR_SHORTWAVE_FRACTION = 0.45;
/** µmol m⁻² s⁻¹ per W/m² of PAR (400–700 nm). */
export const PAR_WM2_TO_UMOL = 4.57;
/** Daylight-mean PAR that earns full marks for light, about 900 µmol m⁻² s⁻¹. */
export const PAR_SATURATION_WM2 = 200;

export type ParState = "modelled" | "missing";
export type ParMethod = "nasa-power" | "shortwave-fraction" | "none";

export interface ParReading {
  /** Daylight-mean PAR in W/m², or null. */
  parWm2: number | null;
  /** The same value in µmol m⁻² s⁻¹, or null. */
  parUmol: number | null;
  /** Highest hourly PAR in the window, W/m². */
  peakParWm2: number | null;
  state: ParState;
  method: ParMethod;
  /** Where the number came from, in words the panel can print. */
  source: string;
  url: string | null;
  /** ISO time, or the POWER day when only a day is known. */
  observedAt: string | null;
  note: string;
}

type CacheEntry = { expires: number; value: ParReading };
const globalCache = globalThis as unknown as { __phycolensParCache?: Map<string, CacheEntry> };
const cache: Map<string, CacheEntry> = globalCache.__phycolensParCache ?? new Map();
globalCache.__phycolensParCache = cache;

const round = (value: number, digits = 1): number => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

const missing = (note: string, url: string | null = null): ParReading => ({
  parWm2: null,
  parUmol: null,
  peakParWm2: null,
  state: "missing",
  method: "none",
  source: "No PAR source answered",
  url,
  observedAt: null,
  note,
});

const isoDay = (date: Date): string => date.toISOString().slice(0, 10).replace(/-/g, "");

/**
 * The POWER point URL for one point and the last ten days, ending three days
 * ago. POWER is near-real-time but lags a few days, so a request for yesterday
 * often comes back as fill (-999). The parser keeps the newest day that has
 * real daylight values and names that day, rather than pretending it is today.
 */
export function powerParUrl(lat: number, lon: number, now: Date = new Date()): string {
  const end = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
  const start = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
  const params = new URLSearchParams({
    parameters: POWER_PARAMETER,
    community: "RE",
    longitude: String(round(lon, 3)),
    latitude: String(round(lat, 3)),
    start: isoDay(start),
    end: isoDay(end),
    "time-standard": "UTC",
    format: "JSON",
  });
  return `${POWER_URL}?${params.toString()}`;
}

/** Turn a POWER payload into a daylight-mean reading. Exported so a test can pin it. */
export function parsePowerPar(payload: unknown, url: string): ParReading {
  const parameter = (payload as { properties?: { parameter?: Record<string, unknown> } })?.properties?.parameter;
  const series = parameter?.[POWER_PARAMETER] as Record<string, unknown> | undefined;
  if (!series || typeof series !== "object") {
    return missing("NASA POWER answered without an ALLSKY_SFC_PAR_TOT series.", url);
  }

  const hours: { key: string; value: number }[] = [];
  for (const [key, raw] of Object.entries(series)) {
    if (!/^\d{10}$/.test(key)) continue;
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    hours.push({ key, value: raw });
  }
  // Group by day, then use the newest day that has real daylight values.
  const byDay = new Map<string, { key: string; value: number }[]>();
  for (const entry of hours) {
    if (entry.value <= 0) continue;
    const day = entry.key.slice(0, 8);
    const bucket = byDay.get(day) ?? [];
    bucket.push(entry);
    byDay.set(day, bucket);
  }
  const days = [...byDay.keys()].sort();
  const newestDay = days[days.length - 1];
  const daylight = newestDay ? (byDay.get(newestDay) ?? []) : [];
  if (!daylight.length) {
    return {
      ...missing(
        "NASA POWER returned no daylight PAR in the last ten days at this point (polar night, or a fill value throughout).",
        url,
      ),
      url,
    };
  }

  const mean = daylight.reduce((sum, entry) => sum + entry.value, 0) / daylight.length;
  const peak = daylight.reduce((max, entry) => Math.max(max, entry.value), 0);
  const last = daylight[daylight.length - 1].key;
  const observedAt = `${last.slice(0, 4)}-${last.slice(4, 6)}-${last.slice(6, 8)}T${last.slice(8, 10)}:00Z`;

  return {
    parWm2: round(mean, 1),
    parUmol: round(mean * PAR_WM2_TO_UMOL, 0),
    peakParWm2: round(peak, 1),
    state: "modelled",
    method: "nasa-power",
    source: "NASA POWER ALLSKY_SFC_PAR_TOT (CERES SYN1deg, modelled)",
    url,
    observedAt,
    note:
      "Modelled surface PAR over 400–700 nm from NASA POWER, which derives it with a radiative-transfer model from CERES satellite fluxes. It is not a ground measurement. This is the newest day with data (POWER lags a few days).",
  };
}

/**
 * Read PAR for a point. One keyless request, cached six hours per half-degree
 * cell. A failure returns a typed missing reading; it never throws.
 */
export async function fetchPar(lat: number, lon: number): Promise<ParReading> {
  const key = `par:${lat.toFixed(1)}:${lon.toFixed(1)}:${new Date().toISOString().slice(0, 10)}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const url = powerParUrl(lat, lon);
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      const note =
        res.status === 429
          ? "NASA POWER rate-limited this request; PAR fell back to the shortwave estimate when one was available."
          : `NASA POWER answered HTTP ${res.status}; PAR fell back to the shortwave estimate when one was available.`;
      const value = missing(note, url);
      cache.set(key, { expires: Date.now() + 30 * 60 * 1000, value });
      return value;
    }
    const json = await res.json().catch(() => null);
    const value = json ? parsePowerPar(json, url) : missing("NASA POWER answered with no readable JSON.", url);
    // A missing answer is cached briefly so a bad minute does not cost every click.
    cache.set(key, { expires: Date.now() + (value.state === "missing" ? 30 * 60 * 1000 : TTL_MS), value });
    return value;
  } catch {
    const value = missing("NASA POWER did not answer before the timeout; PAR fell back to the shortwave estimate when one was available.", url);
    cache.set(key, { expires: Date.now() + 30 * 60 * 1000, value });
    return value;
  }
}

/**
 * Open-Meteo returns a local-naive hour when timezone=auto. Convert it to a
 * real UTC instant for a panel that prints UTC. A value that already has a
 * zone is returned unchanged.
 */
export function parObservationTime(value: string | null, utcOffsetSeconds: number | null): string | null {
  if (!value) return null;
  if (/Z$|[+-]\d{2}:?\d{2}$/.test(value)) return value;
  if (utcOffsetSeconds == null || !Number.isFinite(utcOffsetSeconds)) return value;
  const localAsUtc = Date.parse(`${value}Z`);
  if (Number.isNaN(localAsUtc)) return value;
  return new Date(localAsUtc - utcOffsetSeconds * 1000).toISOString();
}

/**
 * Settle the PAR reading: keep a real POWER value, otherwise estimate from
 * shortwave with the published 0.45 factor, otherwise stay missing.
 */
export function resolvePar(fetched: ParReading, shortwaveWm2: number | null, shortwaveAt: string | null = null): ParReading {
  if (fetched.parWm2 != null) return fetched;
  // Zero shortwave is a real night value, not a missing value. Keep it so the
  // panel can show modelled PAR with the observation time instead of a blank.
  if (shortwaveWm2 != null && Number.isFinite(shortwaveWm2) && shortwaveWm2 >= 0) {
    const parWm2 = round(shortwaveWm2 * PAR_SHORTWAVE_FRACTION, 1);
    return {
      parWm2,
      parUmol: round(parWm2 * PAR_WM2_TO_UMOL, 0),
      peakParWm2: parWm2,
      state: "modelled",
      method: "shortwave-fraction",
      source: "Modelled from Open-Meteo shortwave radiation × 0.45",
      url: "https://api.open-meteo.com/v1/forecast",
      observedAt: shortwaveAt,
      note:
        shortwaveWm2 === 0
          ? "NASA POWER did not answer, so surface PAR is estimated as 0.45 × the current shortwave radiation. The shortwave is 0 W/m² at this hour (night or darkness), so modelled PAR is 0. This is an instantaneous figure, not a daylight mean, and it is modelled, not measured."
          : "NASA POWER did not answer, so surface PAR is estimated as 0.45 × the current shortwave radiation. About 45% of broadband solar energy falls in 400–700 nm. This is an instantaneous figure, not a daylight mean, and it is modelled, not measured.",
    };
  }
  return fetched.parWm2 == null
    ? {
        ...fetched,
        note: `${fetched.note} No shortwave radiation value was available to estimate PAR from, so light is missing.`,
      }
    : fetched;
}

/** The 0–1 light subscore. Full marks at PAR_SATURATION_WM2, floored at 0.05. */
export function parSubscore(par: ParReading | null | undefined): number | null {
  if (!par || par.parWm2 == null || !Number.isFinite(par.parWm2)) return null;
  return Math.min(1, Math.max(0.05, par.parWm2 / PAR_SATURATION_WM2));
}
