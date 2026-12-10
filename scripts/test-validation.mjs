#!/usr/bin/env node
/**
 * Predictive validation and weight-sensitivity tests. No network call is made.
 *
 *  1. The split is by place: every fifth cluster and one whole coastline, with
 *     the held-out records removed from the training set.
 *  2. The no-record places are scored with the real model, not assumed to be 0.
 *  3. The held-out hit rates, AUCs and within-split AUC are pinned, and the
 *     numbers printed on /methodology match a fresh run.
 *  4. The weight table is recomputed from lib/scoring.ts, the published column
 *     equals the app's own score, and the biggest move is pinned at 0.3.
 *  5. The methodology section says what was held out, what it does not prove,
 *     and how sensitive the weights are.
 *
 *   node --import ./scripts/lib/ts-load.mjs scripts/test-validation.mjs
 */
import { readFileSync } from "node:fs";
import { assess } from "../lib/scoring.ts";
import { occurrenceEvidenceSubscore } from "../lib/occurrence-quality.ts";
import {
  APP_NULL_MAX_OCCURRENCE,
  APP_NULL_MEDIAN_OCCURRENCE,
  APP_NULL_NONZERO,
  HOLDOUTS,
  NULL_PLACES,
  SENSITIVITY_MAX_MOVE,
  SENSITIVITY_ROWS,
  SENSITIVITY_SCENARIOS,
  VALIDATION_GRID_DEG,
  VALIDATION_RADIUS_KM,
  VALIDATION_REFERENCE_YEAR,
} from "../lib/validation-summary.ts";
import {
  COASTLINE,
  SENSITIVITY_POINTS,
  WEIGHT_SCENARIOS,
  appFinderAtNulls,
  auc,
  clusterSplits,
  fixedSnapshot,
  headline,
  loadIndex,
  nullPlaces,
  ranksFor,
  scenarioWeights,
  scoreHoldout,
  sensitivityTable,
  summarise,
} from "./lib/validation-core.mjs";

let pass = 0;
let fail = 0;

function check(name, cond, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
const SCENARIO_ORDER = ["published", "strain40", "strain30", "location70", "nutrientOff"];

console.log("PhycoLens predictive-validation test\n");

// ---------------------------------------------------------------------------
// 1. The split is by place
// ---------------------------------------------------------------------------
const index = loadIndex();
const splits = clusterSplits(index.clusters);
const everyFifth = new Set(splits.everyFifth);

check("the shipped index holds 476 places", index.clusters.length === 476, `${index.clusters.length}`);
check("the cleaner keeps 1,593 records", index.cleaned.length === 1593, `${index.cleaned.length}`);
check(
  "every fifth place is held out",
  splits.everyFifth.length === 96 && splits.everyFifth.every((i) => i % 5 === 0),
  `${splits.everyFifth.length} places`,
);
check(
  "the coastline split is a whole box of places",
  splits.coastline.length === 9 &&
    splits.coastline.every((i) => {
      const c = index.clusters[i];
      return c.lat >= COASTLINE.latMin && c.lat <= COASTLINE.latMax && c.lon >= COASTLINE.lonMin && c.lon <= COASTLINE.lonMax;
    }),
  `${splits.coastline.length} places`,
);

const heldFifth = scoreHoldout(index, splits.everyFifth);
const heldCoast = scoreHoldout(index, splits.coastline);
const fifthTotal = heldFifth.reduce((sum, h) => sum + h.ownCleanedRecords, 0);
const coastTotal = heldCoast.reduce((sum, h) => sum + h.ownCleanedRecords, 0);

check("361 records leave the training set with the fifth split", fifthTotal === 361, `${fifthTotal}`);
check("45 records leave with the coastline split", coastTotal === 45, `${coastTotal}`);
check(
  "the training set is the rest of the harvest",
  index.cleaned.length - fifthTotal === 1232,
  `${1232} training records`,
);
check(
  "no held-out place keeps a record in the training set",
  index.owner.filter((owner) => everyFifth.has(owner)).length === 361,
  "ownership is removed with the place",
);

// ---------------------------------------------------------------------------
// 2. Places with no records
// ---------------------------------------------------------------------------
const nulls = nullPlaces(index);
check("the no-record set is the pinned size", nulls.length === NULL_PLACES, `${nulls.length}`);
check("every no-record place scores exactly 0", nulls.every((n) => n.score === 0), `${nulls.filter((n) => n.score !== 0).length} non-zero`);
check("the no-record grid is 2.5°", VALIDATION_GRID_DEG === 2.5, `${VALIDATION_GRID_DEG}`);
check("one place and one window are tracked at 55 km", VALIDATION_RADIUS_KM === 55, `${VALIDATION_RADIUS_KM}`);

// The app's finder is not the place-window rule. It reads the nearest recorded
// place up to 300 km away, so these points are mostly not zero in the app. The
// page prints these counts; recompute them so the caveat cannot drift.
const finder = appFinderAtNulls(index, nulls);
check(
  "the finder is nonzero at the pinned number of no-record points",
  finder.nonzero === APP_NULL_NONZERO && finder.places === NULL_PLACES,
  `${finder.nonzero} of ${finder.places}`,
);
check("the finder's median non-zero term there is pinned", finder.median === APP_NULL_MEDIAN_OCCURRENCE, `${finder.median}/10`);
check("the finder's largest non-zero term there is pinned", finder.max === APP_NULL_MAX_OCCURRENCE, `${finder.max}/10`);

/** The model gives 0 when its window is empty: that is why the comparison is a hit rate. */
check(
  "an empty window gives a zero subscore",
  occurrenceEvidenceSubscore({ records: 0, datasets: 0, latestYear: null, distanceKm: 0, effortFactor: 0 }) === 0 &&
    nulls.every((n) => n.score === 0),
  "no-record places all score 0",
);

// ---------------------------------------------------------------------------
// 3. The validation numbers, pinned
// ---------------------------------------------------------------------------
const fifth = summarise("every fifth cluster", heldFifth, nulls);
const coast = summarise(COASTLINE.name, heldCoast, nulls);

console.log(
  `\n  Every fifth place: ${fifth.nonzeroPlaces} of ${fifth.scenes} above 0, ` +
    `hit rate ${(fifth.hitRate * 100).toFixed(1)}%, AUC ${fifth.aucAgainstNull?.toFixed(3)}, ` +
    `within-split AUC ${fifth.aucAboveMedian?.toFixed(3)} (${fifth.heldOutRecords} records held out)\n` +
    `  Pacific coast: ${coast.nonzeroPlaces} of ${coast.scenes} above 0, ` +
    `AUC ${coast.aucAgainstNull?.toFixed(3)} (${coast.heldOutRecords} records held out)\n`,
);

check("the fifth split is 96 places and 361 records", HOLDOUTS[0].places === 96 && HOLDOUTS[0].recordsRemoved === 361);
check("32 of 96 held-out places still score above 0", fifth.nonzeroPlaces === 32 && HOLDOUTS[0].aboveZero === 32, `${fifth.nonzeroPlaces}`);
check("the ranked hit rate is 33.3%", round(fifth.hitRate * 100, 1) === 33.3 && HOLDOUTS[0].hitRatePct === 33.3, `${round(fifth.hitRate * 100, 1)}%`);
check("the AUC against no-record places is 0.667", round(fifth.aucAgainstNull, 3) === 0.667 && HOLDOUTS[0].auc === 0.67, `${round(fifth.aucAgainstNull, 3)}`);
check(
  "the AUC is fixed by the hit rate, not independent",
  round(fifth.aucAgainstNull, 6) === round(0.5 + 0.5 * fifth.hitRate, 6),
  "0.5 + half the hit rate",
);
check(
  "the within-split AUC is 0.66",
  round(fifth.aucAboveMedian, 2) === 0.66,
  `${round(fifth.aucAboveMedian, 3)} over 29 above / 67 at or below the median of 2`,
);
check(
  "the within-split numbers match the run",
  HOLDOUTS[0].withinSplit.auc === round(fifth.aucAboveMedian, 2) &&
    HOLDOUTS[0].withinSplit.aboveMedian === 29 &&
    HOLDOUTS[0].withinSplit.atOrBelow === 67 &&
    HOLDOUTS[0].withinSplit.medianRecords === fifth.medianOwnRecords,
);
check("the coastline split is 9 places and 45 records", HOLDOUTS[1].places === 9 && HOLDOUTS[1].recordsRemoved === 45);
check("the coastline places all score 0", coast.nonzeroPlaces === 0 && HOLDOUTS[1].aboveZero === 0, `${coast.nonzeroPlaces} of ${coast.scenes}`);
check("the coastline AUC is 0.50", coast.aucAgainstNull === 0.5 && HOLDOUTS[1].auc === 0.5, `${coast.aucAgainstNull}`);
check("the summary holds exactly two holdouts", HOLDOUTS.length === 2);
check("the reference year is pinned to the harvest", VALIDATION_REFERENCE_YEAR === 2026, `${VALIDATION_REFERENCE_YEAR}`);
check("the AUC counts ties as half a win", auc([1, 1], [0, 0]) === 1 && auc([0, 0], [0, 0]) === 0.5, "1 and 0.5");

// ---------------------------------------------------------------------------
// 4. Weight sensitivity
// ---------------------------------------------------------------------------
const table = sensitivityTable();
console.log(
  "  Sensitivity (55/45, 40/60, 30/70, 70/30, nutrients 8→3):\n" +
    table.map((row) => `    ${row.name.padEnd(16)} ${SCENARIO_ORDER.map((k) => row.scores[k].toFixed(1)).join("  ")}`).join("\n") +
    "\n",
);

check("five known points are scored", table.length === 5 && SENSITIVITY_POINTS.length === 5);
check("five scenarios are scored", WEIGHT_SCENARIOS.length === 5 && SENSITIVITY_SCENARIOS.length === 5);
check("the summary holds one row per point", SENSITIVITY_ROWS.length === 5 && SENSITIVITY_ROWS.every((row) => row.scores.length === 5));

let worstMove = 0;
for (const row of table) {
  for (const scenario of WEIGHT_SCENARIOS) {
    worstMove = Math.max(worstMove, Math.abs(row.scores[scenario.key] - row.scores.published));
  }
}
check("no point moves more than 0.3 points", round(worstMove, 1) === SENSITIVITY_MAX_MOVE, `${round(worstMove, 1)} points`);
check(
  "Espírito Santo shows the largest move",
  round(Math.max(...table.map((r) => Math.max(...Object.values(r.scores)) - r.scores.published)), 1) === 0.3 &&
    table.find((r) => r.key === "espirito").scores.strain30 === 5.0,
  "4.7 → 5.0",
);

for (let i = 0; i < table.length; i += 1) {
  const row = table[i];
  const point = SENSITIVITY_POINTS[i];
  const printed = SENSITIVITY_ROWS[i];
  const assessment = assess({
    lat: point.lat,
    lon: point.lon,
    env: fixedSnapshot(point.lat, point.lon),
    elevationM: null,
    par: null,
    nowYear: VALIDATION_REFERENCE_YEAR,
  });
  const subs = [...assessment.location.parts, ...assessment.strain.parts].map((p) => p.contribution / p.weight);

  check(
    `the published score for ${row.name} is the app's own score`,
    row.scores.published === assessment.score,
    `${row.scores.published} vs ${assessment.score}`,
  );
  check(
    `the published weights reproduce the app's score for ${row.name}`,
    headline(subs, scenarioWeights(55, 45, 8)) === assessment.score,
    `${headline(subs, scenarioWeights(55, 45, 8))}`,
  );
  check(
    `the summary row for ${row.name} matches the run`,
    printed.place.startsWith(point.name) && SCENARIO_ORDER.every((key, j) => printed.scores[j] === row.scores[key]),
    printed.scores.join(" / "),
  );
}

// Every scenario keeps the total at 100 points, and the nutrient cut keeps the
// environmental lane at 55 by scaling the other terms.
for (const scenario of WEIGHT_SCENARIOS) {
  const weights = scenarioWeights(scenario.location, scenario.strain, scenario.nutrientWeight);
  const locationLane = weights.slice(0, 6).reduce((a, b) => a + b, 0);
  check(
    `${scenario.label} still totals 100 points`,
    round(weights.reduce((a, b) => a + b, 0), 6) === 100 && round(locationLane, 6) === scenario.location,
    `environmental lane ${round(locationLane, 4)}`,
  );
}

// The order is not fixed. These lines are the reason /methodology says so.
check("Tahoe leads the Pacific at the published weights", ranksFor(table, "published").indexOf("tahoe") < ranksFor(table, "published").indexOf("pacific"));
check(
  "Tahoe and the Pacific tie at 30 / 70 and at 70 / 30",
  table.find((r) => r.key === "tahoe").scores.strain30 === table.find((r) => r.key === "pacific").scores.strain30 &&
    table.find((r) => r.key === "tahoe").scores.location70 === table.find((r) => r.key === "pacific").scores.location70,
);
check(
  "Erie and the Salton Sea tie at the published weights",
  table.find((r) => r.key === "erie").scores.published === table.find((r) => r.key === "salton").scores.published,
);
check("the Salton Sea leads Erie when habitat is weighted 70", ranksFor(table, "location70").indexOf("salton") < ranksFor(table, "location70").indexOf("erie"));

// ---------------------------------------------------------------------------
// 5. The methodology says all of this, and no more
// ---------------------------------------------------------------------------
const method = read("../app/methodology/page.tsx");
check("methodology has the new section", /Has the index been tested on places it did not see\?/.test(method));
check("methodology says it is a first, small test", /first, small test/.test(method));
check("methodology names both holdouts", /every fifth place/i.test(method) && /Pacific coast of North America/.test(method));
check(
  "methodology prints the numbers from the run",
  /HOLDOUTS\.map/.test(method) &&
    /holdout\.hitRatePct/.test(method) &&
    /holdout\.auc\.toFixed\(2\)/.test(method) &&
    /NULL_PLACES\.toLocaleString\(\)/.test(method),
);
check("methodology lists the scenarios", /SENSITIVITY_SCENARIOS/.test(method) && /SENSITIVITY_ROWS\.map/.test(method));
check("methodology prints the largest move", /SENSITIVITY_MAX_MOVE\.toFixed\(1\)/.test(method));
check("methodology states the AUC is fixed by the hit rate", /0\.5 \+ half of it/.test(method));
check(
  "methodology names the finder difference and its counts",
  /A finder click with no site instead reads the nearest recorded place up to 300 km away/.test(method) &&
    /APP_NULL_NONZERO/.test(method) &&
    /APP_NULL_MAX_OCCURRENCE/.test(method),
);
check("methodology says what it does not prove", /What this does not prove/.test(method));
check("methodology says a blank place is not a surveyed absence", /not a surveyed absence/.test(method));
check("methodology says the coast is too small", /too few for a confident number/.test(method));
check("methodology carries the weight table", /Weight sensitivity/.test(method) && /nutrient proxy/.test(method));
check("methodology says differences under 0.3 are not meaningful", /below about 0\.3 points are not\s+meaningful/.test(method));
check("methodology does not claim accuracy", !/predictive accuracy|accuracy of the index|has been validated/i.test(method));
check(
  "the old sections keep their order",
  /6\. Risk, corrosion/.test(method) &&
    /7\. Genus niche priors/.test(method) &&
    /8\. Limits you should assume/.test(method) &&
    /9\. Live cameras/.test(method) &&
    /10\. Optional model narrative/.test(method),
);
check("the page reads the summary instead of hard-coded numbers", /from "@\/lib\/validation-summary"/.test(method));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
