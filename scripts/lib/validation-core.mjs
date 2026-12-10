/**
 * Predictive validation and weight sensitivity, computed from the committed
 * data. Test-only: the app never imports this file.
 *
 *   node --import ./scripts/lib/ts-load.mjs scripts/test-validation.mjs
 *
 * The spatial split is by place, never at random: whole clusters are held out
 * and scored with the records of every other place.
 */
import { readFileSync } from "node:fs";
import { effortAround, occurrenceEvidenceSubscore, cleanOccurrences } from "../../lib/occurrence-quality.ts";
import { LOCATION_WEIGHTS, STRAIN_WEIGHTS, LANE_WEIGHTS, assess } from "../../lib/scoring.ts";
import { VALIDATION_REFERENCE_YEAR } from "../../lib/validation-summary.ts";

/** The year the shipped harvest was built. Passing it keeps the run reproducible. */
export const REFERENCE_YEAR = VALIDATION_REFERENCE_YEAR;

/** Radius of one place, km. Matches the clustering rule and the 3 × 3 window. */
export const PLACE_RADIUS_KM = 55;

/** Pseudo-absence grid spacing, in degrees. */
export const NULL_GRID_DEG = 2.5;

const ROOT = new URL("../../", import.meta.url);

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function loadIndex() {
  const clusters = JSON.parse(readFileSync(new URL("data/occurrence-clusters.json", ROOT), "utf8")).clusters;
  const raw = JSON.parse(readFileSync(new URL("data/gbif-raw-occurrences.json", ROOT), "utf8")).records;
  const cleaned = cleanOccurrences(raw).records;

  // A record belongs to the nearest cluster centre within the same 55 km that
  // the clustering rule used to build the cluster. Removing that place's
  // records therefore hides all of it, not only what sits inside its measured
  // radius. Records further than 55 km from every centre belong to no place and
  // stay in the training set.
  const owner = cleaned.map((record) => {
    let best = -1;
    let bestKm = Infinity;
    for (let i = 0; i < clusters.length; i += 1) {
      const d = haversineKm(record.lat, record.lon, clusters[i].lat, clusters[i].lon);
      if (d < bestKm) {
        bestKm = d;
        best = i;
      }
    }
    return bestKm <= PLACE_RADIUS_KM ? best : -1;
  });

  return { clusters, cleaned, owner };
}

/** Clusters whose centre sits inside the named coastal box. */
export const COASTLINE = { name: "Pacific coast of North America", latMin: 32, latMax: 49, lonMin: -126, lonMax: -114 };

export function clusterSplits(clusters) {
  const everyFifth = clusters.map((_, i) => i).filter((i) => i % 5 === 0);
  const coastline = clusters
    .map((cluster, i) => ({ cluster, i }))
    .filter(
      ({ cluster }) =>
        cluster.lat >= COASTLINE.latMin &&
        cluster.lat <= COASTLINE.latMax &&
        cluster.lon >= COASTLINE.lonMin &&
        cluster.lon <= COASTLINE.lonMax,
    )
    .map(({ i }) => i);
  return { everyFifth, coastline };
}

/**
 * Score each held-out place with the records of the other places only.
 * The query sits at the held-out cluster centre, as the app queries a site.
 */
export function scoreHoldout(index, heldOut) {
  const heldSet = new Set(heldOut);
  const training = index.cleaned.filter((_, i) => !heldSet.has(index.owner[i]));
  return heldOut.map((i) => {
    const cluster = index.clusters[i];
    const effort = effortAround(training, cluster.lat, cluster.lon);
    const window = training.filter(
      (r) => haversineKm(r.lat, r.lon, cluster.lat, cluster.lon) <= PLACE_RADIUS_KM,
    );
    const latestYear = window.reduce((m, r) => (r.year != null && r.year > m ? r.year : m), 0) || null;
    const score = occurrenceEvidenceSubscore({
      records: effort.records,
      datasets: effort.datasets,
      latestYear,
      distanceKm: 0,
      effortFactor: effort.factor,
      nowYear: REFERENCE_YEAR,
    });
    const own = index.cleaned.filter((_, j) => index.owner[j] === i).length;
    return {
      lat: cluster.lat,
      lon: cluster.lon,
      score: Math.round(score * 1000) / 1000,
      recordsInWindow: effort.records,
      datasetsInWindow: effort.datasets,
      effort: effort.factor,
      ownCleanedRecords: own,
    };
  });
}

/**
 * Places with no cleaned record inside their own 3 × 3 window, on a fixed grid,
 * within 300 km of a recorded place. The window is the model's own sampling
 * window, so the score below is computed, not assumed. Coordinates only: no
 * claim is made that these places are water, or that any genus is absent.
 */
export function nullPlaces(index) {
  const latMin = Math.min(...index.clusters.map((c) => c.lat));
  const latMax = Math.max(...index.clusters.map((c) => c.lat));
  const lonMin = Math.min(...index.clusters.map((c) => c.lon));
  const lonMax = Math.max(...index.clusters.map((c) => c.lon));
  const out = [];
  for (let lat = Math.ceil(latMin / NULL_GRID_DEG) * NULL_GRID_DEG; lat <= latMax; lat += NULL_GRID_DEG) {
    for (let lon = Math.ceil(lonMin / NULL_GRID_DEG) * NULL_GRID_DEG; lon <= lonMax; lon += NULL_GRID_DEG) {
      const effort = effortAround(index.cleaned, lat, lon);
      if (effort.records > 0) continue;
      const near = index.clusters.reduce((m, c) => Math.min(m, haversineKm(c.lat, c.lon, lat, lon)), Infinity);
      if (near > 300) continue;
      const score = occurrenceEvidenceSubscore({
        records: effort.records,
        datasets: effort.datasets,
        latestYear: null,
        distanceKm: near,
        effortFactor: effort.factor,
        nowYear: REFERENCE_YEAR,
      });
      out.push({ lat, lon, score: Math.round(score * 1000) / 1000 });
    }
  }
  return out;
}

/** AUC with ties counted as half a win. */
export function auc(positives, negatives) {
  let wins = 0;
  for (const p of positives) {
    for (const n of negatives) {
      if (p > n) wins += 1;
      else if (p === n) wins += 0.5;
    }
  }
  return wins / (positives.length * negatives.length);
}

export function summarise(name, held, nulls) {
  const scores = held.map((h) => h.score);
  const nonzero = scores.filter((s) => s > 0).length;
  const sortedOwn = [...held].sort((a, b) => a.ownCleanedRecords - b.ownCleanedRecords);
  const medianOwn = sortedOwn[Math.floor(sortedOwn.length / 2)].ownCleanedRecords;
  const above = held.filter((h) => h.ownCleanedRecords > medianOwn).map((h) => h.score);
  const atOrBelow = held.filter((h) => h.ownCleanedRecords <= medianOwn).map((h) => h.score);
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  return {
    name,
    scenes: held.length,
    heldOutRecords: held.reduce((s, h) => s + h.ownCleanedRecords, 0),
    nonzeroPlaces: nonzero,
    hitRate: nonzero / held.length,
    meanScore: Math.round(mean * 1000) / 1000,
    medianOwnRecords: medianOwn,
    aucAboveMedian: above.length && atOrBelow.length ? auc(above, atOrBelow) : null,
    aucAgainstNull:
      nulls && nulls.length ? auc(scores, nulls.map((n) => n.score)) : null,
    nullPlaces: nulls ? nulls.length : null,
  };
}

// ---------------------------------------------------------------------------
// Weight sensitivity
// ---------------------------------------------------------------------------

export const SENSITIVITY_POINTS = [
  { key: "pacific", name: "Pacific", lat: 35.1362, lon: -123.616 },
  { key: "erie", name: "Lake Erie", lat: 41.7, lon: -83.0 },
  { key: "salton", name: "Salton Sea", lat: 33.33, lon: -115.85 },
  { key: "espirito", name: "Espírito Santo", lat: -19.4256, lon: -40.1407 },
  { key: "tahoe", name: "Lake Tahoe", lat: 39.0885, lon: -120.0504 },
];

/**
 * A fixed offline snapshot: no live weather, no PAR, no terrain, no river
 * discharge. Salinity and temperature come from the nearest recorded cluster,
 * exactly as a finder click reads them when the live calls are empty. The only
 * purpose is a reproducible score to move the weights under.
 */
export function fixedSnapshot(lat, lon) {
  return {
    lat,
    lon,
    fetchedAt: "2026-12-10T00:00:00Z",
    observedAt: "2026-12-10T00:00:00Z",
    utcOffsetSeconds: 0,
    timezone: "UTC",
    timezoneAbbr: "UTC",
    current: {
      airTempC: null,
      waterTempC: null,
      shortwaveWm2: null,
      windSpeedKmh: null,
      windDirDeg: null,
      waveHeightKm: null,
      currentSpeedKmh: null,
      currentDirDeg: null,
      uvMax: null,
    },
    today: {
      sunrise: null,
      sunset: null,
      daylightHours: 10,
      uvMax: null,
      tMaxC: null,
      tMinC: null,
      precipSumMm: null,
      sunshineHours: null,
    },
    history: null,
    riverDischargeM3s: null,
    marineAvailable: false,
    sources: [],
    notes: [],
  };
}

export const PUBLISHED_LANES = LANE_WEIGHTS;
const PUBLISHED_LOCATION = LOCATION_WEIGHTS.map((part) => part.weight);
const PUBLISHED_STRAIN = STRAIN_WEIGHTS.map((part) => part.weight);
const LOCATION_TOTAL = PUBLISHED_LOCATION.reduce((a, b) => a + b, 0);

export const WEIGHT_SCENARIOS = [
  { key: "published", label: "55 / 45, as published", location: 55, strain: 45, nutrientWeight: 8 },
  { key: "strain40", label: "40 / 60, strain heavier", location: 40, strain: 60, nutrientWeight: 8 },
  { key: "strain30", label: "30 / 70, strain much heavier", location: 30, strain: 70, nutrientWeight: 8 },
  { key: "location70", label: "70 / 30, habitat heavier", location: 70, strain: 30, nutrientWeight: 8 },
  { key: "nutrientOff", label: "55 / 45, nutrient proxy cut 8 → 3", location: 55, strain: 45, nutrientWeight: 3 },
];

const round1 = (v) => Math.round(v * 10) / 10;

/**
 * Headline index for one set of term weights and subscores, rounded in the same
 * order as lib/scoring.ts (each lane to 4 dp, then the index to 1 dp).
 */
export function headline(parts, weights) {
  const lane = (from, to) => {
    let total = 0;
    let sum = 0;
    for (let i = from; i < to; i += 1) {
      total += weights[i];
      sum += weights[i] * parts[i];
    }
    return total > 0 ? Math.round((sum / total) * 1e4) / 1e4 : 0;
  };
  const location = lane(0, 6);
  const strain = lane(6, 10);
  const locationShare = weights.slice(0, 6).reduce((a, b) => a + b, 0);
  const strainShare = weights.slice(6).reduce((a, b) => a + b, 0);
  return round1(location * locationShare * 0.1 + strain * strainShare * 0.1);
}

export function scenarioWeights(location, strain, nutrientWeight) {
  const weights = [];
  const nutrientIndex = LOCATION_WEIGHTS.findIndex((part) => part.key === "nutrients");
  const publishedNutrient = PUBLISHED_LOCATION[nutrientIndex];
  const othersBefore = LOCATION_TOTAL - publishedNutrient;
  for (let i = 0; i < PUBLISHED_LOCATION.length; i += 1) {
    const published = PUBLISHED_LOCATION[i];
    let value = published * (location / PUBLISHED_LANES.location);
    if (nutrientWeight !== publishedNutrient) {
      value = i === nutrientIndex ? nutrientWeight * (location / PUBLISHED_LANES.location) : (published * (location - nutrientWeight)) / othersBefore;
    }
    weights.push(value);
  }
  for (const published of PUBLISHED_STRAIN) weights.push(published * (strain / PUBLISHED_LANES.strain));
  return weights;
}

export function sensitivityTable() {
  const rows = [];
  for (const point of SENSITIVITY_POINTS) {
    const assessment = assess({
      lat: point.lat,
      lon: point.lon,
      env: fixedSnapshot(point.lat, point.lon),
      elevationM: null,
      par: null,
      nowYear: REFERENCE_YEAR,
    });
    // Use each published contribution (weight × subscore) as the subscore, so
    // the published scenario reproduces assessment.score exactly.
    const parts = [...assessment.location.parts, ...assessment.strain.parts].map((p) => p.contribution / p.weight);
    const scores = {};
    for (const scenario of WEIGHT_SCENARIOS) {
      scores[scenario.key] = headline(parts, scenarioWeights(scenario.location, scenario.strain, scenario.nutrientWeight));
    }
    rows.push({ ...point, published: scores.published, scores });
  }
  return rows;
}

/**
 * The app's finder at the same no-record points: it reads the nearest recorded
 * place up to 300 km away, so many of them are not zero in the app even though
 * the place-window rule gives 0. Returns the counts the methodology prints.
 */
export function appFinderAtNulls(index, nulls) {
  let nonzero = 0;
  let max = 0;
  const values = [];
  for (const point of nulls) {
    const assessment = assess({
      lat: point.lat,
      lon: point.lon,
      env: fixedSnapshot(point.lat, point.lon),
      elevationM: null,
      par: null,
      nowYear: REFERENCE_YEAR,
    });
    const occurrence = assessment.suitability.occurrence.index;
    if (occurrence > 0) {
      nonzero += 1;
      values.push(occurrence);
    }
    if (occurrence > max) max = occurrence;
  }
  values.sort((a, b) => a - b);
  const median = values.length ? values[Math.floor((values.length - 1) / 2)] : 0;
  return {
    places: nulls.length,
    nonzero,
    median: Math.round(median * 10) / 10,
    max: Math.round(max * 10) / 10,
  };
}

export function ranksFor(table, scenarioKey) {
  return [...table].sort((a, b) => b.scores[scenarioKey] - a.scores[scenarioKey]).map((r) => r.key);
}
