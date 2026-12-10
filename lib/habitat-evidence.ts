/**
 * PER-HABITAT EVIDENCE: one function that asks all three live sources and
 * reports what actually came back.
 *
 * It exists so the UI has a single call to make. It does not produce a habitat
 * score, and it does not fill gaps: every value it returns is one a source
 * actually measured, with that source's name and observation time attached.
 * Sources that failed, returned nothing, or are not available here are listed as
 * missing with the reason.
 *
 * CONFIDENCE — deliberately simple and published:
 *   GBIF occurrence records .... 40   (10 when GBIF answered with zero usable
 *                                      records after cleaning: weak negative
 *                                      evidence, not absence)
 *   The GBIF half reads the cleaned record list from lib/occurrence-quality.ts:
 *   duplicate taxon-cell-day rows, genus-or-higher identifications and records
 *   with coordinate problems are removed first, and the cleaning totals are
 *   printed beside the value.
 *   USGS water measurements .... 35   (only when at least one value came back)
 *   Sentinel-2 window indices ... 25   (only when the window had usable pixels)
 *   Sum of the sources that produced values, so 3 real sources = 100 and a
 *   failed source contributes nothing. It is a count of usable evidence, not a
 *   probability and not a judgement about the habitat.
 */

import { bboxAround, bboxSizeKm, isIsoDay, isoDay, sourceError } from "./sources";
import type { BBox, SourceError, SourceKey, SourceResult } from "./sources";
import { fetchGbifOccurrences } from "./gbif-live";
import type { GbifAreaResult } from "./gbif-live";
import { cleanOccurrences } from "./occurrence-quality";
import { fetchUsgsWater } from "./usgs-water";
import type { UsgsWaterResult } from "./usgs-water";
import { fetchSentinelArea } from "./sentinel2";
import type { SentinelAreaData } from "./sentinel2";

export const HABITAT_CONFIDENCE_WEIGHTS = [
  { source: "gbif" as const, weight: 40 },
  { source: "usgs" as const, weight: 35 },
  { source: "sentinel2" as const, weight: 25 },
];

/** Half-width of the box derived from a bare point when no bbox is supplied. */
export const DERIVED_BBOX_HALF_SPAN_DEG = 0.05;

export interface EvidenceValue {
  key: string;
  label: string;
  value: number;
  unit: string;
  source: SourceKey;
  sourceLabel: string;
  /** ISO timestamp of the observation, when the source gives one. */
  observedAt: string | null;
  kind: "measured";
  detail: string;
}

export interface SourceOutcome {
  source: SourceKey;
  label: string;
  status: "data" | "answered_no_data" | "failed";
  summary: string;
  fetchedAt: string | null;
  cached: boolean;
  error: SourceError | null;
}

export interface HabitatConfidencePart {
  source: SourceKey;
  weight: number;
  credit: number;
  reason: string;
}

export interface HabitatEvidence {
  ok: true;
  location: {
    lat: number;
    lon: number;
    bbox: BBox;
    bboxKm: { widthKm: number; heightKm: number };
    bboxSource: string;
    searchedAt: string;
  };
  dateRange: { from: string; to: string } | null;
  sources: {
    occurrences: SourceResult<GbifAreaResult>;
    water: SourceResult<UsgsWaterResult>;
    sentinel2: SourceResult<SentinelAreaData>;
  };
  outcomes: SourceOutcome[];
  answered: SourceKey[];
  missing: { source: SourceKey; reason: string }[];
  values: EvidenceValue[];
  confidence: {
    score: number;
    maxScore: number;
    sourcesWithValues: number;
    sourcesAnswered: number;
    parts: HabitatConfidencePart[];
    basis: string;
    capNote: string;
  };
  caps: { source: SourceKey; note: string }[];
  caveats: string[];
}

export type HabitatEvidenceResult = HabitatEvidence | { ok: false; error: SourceError };

export interface HabitatInput {
  lat: number;
  lon: number;
  /** Defaults to a ±0.05° box around the point, and the result says so. */
  bbox?: BBox | null;
  /** USGS search radius, km. */
  radiusKm?: number;
  /** Sentinel-2 date range, YYYY-MM-DD; defaults to the last 90 days. */
  from?: string | null;
  to?: string | null;
  maxCloudPct?: number;
  maxRecords?: number;
}

export async function assessHabitat(input: HabitatInput): Promise<HabitatEvidenceResult> {
  const { lat, lon } = input;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return { ok: false, error: sourceError("gbif", "invalid_input", "Provide a numeric latitude within ±85 and longitude within ±180.") };
  }

  const derived = !input.bbox;
  const bbox = input.bbox ?? bboxAround(lat, lon, DERIVED_BBOX_HALF_SPAN_DEG);
  const bboxKm = bboxSizeKm(bbox);
  const searchedAt = new Date().toISOString();
  const from = isIsoDay(input.from) ? input.from : null;
  const to = isIsoDay(input.to) ? input.to : null;

  const [occurrences, water, sentinel2] = await Promise.all([
    fetchGbifOccurrences({ bbox, maxRecords: input.maxRecords }),
    fetchUsgsWater({ lat, lon, radiusKm: input.radiusKm }),
    fetchSentinelArea({ bbox, from, to, maxCloudPct: input.maxCloudPct }),
  ]);

  // ---- cleaning -----------------------------------------------------------
  // One shared pass over the records GBIF returned. A row that repeats a taxon
  // in the same cell on the same day, names only a genus, or carries a
  // coordinate problem is not counted as evidence here.
  const cleanedOccurrences = occurrences.ok
    ? cleanOccurrences(
        occurrences.data.records.map((record) => ({
          src: "GBIF",
          genus: record.genus ?? record.targetKey,
          taxonRank: record.taxonRank,
          scientificName: record.scientificName,
          lat: record.lat,
          lon: record.lon,
          eventDate: record.eventDate,
          year: record.year,
          datasetKey: record.datasetKey,
          issues: record.issues,
        })),
      )
    : null;
  const cleanCount = cleanedOccurrences?.records.length ?? 0;
  const cleaningNote = cleanedOccurrences
    ? `${cleanedOccurrences.report.kept} of ${cleanedOccurrences.report.input} records kept after cleaning ` +
      `(${cleanedOccurrences.report.dropped.coordinate} coordinate problems, ${cleanedOccurrences.report.dropped.coarseRank} genus-or-higher, ` +
      `${cleanedOccurrences.report.dropped.duplicate} duplicates in ${cleanedOccurrences.report.duplicateGroups} taxon-cell-day groups).`
    : null;

  // ---- outcomes ----------------------------------------------------------
  const outcomes: SourceOutcome[] = [];

  outcomes.push(
    occurrences.ok
      ? {
          source: "gbif",
          label: occurrences.meta.label,
          status: cleanCount > 0 ? "data" : "answered_no_data",
          summary:
            cleanCount > 0
              ? `${cleanCount} usable occurrence record(s) of the target genera after cleaning, from ${occurrences.data.datasetCount} dataset(s)${occurrences.data.latestYear ? `, most recent ${occurrences.data.latestYear}` : ""}. ${cleaningNote}`
              : occurrences.data.records.length > 0
                ? `GBIF returned ${occurrences.data.records.length} record(s), but none survived cleaning. ${cleaningNote} That is not evidence of the habitat.`
                : `GBIF matched 0 target-genus records inside the searched box${occurrences.data.skippedTaxa.length ? ` (${occurrences.data.skippedTaxa.length} name(s) not queried, see the result)` : ""}.`,
          fetchedAt: occurrences.meta.fetchedAt,
          cached: occurrences.meta.cached,
          error: null,
        }
      : {
          source: "gbif",
          label: occurrences.meta.label,
          status: "failed",
          summary: occurrences.error.message,
          fetchedAt: occurrences.meta.fetchedAt,
          cached: occurrences.meta.cached,
          error: occurrences.error,
        },
  );

  outcomes.push(
    water.ok
      ? {
          source: "usgs",
          label: water.meta.label,
          status: water.data.measurements.length > 0 ? "data" : "answered_no_data",
          summary: water.data.message,
          fetchedAt: water.meta.fetchedAt,
          cached: water.meta.cached,
          error: null,
        }
      : {
          source: "usgs",
          label: water.meta.label,
          status: "failed",
          summary: water.error.message,
          fetchedAt: water.meta.fetchedAt,
          cached: water.meta.cached,
          error: water.error,
        },
  );

  outcomes.push(
    sentinel2.ok
      ? {
          source: "sentinel2",
          label: sentinel2.meta.label,
          status: sentinel2.data.status === "scene" && sentinel2.data.pixels.valid > 0 ? "data" : "answered_no_data",
          summary:
            sentinel2.data.status === "scene"
              ? `Scene ${sentinel2.data.scene.id} (${sentinel2.data.scene.date}, ${sentinel2.data.scene.cloudPct ?? "?"}% cloud): ${sentinel2.data.pixels.valid} valid px, ${sentinel2.data.pixels.waterPctOfValid}% water, ${sentinel2.data.pixels.bloomPctOfWater}% of water above the NDCI threshold.`
              : sentinel2.data.message,
          fetchedAt: sentinel2.meta.fetchedAt,
          cached: sentinel2.meta.cached,
          error: null,
        }
      : {
          source: "sentinel2",
          label: sentinel2.meta.label,
          status: "failed",
          summary: sentinel2.error.message,
          fetchedAt: sentinel2.meta.fetchedAt,
          cached: sentinel2.meta.cached,
          error: sentinel2.error,
        },
  );

  const answered = outcomes.filter((o) => o.status !== "failed").map((o) => o.source);
  const missing = outcomes
    .filter((o) => o.status !== "data")
    .map((o) => ({ source: o.source, reason: o.status === "failed" ? (o.error?.message ?? o.summary) : o.summary }));

  // ---- values (only what a source actually returned) ----------------------
  const values: EvidenceValue[] = [];

  if (occurrences.ok) {
    const data = occurrences.data;
    values.push({
      key: "gbif.occurrenceRecords",
      label: "Target-genus occurrence records in the box, after cleaning",
      value: cleanCount,
      unit: "records",
      source: "gbif",
      sourceLabel: occurrences.meta.label,
      observedAt: null,
      kind: "measured",
      detail: `${cleaningNote} ${data.matchedTotal} matched by GBIF; ${data.datasetCount} distinct dataset(s); ${data.capped ? data.cap.note : "complete for the searched box"}`,
    });
    if (data.latestYear != null) {
      values.push({
        key: "gbif.latestRecordYear",
        label: "Most recent occurrence record",
        value: data.latestYear,
        unit: "year",
        source: "gbif",
        sourceLabel: occurrences.meta.label,
        observedAt: null,
        kind: "measured",
        detail: `Earliest record ${data.earliestYear ?? "undated"} in the searched box.`,
      });
    }
  }

  if (water.ok) {
    for (const m of water.data.measurements) {
      values.push({
        key: `usgs.${m.parameterCode}.${m.siteNo}`,
        label: m.parameterName,
        value: m.value,
        unit: m.unit,
        source: "usgs",
        sourceLabel: `${water.meta.label} — gauge ${m.siteNo} (${m.siteName}, ${m.distanceKm} km away)`,
        observedAt: m.observedAt,
        kind: "measured",
        detail: `Parameter code ${m.parameterCode}; NWIS unit ${m.unitCode || m.unit}${m.provisional ? "; provisional" : ""}.`,
      });
    }
  }

  if (sentinel2.ok && sentinel2.data.status === "scene") {
    const data = sentinel2.data;
    const label = `Sentinel-2 scene ${data.scene.id}`;
    values.push({
      key: "sentinel2.waterPct",
      label: "Water pixels (NDWI above threshold)",
      value: data.pixels.waterPctOfValid,
      unit: "% of valid pixels",
      source: "sentinel2",
      sourceLabel: label,
      observedAt: data.scene.datetime,
      kind: "measured",
      detail: `NDWI > ${data.thresholds.waterNdwi} on ${data.pixels.valid} valid px at ${data.window.resolutionM} m.`,
    });
    values.push({
      key: "sentinel2.bloomPctOfWater",
      label: "Bloom signal (NDCI at or above threshold) among water pixels",
      value: data.pixels.bloomPctOfWater,
      unit: "% of water pixels",
      source: "sentinel2",
      sourceLabel: label,
      observedAt: data.scene.datetime,
      kind: "measured",
      detail: `NDCI ≥ ${data.thresholds.bloomNdci}; ${data.pixels.bloom} of ${data.pixels.water} water pixels.`,
    });
    if (data.pixels.meanNdciWater != null) {
      values.push({
        key: "sentinel2.ndciMeanWater",
        label: "Mean NDCI over water",
        value: data.pixels.meanNdciWater,
        unit: "index",
        source: "sentinel2",
        sourceLabel: label,
        observedAt: data.scene.datetime,
        kind: "measured",
        detail: `Max ${data.pixels.maxNdciWater ?? "n/a"} in the window.`,
      });
    }
    if (data.scene.cloudPct != null) {
      values.push({
        key: "sentinel2.sceneCloud",
        label: "Scene cloud cover",
        value: data.scene.cloudPct,
        unit: "%",
        source: "sentinel2",
        sourceLabel: label,
        observedAt: data.scene.datetime,
        kind: "measured",
        detail: `Reported by the STAC item for scene ${data.scene.id}.`,
      });
    }
  }

  // ---- confidence --------------------------------------------------------
  const parts: HabitatConfidencePart[] = [
    {
      source: "gbif",
      weight: 40,
      credit: !occurrences.ok ? 0 : cleanCount > 0 ? 40 : 10,
      reason: !occurrences.ok
        ? "GBIF did not answer, so it contributes nothing."
        : cleanCount > 0
          ? `${cleanCount} usable occurrence record(s) in the searched box after cleaning. ${cleaningNote}`
          : "GBIF answered with no usable target-genus records after cleaning: weak negative evidence, so a tenth of the weight.",
    },
    {
      source: "usgs",
      weight: 35,
      credit: water.ok && water.data.measurements.length > 0 ? 35 : 0,
      reason: !water.ok
        ? "USGS did not answer, so it contributes nothing."
        : water.data.measurements.length > 0
          ? `${water.data.measurements.length} in-situ measurement(s) from ${new Set(water.data.measurements.map((m) => m.siteNo)).size} gauge(s).`
          : water.data.status === "no_gauge"
            ? "No gauge within the search radius: that is an absence of data, not evidence about the water."
            : "A gauge exists nearby but reported none of the four parameters, so there is no value to count.",
    },
    {
      source: "sentinel2",
      weight: 25,
      credit: sentinel2.ok && sentinel2.data.status === "scene" && sentinel2.data.pixels.valid > 0 ? 25 : 0,
      reason: !sentinel2.ok
        ? "Sentinel-2 did not answer, so it contributes nothing."
        : sentinel2.data.status === "scene" && sentinel2.data.pixels.valid > 0
          ? `${sentinel2.data.pixels.valid} valid pixels from scene ${sentinel2.data.scene.id}.`
          : "No usable scene pixels in the date range, so no optical evidence is counted.",
    },
  ];

  const score = parts.reduce((sum, p) => sum + p.credit, 0);
  const sourcesWithValues = parts.filter((p) => p.credit > 0).length;
  const withValues = parts.filter((p) => p.credit > 0).map((p) => p.source);

  const confidence: HabitatEvidence["confidence"] = {
    score,
    maxScore: 100,
    sourcesWithValues,
    sourcesAnswered: answered.length,
    parts,
    basis: `${score}/100 from ${sourcesWithValues} of 3 sources with usable values${withValues.length ? ` (${withValues.join(", ")})` : ""}; ${answered.length} of 3 sources answered at all. Weights: GBIF 40, USGS 35, Sentinel-2 25.`,
    capNote: "This counts usable evidence. It is not a probability, not a habitat-quality score, and it falls to 0 when nothing answered.",
  };

  // ---- caps and caveats --------------------------------------------------
  const caps: { source: SourceKey; note: string }[] = [
    { source: "gbif", note: occurrences.ok ? occurrences.data.cap.note : "GBIF: cap unknown because the query failed." },
    {
      source: "usgs",
      note: water.ok ? water.data.cap.note : "USGS: cap unknown because the query failed.",
    },
    {
      source: "sentinel2",
      note: sentinel2.ok
        ? `At most ${sentinel2.data.cap.maxScenesTried} scenes tried, ${sentinel2.data.cap.maxSamples} px per side, cloud < ${sentinel2.data.query.maxCloudPct}%, date range ≤ ${sentinel2.data.cap.maxDays} days.`
        : "Sentinel-2: cap unknown because the query failed.",
    },
  ];

  const caveats: string[] = [
    "Every value above is copied from a source response with its own timestamp; nothing is interpolated, averaged across sources, or carried over from a nearby point.",
    "A missing value is missing, not zero: fields absent from `values` were not measured here.",
  ];
  if (cleaningNote) {
    caveats.push(
      `Occurrence records are cleaned before they are counted: ${cleaningNote} Cleaning removes repeated taxon-cell-day rows, genus-or-higher identifications and records with coordinate problems, so a scored count can be much lower than the raw response.`,
    );
  }
  if (derived) {
    caveats.push(
      `No bounding box was supplied, so the area searched is a ±${DERIVED_BBOX_HALF_SPAN_DEG}° box (about ${Math.round(bboxKm.widthKm)} × ${Math.round(bboxKm.heightKm)} km) around the point.`,
    );
  }
  if (!water.ok || (water.ok && water.data.status === "no_gauge")) {
    caveats.push("USGS NWIS covers the United States and its territories only; outside that area the water source cannot answer.");
  }
  if (sentinel2.ok && sentinel2.data.status === "scene") {
    caveats.push("NDWI and NDCI are optical indices from a single acquisition, not measured chlorophyll or a validated bloom model.");
  }
  for (const outcome of outcomes) {
    if (outcome.status === "failed" && outcome.error) caveats.push(`${outcome.label} failed (${outcome.error.kind}): ${outcome.error.message}`);
  }
  for (const result of [occurrences, water, sentinel2]) {
    for (const warning of result.warnings) caveats.push(warning);
  }

  return {
    ok: true,
    location: {
      lat,
      lon,
      bbox,
      bboxKm: { widthKm: Math.round(bboxKm.widthKm * 10) / 10, heightKm: Math.round(bboxKm.heightKm * 10) / 10 },
      bboxSource: derived ? `derived ±${DERIVED_BBOX_HALF_SPAN_DEG}° box around the point` : "supplied by the caller",
      searchedAt,
    },
    dateRange: from || to ? { from: from ?? "default (last 90 days)", to: to ?? isoDay(new Date()) } : null,
    sources: { occurrences, water, sentinel2 },
    outcomes,
    answered,
    missing,
    values,
    confidence,
    caps,
    caveats,
  };
}
