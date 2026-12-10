/**
 * RESULTS OF THE FIRST PREDICTIVE TEST, in one place.
 *
 * These numbers are produced by scripts/lib/validation-core.mjs from the
 * committed occurrence data. scripts/test-validation.mjs recomputes every one
 * of them and fails when this file no longer matches. Nothing here is
 * calculated at request time, and nothing here is a claim of accuracy.
 *
 * Read them with the limits printed on /methodology section 5:
 *  - the split is by place, not at random;
 *  - a place with no record is not a surveyed absence;
 *  - every no-record place has an empty 3 × 3 window and scores exactly 0, so
 *    the AUC is fixed by the hit rate (0.5 + half the hit rate), not an
 *    independent measure;
 *  - the run used a fixed offline snapshot, not live weather.
 */

/** Year used for record recency, so the published run can be reproduced. */
export const VALIDATION_REFERENCE_YEAR = 2026;

/** Radius used to assign a record to a place, km. The 3 × 3 cell window is wider. */
export const VALIDATION_RADIUS_KM = 55;

/** Grid spacing of the no-record points, degrees. */
export const VALIDATION_GRID_DEG = 2.5;

/** No-record grid points inside 300 km of a recorded place; all score 0 under the place-window rule. */
export const NULL_PLACES = 1003;

/**
 * The same points scored by the app's finder, which reads the nearest place up
 * to 300 km away instead of the point's own 3 × 3 cell window. This is why the
 * AUC above is a test of the place-window rule, not of a finder click.
 */
export const APP_NULL_NONZERO = 841;
export const APP_NULL_MEDIAN_OCCURRENCE = 0.7;
export const APP_NULL_MAX_OCCURRENCE = 6.6;

export interface HoldoutResult {
  /** What was held out, in plain words. */
  label: string;
  places: number;
  recordsRemoved: number;
  /** Held-out places that still scored above 0. */
  aboveZero: number;
  /** aboveZero ÷ places, as a percentage. */
  hitRatePct: number;
  /** AUC of the held-out places against the no-record places. */
  auc: number;
  /** Mean occurrence-evidence subscore over the held-out places, 0–1. */
  meanSubscore: number;
  /** Within the held-out places only: above-median record count against the rest. */
  withinSplit?: { auc: number; aboveMedian: number; atOrBelow: number; medianRecords: number };
}

export const HOLDOUTS: HoldoutResult[] = [
  {
    label: "Every fifth place in the index",
    places: 96,
    recordsRemoved: 361,
    aboveZero: 32,
    hitRatePct: 33.3,
    auc: 0.67,
    meanSubscore: 0.083,
    withinSplit: { auc: 0.66, aboveMedian: 29, atOrBelow: 67, medianRecords: 2 },
  },
  {
    label: "Pacific coast of North America, 32–49° N, 126–114° W",
    places: 9,
    recordsRemoved: 45,
    aboveZero: 0,
    hitRatePct: 0,
    auc: 0.5,
    meanSubscore: 0,
  },
];

/**
 * Weight-sensitivity table. Column order matches SENSITIVITY_SCENARIOS.
 * Column 0 is the app's own score for the fixed snapshot, so a reader can
 * compare it with the published number beside the map.
 */
export const SENSITIVITY_SCENARIOS = [
  "55 / 45, published",
  "40 / 60",
  "30 / 70",
  "70 / 30",
  "nutrient proxy 8 → 3",
] as const;

export const SENSITIVITY_ROWS: { place: string; scores: number[] }[] = [
  { place: "Pacific 35.1362, −123.6160", scores: [5.2, 5.3, 5.4, 5.2, 5.4] },
  { place: "Lake Erie 41.7, −83.0", scores: [3.2, 3.1, 3.0, 3.2, 3.3] },
  { place: "Salton Sea 33.33, −115.85", scores: [3.2, 3.1, 3.1, 3.4, 3.4] },
  { place: "Espírito Santo −19.4256, −40.1407", scores: [4.7, 4.9, 5.0, 4.6, 4.8] },
  { place: "Lake Tahoe 39.0885, −120.0504", scores: [5.3, 5.4, 5.4, 5.2, 5.4] },
];

/** Largest single move on the 0–10 scale across every place and scenario. */
export const SENSITIVITY_MAX_MOVE = 0.3;
