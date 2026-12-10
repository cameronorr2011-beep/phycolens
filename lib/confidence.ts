import type { Confidence, ConfidencePart, RatingSummary, SitePayload } from "./types";
import { clamp, round } from "./geo";
import { effortAdjustedValue } from "./occurrence-quality";

/**
 * Documented confidence formulas. Both halves are computed separately and shown
 * separately; `overall` is their weighted combination.
 *
 * MODEL CONFIDENCE — how strong the underlying evidence is (0–100):
 *   records       35  log10(1 + records) / log10(151)
 *   sources       20  min(1, distinctDatasets / 4); for editorial entries the
 *                     number of cited references is used (min(1, refs / 3))
 *   recency       20  1 − (currentYear − latestYear) / 15
 *   resolution    15  1 − (clusterRadiusKm − 1) / 120
 *   measurements  10  min(1, (salinityObservations + temperatureObservations) / 8)
 *   Sites with no occurrence records at all (editorial, community) are capped:
 *   editorial 45, community 30, and the cap is stated on the score.
 *
 * COMMUNITY CONFIDENCE — how much independent human corroboration exists:
 *   volume        60  1 − exp(−distinctRaters / 4)
 *   agreement     40  1 − dispersion, where dispersion = mean absolute deviation
 *                     of plausibility ratings ÷ 2 (max possible on a 1–5 scale).
 *                     With one rater agreement contributes 0.2; with none, 0.
 *   One anonymous rater therefore lands near 21, not near 90.
 *   No raters at all gives 0 community confidence.
 *
 * SAMPLING EFFORT — the record and dataset halves are multiplied by the effort
 * factor from lib/occurrence-quality.ts (0.25–1). A site with no cleaned
 * evidence (`quality` absent) keeps a factor of 1. A well-sampled bay cannot
 * reach high confidence from repeated records of the same taxon in one cell on
 * one day, and a thin sample cannot reach it at all.
 *
 * OVERALL = 0.65 × model + 0.35 × community.
 */
export type ConfidenceInput = Pick<
  SitePayload,
  "kind" | "records" | "datasetCount" | "latestYear" | "radiusKm" | "salinityObs" | "tempObs" | "sources" | "quality"
>;

export function modelConfidence(payload: ConfidenceInput, ratingSummary?: RatingSummary): Confidence {
  const nowYear = new Date().getUTCFullYear();
  const quality = payload.quality ?? null;
  const effortFactor = quality ? clamp(quality.factor) : 1;
  const records = quality ? quality.records : payload.records ?? 0;
  const rawRecords = payload.records ?? 0;
  const datasets = quality ? quality.datasets : payload.datasetCount ?? 0;
  const latest = payload.latestYear ?? null;
  const radius = payload.radiusKm ?? null;
  const salObs = payload.salinityObs ?? 0;
  const tempObs = payload.tempObs ?? 0;

  const recordsValue = effortAdjustedValue(Math.log10(1 + records) / Math.log10(151), effortFactor);
  const isEditorial = payload.kind === "editorial";
  const citedRefs = payload.sources?.length ?? 0;
  const sourcesValue = isEditorial ? clamp(citedRefs / 3) : effortAdjustedValue(datasets / 4, effortFactor);
  const effortNote = quality
    ? `Effort factor ${quality.factor} from ${quality.records} cleaned record${quality.records === 1 ? "" : "s"} in ${quality.cells} cell${quality.cells === 1 ? "" : "s"} across ${quality.datasets} dataset${quality.datasets === 1 ? "" : "s"}; ${Math.max(0, rawRecords - quality.records)} duplicate or unusable record${rawRecords - quality.records === 1 ? "" : "s"} removed.`
    : null;
  const recencyValue = latest ? clamp(1 - Math.max(0, nowYear - latest) / 15) : 0;
  const resolutionValue = radius == null ? 0.9 : clamp(1 - (radius - 1) / 120);
  const measurementValue = clamp((salObs + tempObs) / 8);

  const parts: ConfidencePart[] = [
    {
      key: "records",
      label: "Occurrence records",
      weight: 35,
      value: round(recordsValue, 3),
      contribution: round(35 * recordsValue, 1),
      detail: quality
        ? `${records} cleaned record${records === 1 ? "" : "s"} in the cell window (${effortNote})`
        : `${records} georeferenced record${records === 1 ? "" : "s"} in this cluster`,
    },
    {
      key: "sources",
      label: isEditorial ? "Cited references" : "Distinct datasets",
      weight: 20,
      value: round(sourcesValue, 3),
      contribution: round(20 * sourcesValue, 1),
      detail: isEditorial
        ? `${citedRefs} cited reference${citedRefs === 1 ? "" : "s"} (no occurrence records)`
        : `${datasets} independent dataset${datasets === 1 ? "" : "s"} (GBIF/OBIS collections)` +
          (quality ? `, discounted by effort factor ${quality.factor} (${quality.datasetsPerCell} per occupied cell)` : ""),
    },
    {
      key: "recency",
      label: "Recency",
      weight: 20,
      value: round(recencyValue, 3),
      contribution: round(20 * recencyValue, 1),
      detail: latest ? `most recent record ${latest}` : "no dated records",
    },
    {
      key: "resolution",
      label: "Spatial resolution",
      weight: 15,
      value: round(resolutionValue, 3),
      contribution: round(15 * resolutionValue, 1),
      detail: radius == null ? "named site, no cluster footprint" : `cluster footprint ${radius} km`,
    },
    {
      key: "measurements",
      label: "In-situ measurements",
      weight: 10,
      value: round(measurementValue, 3),
      contribution: round(10 * measurementValue, 1),
      detail: `${salObs} salinity and ${tempObs} temperature observations attached`,
    },
  ];

  const rawModel = parts.reduce((sum, p) => sum + p.contribution, 0);
  const cap = payload.kind === "editorial" ? 45 : payload.kind === "community" ? 30 : 100;
  const model = Math.round(Math.min(rawModel, cap));

  const community = communityConfidence(ratingSummary);
  const capNote =
    cap < 100
      ? `Capped at ${cap}: ${payload.kind === "editorial" ? "editorial entry" : "community-added site"} with no occurrence records.`
      : null;

  return {
    model,
    community: community.score,
    overall: Math.round(0.65 * model + 0.35 * community.score),
    modelParts: parts,
    communityParts: community.parts,
    capNote,
  };
}

export function communityConfidence(summary?: RatingSummary): { score: number; parts: ConfidencePart[] } {
  const raters = summary?.raters ?? 0;
  const dispersion = summary?.dispersion ?? null;
  const volume = raters > 0 ? 1 - Math.exp(-raters / 4) : 0;
  const agreementScore = raters >= 2 && dispersion != null ? clamp(1 - dispersion) : raters === 1 ? 0.2 : 0;

  const parts: ConfidencePart[] = [
    {
      key: "volume",
      label: "Independent raters",
      weight: 60,
      value: round(volume, 3),
      contribution: round(60 * volume, 1),
      detail: `${raters} distinct rater${raters === 1 ? "" : "s"} (deduplicated by hashed client fingerprint)`,
    },
    {
      key: "agreement",
      label: "Rater agreement",
      weight: 40,
      value: round(agreementScore, 3),
      contribution: round(40 * agreementScore, 1),
      detail:
        raters >= 2 && dispersion != null
          ? `dispersion ${round(dispersion, 2)} on a 0–1 scale (mean absolute deviation of plausibility ratings)`
          : raters === 1
            ? "a single rater cannot agree with anyone — scored at 0.2 of this weight"
            : "no raters yet — nothing to corroborate",
    },
  ];

  return { score: Math.round(60 * volume + 40 * agreementScore), parts };
}

/** Aggregates raw rating rows into the summary used by both confidence halves. */
export function summariseRatings(rows: { plausibility: number | null; strain_interest: number | null; rater_key: string }[]): RatingSummary {
  const plaus = rows.map((r) => r.plausibility).filter((v): v is number => typeof v === "number");
  const strain = rows.map((r) => r.strain_interest).filter((v): v is number => typeof v === "number");
  const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
  const plausMean = mean(plaus);
  const dispersion =
    plaus.length >= 2 && plausMean != null
      ? plaus.reduce((s, v) => s + Math.abs(v - plausMean), 0) / plaus.length / 2
      : null;

  return {
    raters: new Set(rows.map((r) => r.rater_key)).size,
    plausibilityMean: plausMean == null ? null : round(plausMean, 2),
    strainMean: (() => {
      const m = mean(strain);
      return m == null ? null : round(m, 2);
    })(),
    agreement: dispersion == null ? null : round(1 - dispersion, 2),
    dispersion: dispersion == null ? null : round(dispersion, 2),
  };
}
