/**
 * USGS WATER DATA FOR A POINT.
 *
 * Uses the USGS Water Data APIs on api.waterdata.usgs.gov — the keyless OGC
 * successor to the legacy waterservices.usgs.gov NWIS endpoints, which are
 * retained only for older deployments. Two requests, both fast:
 *
 *   1. /collections/latest-continuous/items?bbox=…&parameter_code=…
 *      The most recent instantaneous value per parameter at every gauge inside
 *      the box. Each feature carries the parameter code, the value, the unit, the
 *      observation time, the approval status and the gauge's coordinates.
 *   2. /collections/monitoring-locations/items?bbox=…
 *      Station numbers, names and site types, so a value can be attributed to a
 *      named gauge rather than a bare id.
 *
 * Distances are computed properly (haversine), gauges outside the radius are
 * dropped, and only the nearest few contribute measurements.
 *
 * Hard rules:
 *  - Nothing is interpolated, smoothed or carried over from a nearby gauge.
 *  - "No gauge within N km" is a real answer returned with status "no_gauge",
 *    not an error and not a zero.
 *  - A gauge that exists but reports none of the four parameters is reported as
 *    "gauge_no_parameters" so the two cases stay distinguishable.
 *  - Old values are included but flagged stale with their age; the observation
 *    time is never dropped.
 *  - USGS covers the United States and its territories; outside that box the
 *    empty answer is labelled as a coverage limitation.
 */

import { haversineKm } from "./geo";
import { clearSourceCache, errorFromFetch, fetchJson, sourceError, withCache } from "./sources";
import type { SourceMeta, SourceResult } from "./sources";

const OGC = "https://api.waterdata.usgs.gov/ogcapi/v0";
const LATEST_CONTINUOUS = `${OGC}/collections/latest-continuous/items`;
const MONITORING_LOCATIONS = `${OGC}/collections/monitoring-locations/items`;

export const USGS_CAPS = {
  /** Default search radius around the point. */
  defaultRadiusKm: 25,
  maxRadiusKm: 100,
  /** Nearest gauges that can contribute measurements. */
  maxGauges: 5,
  /** A value older than this is still reported, but flagged stale. */
  staleAfterHours: 48,
  /** Per-request cap on features fetched from the water-data API. */
  maxFeatures: 400,
  timeoutMs: 15_000,
  ttlSeconds: 600,
} as const;

/** The four parameters PhycoLens asks for, with USGS parameter codes. */
export const USGS_PARAMETERS = [
  { code: "00010", label: "Water temperature", unit: "°C", unitCodes: ["degC", "deg F"] },
  { code: "63680", label: "Turbidity", unit: "FNU", unitCodes: ["FNU", "NTU", "JTU"] },
  { code: "00300", label: "Dissolved oxygen", unit: "mg/L", unitCodes: ["mg/l", "mg/L"] },
  { code: "00095", label: "Specific conductance", unit: "µS/cm at 25 °C", unitCodes: ["uS/cm", "µS/cm"] },
] as const;

const PARAM_CODES = USGS_PARAMETERS.map((p) => p.code).join(",");

export interface UsgsGauge {
  siteNo: string;
  name: string;
  lat: number;
  lon: number;
  distanceKm: number;
  siteType: string;
  agency: string;
  url: string;
}

export interface UsgsMeasurement {
  parameterCode: string;
  parameterName: string;
  /** The observation itself, in the unit USGS reported. Never scaled. */
  value: number;
  /** Friendly unit for the parameter; the raw NWIS/OGC unit is in `unitCode`. */
  unit: string;
  unitCode: string;
  /** ISO timestamp reported by USGS. */
  observedAt: string;
  /** Hours between the observation and this query. */
  ageHours: number;
  stale: boolean;
  approvalStatus: string;
  provisional: boolean;
  qualifiers: string[];
  siteNo: string;
  siteName: string;
  distanceKm: number;
  sourceUrl: string;
}

export interface UsgsWaterResult {
  status: "measurements" | "gauge_no_parameters" | "no_gauge";
  query: { lat: number; lon: number; radiusKm: number };
  gauges: UsgsGauge[];
  measurements: UsgsMeasurement[];
  parametersRequested: { code: string; label: string; unit: string }[];
  missingParameters: { code: string; label: string; reason: string }[];
  message: string;
  coverage: { inUsgsCoverage: boolean; note: string };
  cap: {
    radiusKm: number;
    maxRadiusKm: number;
    maxGauges: number;
    staleAfterHours: number;
    ttlSeconds: number;
    note: string;
  };
}

const num = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Approximate USGS coverage: the 50 states, Alaska, Hawaii and the territories. */
export function inUsgsCoverage(lat: number, lon: number): boolean {
  return lat >= 17 && lat <= 72 && lon >= -180 && lon <= -64;
}

function bboxForRadius(lat: number, lon: number, radiusKm: number): string {
  const dLat = radiusKm / 110.57;
  const dLon = radiusKm / (111.32 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  const west = Math.max(-180, lon - dLon);
  const east = Math.min(180, lon + dLon);
  const south = Math.max(-85, lat - dLat);
  const north = Math.min(85, lat + dLat);
  return `${west.toFixed(5)},${south.toFixed(5)},${east.toFixed(5)},${north.toFixed(5)}`;
}

/** "USGS-05429000" → "05429000"; other agencies keep their prefix. */
function siteNoFromId(id: string): string {
  return id.startsWith("USGS-") ? id.slice(5) : id;
}

interface LocationInfo {
  name: string | null;
  siteType: string;
  agency: string;
}

function parseLocations(json: any): Map<string, LocationInfo> {
  const out = new Map<string, LocationInfo>();
  const features = Array.isArray(json?.features) ? json.features : [];
  for (const feature of features) {
    const p = feature?.properties ?? {};
    const siteNo = siteNoFromId(String(p.monitoring_location_number ?? p.monitoring_location_id ?? ""));
    if (!siteNo) continue;
    out.set(siteNo, {
      name: typeof p.monitoring_location_name === "string" ? p.monitoring_location_name : null,
      siteType: typeof p.site_type_code === "string" ? p.site_type_code : (typeof p.site_type === "string" ? p.site_type : ""),
      agency: typeof p.agency_code === "string" ? p.agency_code : "",
    });
  }
  return out;
}

interface LatestRow {
  siteNo: string;
  parameterCode: string;
  value: number;
  unitCode: string;
  observedAt: string;
  approvalStatus: string;
  qualifiers: string[];
  lat: number | null;
  lon: number | null;
}

function parseLatest(json: any): { rows: LatestRow[]; nonNumeric: number } {
  const rows: LatestRow[] = [];
  let nonNumeric = 0;
  const features = Array.isArray(json?.features) ? json.features : [];
  for (const feature of features) {
    const p = feature?.properties ?? {};
    const siteNo = siteNoFromId(String(p.monitoring_location_id ?? ""));
    const code = typeof p.parameter_code === "string" ? p.parameter_code : "";
    if (!siteNo || !code) continue;
    const value = num(p.value);
    if (value == null) {
      nonNumeric += 1;
      continue;
    }
    const coords = Array.isArray(feature?.geometry?.coordinates) ? feature.geometry.coordinates : [];
    rows.push({
      siteNo,
      parameterCode: code,
      value,
      unitCode: typeof p.unit_of_measure === "string" ? p.unit_of_measure : "",
      observedAt: typeof p.time === "string" ? p.time : "",
      approvalStatus: typeof p.approval_status === "string" ? p.approval_status : "",
      qualifiers: typeof p.qualifier === "string" && p.qualifier ? [p.qualifier] : [],
      lat: typeof coords[1] === "number" ? coords[1] : null,
      lon: typeof coords[0] === "number" ? coords[0] : null,
    });
  }
  return { rows, nonNumeric };
}

export interface UsgsWaterQuery {
  lat: number;
  lon: number;
  radiusKm?: number;
}

export async function fetchUsgsWater(query: UsgsWaterQuery): Promise<SourceResult<UsgsWaterResult>> {
  const startedAt = Date.now();
  const fetchedAt = new Date().toISOString();
  const radiusKm = Math.max(1, Math.min(query.radiusKm ?? USGS_CAPS.defaultRadiusKm, USGS_CAPS.maxRadiusKm));
  const { lat, lon } = query;
  const inCoverage = inUsgsCoverage(lat, lon);
  const coverageNote = inCoverage
    ? "USGS covers the United States and its territories."
    : "This point is outside the approximate USGS coverage box (United States and territories); an empty answer here means the service does not cover this location, not that the water is unmeasured.";

  const baseMeta = (cached: boolean, extraUrls?: string[]): SourceMeta => ({
    source: "usgs",
    label: "USGS Water Data (NWIS OGC API)",
    url: LATEST_CONTINUOUS,
    extraUrls,
    fetchedAt,
    cached,
    ttlSeconds: USGS_CAPS.ttlSeconds,
    durationMs: Date.now() - startedAt,
  });

  const cacheKey = `usgs:${lat.toFixed(3)},${lon.toFixed(3)}:${radiusKm}`;
  const bbox = bboxForRadius(lat, lon, radiusKm);

  const withoutAll = (status: UsgsWaterResult["status"], gauges: UsgsGauge[], message: string): UsgsWaterResult => ({
    status,
    query: { lat, lon, radiusKm },
    gauges,
    measurements: [],
    parametersRequested: USGS_PARAMETERS.map((p) => ({ code: p.code, label: p.label, unit: p.unit })),
    missingParameters: USGS_PARAMETERS.map((p) => ({ code: p.code, label: p.label, reason: message })),
    message,
    coverage: { inUsgsCoverage: inCoverage, note: coverageNote },
    cap: {
      radiusKm,
      maxRadiusKm: USGS_CAPS.maxRadiusKm,
      maxGauges: USGS_CAPS.maxGauges,
      staleAfterHours: USGS_CAPS.staleAfterHours,
      ttlSeconds: USGS_CAPS.ttlSeconds,
      note: `Latest reported value per parameter at the ${USGS_CAPS.maxGauges} nearest gauges within ${radiusKm} km. Values older than ${USGS_CAPS.staleAfterHours} h are flagged stale, not discarded. Nothing is interpolated.`,
    },
  });

  const cachedResult = await withCache<SourceResult<UsgsWaterResult>>(cacheKey, USGS_CAPS.ttlSeconds, async () => {
    const latestUrl = `${LATEST_CONTINUOUS}?bbox=${bbox}&parameter_code=${PARAM_CODES}&f=json&limit=${USGS_CAPS.maxFeatures}`;
    const locationsUrl = `${MONITORING_LOCATIONS}?bbox=${bbox}&f=json&limit=${USGS_CAPS.maxFeatures}`;

    const [latestOutcome, locationsOutcome] = await Promise.all([
      fetchJson(latestUrl, { timeoutMs: USGS_CAPS.timeoutMs, attempts: 2, headers: { "user-agent": "PhycoLens/1.0 water-data query" } }),
      fetchJson(locationsUrl, { timeoutMs: USGS_CAPS.timeoutMs, attempts: 2, headers: { "user-agent": "PhycoLens/1.0 water-data query" } }),
    ]);

    if (!latestOutcome.ok) {
      return {
        ok: false,
        error: errorFromFetch("usgs", latestOutcome, "USGS latest-continuous query"),
        meta: baseMeta(false, [locationsUrl]),
        warnings: [],
      } satisfies SourceResult<UsgsWaterResult>;
    }

    // Names are a nicety; a failure here must not lose the values.
    const locations = locationsOutcome.ok ? parseLocations(locationsOutcome.json) : new Map<string, LocationInfo>();
    const warnings: string[] = [];
    if (!locationsOutcome.ok) warnings.push("USGS station names could not be fetched, so gauges are labelled by station number.");

    const { rows, nonNumeric } = parseLatest(latestOutcome.json);
    if (nonNumeric) warnings.push(`${nonNumeric} latest value(s) were not numeric and were skipped.`);

    // Every gauge the API mentioned, with its distance from the point.
    const positions = new Map<string, { lat: number; lon: number }>();
    for (const row of rows) {
      if (row.lat != null && row.lon != null && !positions.has(row.siteNo)) positions.set(row.siteNo, { lat: row.lat, lon: row.lon });
    }
    // Locations without a current value still count as "a gauge is here".
    if (locationsOutcome.ok) {
      const features = Array.isArray(locationsOutcome.json?.features) ? locationsOutcome.json.features : [];
      for (const feature of features) {
        const p = feature?.properties ?? {};
        const siteNo = siteNoFromId(String(p.monitoring_location_number ?? ""));
        const coords = Array.isArray(feature?.geometry?.coordinates) ? feature.geometry.coordinates : [];
        if (siteNo && coords.length >= 2 && !positions.has(siteNo)) positions.set(siteNo, { lat: coords[1], lon: coords[0] });
      }
    }

    const gauges: UsgsGauge[] = [...positions.entries()]
      .map(([siteNo, pos]) => {
        const info = locations.get(siteNo);
        return {
          siteNo,
          name: info?.name ?? siteNo,
          lat: pos.lat,
          lon: pos.lon,
          distanceKm: Math.round(haversineKm(lat, lon, pos.lat, pos.lon) * 10) / 10,
          siteType: info?.siteType ?? "",
          agency: info?.agency ?? "USGS",
          url: `https://waterdata.usgs.gov/monitoring-location/${siteNo}/`,
        };
      })
      .filter((g) => g.distanceKm <= radiusKm)
      .sort((a, b) => a.distanceKm - b.distanceKm);

    if (!gauges.length) {
      return {
        ok: true,
        data: withoutAll(
          "no_gauge",
          [],
          `No USGS gauge within ${radiusKm} km of ${lat.toFixed(3)}, ${lon.toFixed(3)} reports water temperature, turbidity, dissolved oxygen or specific conductance.${inCoverage ? "" : " " + coverageNote}`,
        ),
        meta: baseMeta(false, [latestUrl, locationsUrl]),
        warnings,
      } satisfies SourceResult<UsgsWaterResult>;
    }

    // Build every candidate measurement first, then keep the nearest gauges that
    // actually reported something. Choosing the nearest gauges before checking
    // for data would let a stage-only gauge hide a temperature gauge 1 km further
    // away.
    const gaugeBySite = new Map(gauges.map((g) => [g.siteNo, g]));
    const resultUrl = latestUrl;
    const now = Date.now();
    const byKey = new Map<string, UsgsMeasurement>();
    const sitesWithData = new Set<string>();

    for (const row of rows) {
      const spec = USGS_PARAMETERS.find((p) => p.code === row.parameterCode);
      const gauge = gaugeBySite.get(row.siteNo);
      if (!spec || !gauge) continue;
      sitesWithData.add(row.siteNo);
      const observedMs = Date.parse(row.observedAt);
      const ageHours = Number.isFinite(observedMs) ? Math.round(((now - observedMs) / 3_600_000) * 10) / 10 : Number.NaN;
      const measurement: UsgsMeasurement = {
        parameterCode: row.parameterCode,
        parameterName: spec.label,
        value: row.value,
        unit: spec.unit,
        unitCode: row.unitCode,
        observedAt: row.observedAt,
        ageHours,
        stale: Number.isFinite(ageHours) ? ageHours > USGS_CAPS.staleAfterHours : true,
        approvalStatus: row.approvalStatus,
        provisional: /provisional/i.test(row.approvalStatus),
        qualifiers: row.qualifiers,
        siteNo: row.siteNo,
        siteName: gauge.name,
        distanceKm: gauge.distanceKm,
        sourceUrl: resultUrl,
      };
      const key = `${row.siteNo}:${row.parameterCode}`;
      const existing = byKey.get(key);
      if (!existing || Date.parse(row.observedAt) > Date.parse(existing.observedAt)) byKey.set(key, measurement);
    }

    // Gauges that reported a value win over gauges that only reported stage or
    // discharge; ties fall back to distance.
    const reportingGauges = gauges.filter((g) => sitesWithData.has(g.siteNo)).slice(0, USGS_CAPS.maxGauges);
    const selected = reportingGauges.length ? reportingGauges : gauges.slice(0, USGS_CAPS.maxGauges);
    const selectedSet = new Set(selected.map((g) => g.siteNo));

    const measurements = [...byKey.values()]
      .filter((m) => selectedSet.has(m.siteNo))
      .sort((a, b) => {
        const ai = USGS_PARAMETERS.findIndex((p) => p.code === a.parameterCode);
        const bi = USGS_PARAMETERS.findIndex((p) => p.code === b.parameterCode);
        return ai - bi || a.distanceKm - b.distanceKm;
      });

    const reported = new Set(measurements.map((m) => m.parameterCode));
    const missingParameters = USGS_PARAMETERS.filter((p) => !reported.has(p.code)).map((p) => ({
      code: p.code,
      label: p.label,
      reason: `No gauge within ${radiusKm} km reported ${p.label.toLowerCase()} as a current value.`,
    }));

    if (measurements.some((m) => m.stale)) {
      warnings.push(`At least one value is older than ${USGS_CAPS.staleAfterHours} h; it is flagged stale with its observation time.`);
    }
    if (measurements.some((m) => m.provisional)) warnings.push("At least one value is provisional and may be revised by USGS.");
    if (missingParameters.length) warnings.push(`${missingParameters.length} of the 4 requested parameters were not reported nearby; they are missing, not zero.`);

    const data: UsgsWaterResult = {
      status: measurements.length ? "measurements" : "gauge_no_parameters",
      query: { lat, lon, radiusKm },
      gauges: selected,
      measurements,
      parametersRequested: USGS_PARAMETERS.map((p) => ({ code: p.code, label: p.label, unit: p.unit })),
      missingParameters,
      message: measurements.length
        ? `${measurements.length} current measurement(s) from ${new Set(measurements.map((m) => m.siteNo)).size} USGS gauge(s) within ${radiusKm} km; each value carries its parameter code, unit and observation time.`
        : `${selected.length} gauge(s) within ${radiusKm} km, but none reported water temperature, turbidity, dissolved oxygen or specific conductance as a current value.`,
      coverage: { inUsgsCoverage: inCoverage, note: coverageNote },
      cap: {
        radiusKm,
        maxRadiusKm: USGS_CAPS.maxRadiusKm,
        maxGauges: USGS_CAPS.maxGauges,
        staleAfterHours: USGS_CAPS.staleAfterHours,
        ttlSeconds: USGS_CAPS.ttlSeconds,
        note: `Latest reported value per parameter at the ${USGS_CAPS.maxGauges} nearest gauges within ${radiusKm} km. Values older than ${USGS_CAPS.staleAfterHours} h are flagged stale, not discarded. Nothing is interpolated.`,
      },
    };

    return {
      ok: true,
      data,
      meta: baseMeta(false, [latestUrl, locationsUrl]),
      warnings,
    } satisfies SourceResult<UsgsWaterResult>;
  });

  if (!cachedResult.value.ok) clearSourceCache(cacheKey);

  const result = { ...cachedResult.value } as SourceResult<UsgsWaterResult>;
  result.meta = { ...result.meta, cached: cachedResult.cached, durationMs: Date.now() - startedAt, fetchedAt: cachedResult.cached ? result.meta.fetchedAt : fetchedAt };
  return result;
}
