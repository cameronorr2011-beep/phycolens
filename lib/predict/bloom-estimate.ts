/**
 * A bloom probability estimate for a clicked water point.
 *
 * The rule this file exists for: a grey scene is no data or cloud, not clean
 * water. So every water click gets a probability, a confidence level, a
 * severity word and one plain sentence that says why the confidence is low.
 *
 * The estimate is always labelled an estimate. It is built from the best
 * evidence that exists, in this order:
 *
 *   1. a measured NDCI from the newest clear Sentinel-2 scene (high weight),
 *   2. a chlorophyll-a value from the NOAA CoastWatch ocean grid (medium),
 *   3. season and water temperature only (low).
 *
 * Severity uses the app's existing NDCI cut points: none < 0.05, watch
 * 0.05–0.15, bloom 0.15–0.3, strong >= 0.3. When the evidence is chlorophyll
 * or season, the probability is converted to an equivalent NDCI for the
 * severity word, and the panel says the severity is estimated.
 *
 * No value here is a toxin measurement and none of it is a forecast.
 */

export type BloomSeverity = "none" | "watch" | "bloom" | "strong";
export type BloomConfidence = "high" | "medium" | "low";
export type BloomBasis = "ndci" | "chlorophyll" | "season-temperature";

export interface BloomEstimateInput {
  /** NDCI from the newest clear scene, or null. */
  ndci: number | null;
  sceneDate: string | null;
  sceneAgeDays: number | null;
  cloudPct: number | null;
  /** The bloom reader's status: measured, no-scene, no-water-pixels, incomplete, timeout. */
  status: string;
  /** NOAA CoastWatch chlorophyll-a at the point, mg/m³, or null. */
  chlorophyll: number | null;
  chlorophyllDate: string | null;
  /** Water temperature if the marine grid has it, otherwise the air proxy. */
  temperatureC: number | null;
  temperatureIsProxy: boolean;
  /** Calendar month at the point, 1–12. */
  month: number;
  /** True when the water is likely ice-covered by the air-temperature rule. */
  iceLikely: boolean;
}

export interface BloomEstimate {
  probabilityPct: number;
  confidence: BloomConfidence;
  severity: BloomSeverity;
  /** The evidence the probability rests on. */
  basis: BloomBasis;
  /** Always true: the probability is an estimate, never a measurement. */
  estimate: true;
  /** One plain sentence, mainly about why confidence is not high. */
  reason: string;
  /** Evidence fields for the panel and the words writer. */
  evidence: {
    ndci: number | null;
    sceneDate: string | null;
    cloudPct: number | null;
    chlorophyllMgM3: number | null;
    chlorophyllDate: string | null;
    temperatureC: number | null;
    temperatureIsProxy: boolean;
  };
}

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Logistic curve. `x` is the evidence value, `mid` the 50% point. */
function logistic(x: number, mid: number, scale: number): number {
  return 1 / (1 + Math.exp(-(x - mid) / scale));
}

/** Convert a probability 0..1 to an NDCI-equivalent, for the severity word. */
export function ndciForProbability(probability: number): number {
  const p = clamp(probability, 0.02, 0.98);
  return 0.1 + 0.09 * Math.log(p / (1 - p));
}

/** The four severity words, from the app's existing NDCI cut points. */
export function severityForNdci(ndci: number | null): BloomSeverity {
  if (ndci == null || ndci < 0.05) return "none";
  if (ndci < 0.15) return "watch";
  if (ndci < 0.3) return "bloom";
  return "strong";
}

/**
 * A cold-water boost, not a gate. Cold water is not sterile: Chlamydomonas,
 * Chlorella, Scenedesmus and polar diatoms grow in it. The curve only lowers
 * confidence in the optical scene, never the probability to zero.
 */
function coldWaterSupport(temperatureC: number | null): number {
  if (temperatureC == null) return 0.5;
  if (temperatureC <= -2) return 0.5;
  if (temperatureC < 4) return 0.62;
  if (temperatureC < 10) return 0.78;
  if (temperatureC <= 28) return 1;
  if (temperatureC <= 35) return 0.8;
  return 0.6;
}

/** A modest seasonal term from the month, for when no scene exists. */
function seasonalSupport(month: number): number {
  // Spring and autumn turnover are the common bloom windows in temperate
  // water; tropical water has no strong seasonal term here.
  if (month >= 3 && month <= 5) return 1;
  if (month >= 9 && month <= 11) return 0.95;
  if (month === 2 || month === 6 || month === 8 || month === 12) return 0.8;
  return 0.7;
}

export function estimateBloom(input: BloomEstimateInput): BloomEstimate {
  const temperature = input.temperatureC;
  const support = Math.min(seasonalSupport(input.month), coldWaterSupport(temperature));

  let probability: number;
  let basis: BloomBasis;
  let confidence: BloomConfidence;

  if (input.ndci != null) {
    probability = logistic(input.ndci, 0.1, 0.09);
    basis = "ndci";
    const age = input.sceneAgeDays;
    confidence = age != null && age <= 7 ? "high" : age != null && age <= 14 ? "medium" : "low";
  } else if (input.chlorophyll != null) {
    // A chlorophyll value above about 4 mg/m³ is the middle of the estimate.
    probability = logistic(Math.log(Math.max(0.01, input.chlorophyll)), Math.log(4), 0.9);
    basis = "chlorophyll";
    const date = input.chlorophyllDate ? Date.parse(`${input.chlorophyllDate}T00:00:00Z`) : Number.NaN;
    const ageDays = Number.isFinite(date) ? Math.max(0, Math.floor((Date.now() - date) / 86_400_000)) : null;
    confidence = ageDays != null && ageDays <= 10 ? "medium" : "low";
  } else {
    probability = 0.18 + 0.22 * support;
    basis = "season-temperature";
    confidence = "low";
  }

  // Cold water and ice lower confidence, not the estimate itself. The
  // probability keeps a floor so "cold" can never become "no algae".
  if (input.iceLikely) probability = Math.max(probability, 0.12);
  probability = clamp(probability, 0.05, 0.97);

  const severity = severityForNdci(ndciForProbability(probability));

  let reason: string;
  if (input.iceLikely && input.ndci == null) {
    reason =
      "The water is probably ice-covered or near freezing, and an optical image cannot see algae through ice; the estimate uses the last water colour, chlorophyll and season instead.";
  } else if (input.status === "incomplete" || input.status === "timeout") {
    reason =
      "The newest image was incomplete or did not answer, so the estimate uses the last usable water colour, chlorophyll and season instead of one clear scene.";
  } else if (input.status === "no-scene") {
    reason =
      input.sceneDate
        ? `No clear image in the last 20 days; the last clear scene was ${input.sceneDate}. Clouds or a long polar night can hide the water. The estimate uses the last clear scene, chlorophyll and season.`
        : "No clear image in the last 20 days; clouds or a long polar night can hide the water. The estimate uses chlorophyll and season instead.";
  } else if (input.status === "no-water-pixels") {
    reason =
      "The newest image had no open-water pixels, because of ice, shoreline or cloud. The estimate uses the last usable water colour, chlorophyll and season.";
  } else if (basis === "ndci" && confidence === "high") {
    reason = `The newest clear scene${input.sceneDate ? ` on ${input.sceneDate}` : ""}${input.cloudPct != null ? ` has ${input.cloudPct}% cloud` : ""}; that is the strongest evidence available here. The probability is still an estimate from an optical index, not a cell count.`;
  } else if (basis === "ndci" && confidence !== "high") {
    reason = `The newest clear scene is ${input.sceneAgeDays ?? "several"} days old, so the estimate is less certain than a scene from this week.`;
  } else if (basis === "chlorophyll") {
    reason = "No clear scene gave a pixel value, so the estimate uses the ocean chlorophyll grid, which is coarser and can miss a small bloom.";
  } else if (input.cloudPct != null && input.cloudPct > 50) {
    reason = `The last scene was ${input.cloudPct}% cloud, so the estimate uses chlorophyll and season instead of a clear pixel.`;
  } else {
    reason = "No recent clear scene and no chlorophyll cell were available, so the estimate uses season and water temperature only. Grey means no data or cloud, not clean water.";
  }

  return {
    probabilityPct: Math.round(probability * 100),
    confidence,
    severity,
    basis,
    estimate: true,
    reason,
    evidence: {
      ndci: input.ndci == null ? null : round(input.ndci, 3),
      sceneDate: input.sceneDate,
      cloudPct: input.cloudPct,
      chlorophyllMgM3: input.chlorophyll == null ? null : round(input.chlorophyll, 2),
      chlorophyllDate: input.chlorophyllDate,
      temperatureC: temperature == null ? null : round(temperature, 1),
      temperatureIsProxy: input.temperatureIsProxy,
    },
  };
}
