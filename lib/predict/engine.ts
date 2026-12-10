/**
 * The prediction engine.
 *
 * One click, one payload. The engine gathers six inputs, each with a published
 * weight, and scores only what it actually has:
 *
 *   water permanence 22 · salinity regime 18 · temperature 18 · clarity 12
 *   terrain 8 · GBIF prior 22
 *
 * A missing input contributes no weight, is named in `missing`, and lowers the
 * score because the denominator does not shrink. A dry-land click gets no
 * habitat score and no taxa at all.
 *
 * Taxa are ranked from the empirical prior (records within 25/100/250 km) times
 * the trait ranges written in data/species/*.json. Profiles carry prose biology,
 * not numeric ranges, so most taxa have no temperature axis; that is reported
 * per taxon as a gap, not filled with a default.
 */
import { fetchEnvironment } from "@/lib/env";
import { clamp } from "@/lib/geo";
import { lookupWater, waterTypeFrom } from "./water";
import { readTerrain, type TerrainResult } from "./terrain";
import { priorFor } from "./prior";
import { PROFILED_TAXA, TRAITS, type TaxonTrait, type WaterClass } from "./traits";
import { densityReadout } from "./density";
import { createBudget, remaining, withBudget, type SubrequestBudget } from "./budget";
import { fetchPar, parObservationTime, resolvePar } from "@/lib/par";
import { INDEX_LABEL, INDEX_NOTE } from "@/lib/index-label";
import type { HabitatInput, HabitatScore, MissingInput, Prediction, TaxaPrediction } from "./types";

export const METHODOLOGY_VERSION = "2.0.0";
export { INDEX_LABEL, INDEX_NOTE };

/** Published weights. They sum to 100 and are shown on every panel. */
export const WEIGHTS = [
  { key: "permanence", label: "Water presence and permanence (JRC)", weight: 22 },
  { key: "salinity", label: "Salinity regime", weight: 18 },
  { key: "temperature", label: "Water temperature", weight: 18 },
  { key: "clarity", label: "Water clarity (Sentinel-2 turbidity/chlorophyll)", weight: 12 },
  { key: "terrain", label: "Terrain and elevation", weight: 8 },
  { key: "prior", label: "GBIF occurrence prior (25/100/250 km)", weight: 22 },
] as const;

const TOTAL_WEIGHT = WEIGHTS.reduce((sum, entry) => sum + entry.weight, 0);

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Index a profiled taxon against the water class at the point. */
function salinityFit(trait: TaxonTrait, waterType: WaterClass | "unknown"): { value: number | null; reason: string | null } {
  if (!trait.waterClasses.length) return { value: null, reason: "its profile states no water class" };
  const hit = trait.waterClasses.find((entry) => entry.value === waterType);
  if (hit) return { value: 1, reason: `its profile calls ${waterType} one of its habitats ("${hit.quote.slice(0, 120)}…")` };
  return {
    value: 0.25,
    reason: `its profile lists ${trait.waterClasses.map((c) => c.value).join(", ")}, not ${waterType}`,
  };
}

/**
 * Temperature is a preference, never a gate.
 *
 * Cold water is not sterile: Chlamydomonas (including red-snow algae),
 * Chlorella, Scenedesmus and polar diatoms grow below 5 °C and in meltwater.
 * The old curve fell to 0.05 far outside a cited range, which removed taxa
 * from the list. This curve keeps a floor of 0.35 and says that the cited range
 * is a prior, not a hard limit.
 */
function temperatureFit(trait: TaxonTrait, tempC: number | null, tempIsProxy: boolean): { value: number | null; reason: string | null } {
  if (tempC == null) return { value: null, reason: "no water temperature at this point" };
  if (!trait.tempRange) return { value: null, reason: "its profile states no temperature range" };
  const { min, max } = trait.tempRange;
  const where = tempIsProxy ? " (air-temperature proxy)" : "";
  if (tempC >= min && tempC <= max) return { value: 1, reason: `${tempC.toFixed(1)} °C${where} is inside its cited ${min}–${max} °C range` };
  const margin = Math.max(4, (max - min) * 0.5);
  const distance = tempC < min ? min - tempC : tempC - max;
  if (distance >= margin) {
    return {
      value: tempC < min ? 0.4 : 0.3,
      reason: `${tempC.toFixed(1)} °C${where} is ${distance.toFixed(0)} °C outside its cited ${min}–${max} °C range; the range is a prior, not a gate, so the genus stays listed${tempC < min ? " and cold-adapted strains are not excluded" : ""}`,
    };
  }
  return {
    value: clamp(1 - 0.6 * (distance / margin), 0.45, 1),
    reason: `${tempC.toFixed(1)} °C${where} is ${distance.toFixed(1)} °C outside its cited ${min}–${max} °C range but inside the tolerance band`,
  };
}

/** A smooth temperature preference with no hard cold cut-off. */
function temperatureSuitability(tempC: number): number {
  if (tempC >= 12 && tempC <= 26) return 1;
  if (tempC > 26) return clamp(1 - (tempC - 26) / 14, 0.35, 1);
  if (tempC >= 6) return 0.85 + (tempC - 6) * 0.025;
  if (tempC >= 0) return 0.7 + tempC * 0.025;
  if (tempC >= -5) return 0.6 + (tempC + 5) * 0.02;
  return clamp(0.5 + (tempC + 5) * 0.005, 0.35, 0.6);
}

/**
 * Genus-level cold-water notes. These are literature priors, not local
 * measurements; they appear only when the water is below 8 °C.
 */
const COLD_WATER_TAXA: Record<string, string> = {
  chlamydomonas: "Chlamydomonas includes the red-snow algae and grows in snow and ice",
  chlorella: "many Chlorella strains grow below 10 °C",
  scenedesmus: "Scenedesmus is common in cold lakes",
  botryococcus: "Botryococcus is common in cold lakes",
  phaeocystis: "Phaeocystis is a polar and cold-sea genus",
  thalassiosira: "Thalassiosira is common in polar and cold coastal water",
  skeletonema: "Skeletonema is common in cold coastal water",
  chaetoceros: "Chaetoceros is common in cold coastal water",
};

export interface PredictionHints {
  /** NDCI from the bloom read for this click, when one exists. */
  ndci?: number | null;
  /** The scene date that NDCI came from. */
  sceneDate?: string | null;
}

function priorFit(records: number): number {
  return clamp(Math.log10(1 + records) / Math.log10(1 + 150));
}

function band(score10: number): HabitatScore["band"] {
  if (score10 >= 8) return "exceptional";
  if (score10 >= 6) return "high";
  if (score10 >= 4) return "moderate";
  return "low";
}

const BAND_WORDS: Record<HabitatScore["band"], string> = {
  exceptional: "high index — conditions strongly favour dense microalgae",
  high: "elevated index — conditions favour dense microalgae",
  moderate: "middle index — microalgae are possible, with clear limits",
  low: "low index — conditions are against a dense community",
  none: "no prediction",
};

/** The 10 km scan's own ceiling for one click, so it cannot starve the rest. */
const NEAR_SCAN_TILES = 8;

/**
 * One click, one answer, inside one subrequest budget.
 *
 * The budget covers every outbound request this engine makes (16 of them, below
 * the Worker cap). A request past it is refused, and each check reports the
 * refusal in its own words. Terrain is dispatched first because it is one
 * request and it used to be the check that lost when a dry click ran out.
 */
export async function predictPoint(lat: number, lon: number, hints: PredictionHints = {}): Promise<Prediction> {
  const budget = createBudget();
  return withBudget(budget, () => runPrediction(lat, lon, budget, hints));
}

async function runPrediction(lat: number, lon: number, budget: SubrequestBudget, hints: PredictionHints): Promise<Prediction> {
  const checkedAt = new Date().toISOString();
  // Terrain first, always, even on a dry click: one request, and it must not be
  // the one that starves behind the 10 km JRC scan. PAR runs beside it: it is
  // the light input, and a slow POWER answer must not delay water or terrain.
  const terrainPromise = readTerrain(lat, lon);
  const parPromise = fetchPar(lat, lon);

  // The water lookup (point tiles, the 3 s Nominatim reverse, then a bounded
  // 10 km scan) and the environment run beside terrain.
  const [water, envResult] = await Promise.all([
    lookupWater(lat, lon, { marineSstAvailable: false, nearTileBudget: Math.min(NEAR_SCAN_TILES, remaining(budget)) }),
    fetchEnvironment(lat, lon).catch(() => ({ snapshot: null, error: "environment lookup failed" })),
  ]);
  const env = envResult.snapshot;

  // The salinity regime needs to know whether the ocean grid answered, so it is
  // settled after the single Open-Meteo read, not before it.
  if (env?.marineAvailable) {
    water.waterType = waterTypeFrom({
      tags: water.osm ? water.osm.tags : null,
      marineSstAvailable: true,
      onWater: water.onWater,
    });
  }

  // Read even on a dry click, so the panel always has the elevation it shows.
  const terrain: TerrainResult = await terrainPromise;
  // PAR falls back to 0.45 × shortwave when NASA POWER has no answer. Both
  // paths are modelled, and the panel names which one was used.
  const par = resolvePar(
    await parPromise,
    env?.current.shortwaveWm2 ?? null,
    parObservationTime(env?.observedAt ?? null, env?.utcOffsetSeconds ?? null),
  );

  const waterTempC = env?.current.waterTempC ?? null;
  const airTempC = env?.current.airTempC ?? null;
  const tempC = waterTempC ?? airTempC;
  const tempState = waterTempC != null ? "measured" : airTempC != null ? "proxy" : "missing";
  const tempSource = waterTempC != null ? "Open-Meteo Marine sea-surface temperature" : airTempC != null ? "Open-Meteo air temperature, used as a proxy because no water temperature exists at this point" : "none";
  const tempObservedAt = env?.observedAt ?? null;

  const names: Record<string, string> = Object.fromEntries(TRAITS.map((t) => [t.targetKey, t.name]));
  const prior = priorFor(lat, lon, names);

  const inputs: HabitatInput[] = [];
  const addInput = (entry: HabitatInput) => inputs.push(entry);

  const permanenceSub = water.jrc.ok
    ? water.jrc.waterClass === "permanent"
      ? 1
      : water.jrc.waterClass === "seasonal"
        ? 0.6
        : water.jrc.waterClass === "rare"
          ? 0.25
          : 0
    : null;

  addInput({
    key: "permanence",
    label: "Water presence and permanence",
    display: water.section.occurrencePct != null
      ? `${water.section.occurrencePct}% occurrence${water.section.months != null ? `, ${water.section.months} months of water` : ""} → ${water.section.waterClass}`
      : "no JRC reading",
    value: water.section.occurrencePct,
    unit: "%",
    weight: 22,
    state: water.jrc.ok ? "measured" : "missing",
    source: "JRC Global Surface Water (Pekel et al. 2016)",
    url: water.jrc.ok ? water.jrc.occurrence.sourceUrl : null,
    observedAt: water.jrc.ok ? water.jrc.fetchedAt : null,
    note: "One rendered tile pixel = the water class at this point, not the area of the water body. The JRC record ends in 2021, so this is a climatology, not this week.",
    sub: permanenceSub,
  });

  addInput({
    key: "salinity",
    label: "Salinity regime",
    display: `${water.waterType.value} (${water.waterType.state})`,
    value: water.waterType.value,
    unit: null,
    weight: 18,
    state: water.waterType.state,
    source: water.waterType.source,
    url: null,
    observedAt: null,
    note: `${water.waterType.basis}. No salinity measurement is available on this build: the regime is inferred from mapped tags and the ocean grid, and distance-to-coast/bathymetry are not used.`,
    sub: water.waterType.value === "unknown" ? null : water.waterType.value === "freshwater" ? 0.85 : water.waterType.value === "brackish" ? 0.9 : water.waterType.value === "marine" ? 0.8 : 0.7,
  });

  addInput({
    key: "temperature",
    label: "Water temperature",
    display: tempC != null ? `${tempC.toFixed(1)} °C${waterTempC == null ? " (air proxy)" : ""}` : "not available",
    value: tempC,
    unit: "°C",
    weight: 18,
    state: tempState,
    source: tempSource,
    url: null,
    observedAt: tempObservedAt,
    note: waterTempC != null
      ? "Sea-surface temperature from the marine grid; lakes and rivers have no grid cell here."
      : airTempC != null
        ? "Air temperature stands in for water temperature because the point has no sea-surface grid cell. Water is usually within a few degrees of this, and that is the whole claim."
        : "No temperature at this point from either Open-Meteo endpoint.",
    sub: tempC == null ? null : temperatureSuitability(tempC),
  });

  // Water clarity: use the NDCI from the bloom read for this click when the
  // panel passes it. When it does not, use a named proxy from wind, waves and
  // rain. A permanently missing input made every click say "water clarity",
  // which is not an answer about the water.
  const ndciHint = typeof hints.ndci === "number" && Number.isFinite(hints.ndci) ? clamp(hints.ndci, -1, 1) : null;
  const clarityDry = water.section.status === "no-water" || water.section.status === "incomplete";
  const windHere = env?.current.windKph ?? null;
  const waveHere = env?.current.waveHeightM ?? null;
  const rainHere = env?.today?.precipSumMm ?? env?.current.precipMm ?? null;
  const claritySub = clarityDry
    ? null
    : ndciHint != null
      ? clamp((ndciHint + 0.05) / 0.4, 0.15, 1)
      : clamp(
          0.62 +
            (water.waterType.value === "freshwater" ? 0.08 : water.waterType.value === "marine" ? 0.02 : 0) -
            (windHere != null && windHere > 35 ? 0.22 : windHere != null && windHere > 22 ? 0.12 : 0) -
            (waveHere != null && waveHere > 2 ? 0.12 : 0) -
            (rainHere != null && rainHere > 12 ? 0.1 : 0),
          0.2,
          0.9,
        );
  addInput({
    key: "clarity",
    label: "Water clarity",
    display: clarityDry
      ? "no water here, so clarity is not scored"
      : ndciHint != null
        ? `NDCI ${ndciHint.toFixed(3)} → optical clarity estimate`
        : `wind ${windHere != null ? `${Math.round(windHere)} km/h` : "unread"}, rain ${rainHere != null ? `${rainHere.toFixed(1)} mm` : "unread"} → proxy`,
    value: claritySub,
    unit: null,
    weight: 12,
    state: clarityDry ? "missing" : ndciHint != null ? "derived" : "proxy",
    source:
      ndciHint != null
        ? "Sentinel-2 L2A NDCI from the bloom read for this click"
        : "Open-Meteo wind, wave and rain with the inferred water type (proxy)",
    url: ndciHint != null ? "https://earth-search.aws.element84.com/v1/search" : "https://api.open-meteo.com/v1/forecast",
    observedAt: ndciHint != null ? hints.sceneDate ?? null : env?.observedAt ?? null,
    note: clarityDry
      ? "This point has no water to score, so clarity stays empty and is named."
      : ndciHint != null
        ? "NDCI is an optical index from one clear scene, not a turbidity measurement. A high value means more red-edge reflectance, which algae can cause. It is labelled derived, not measured."
        : "No clear-scene NDCI reached this click, so clarity is a proxy from wind (resuspension), waves and rain (runoff). It is labelled proxy and is not a turbidity measurement.",
    sub: claritySub,
  });

  const elevSub = terrain.ok
    ? terrain.elevationM <= 1000
      ? 1
      : clamp(1 - (terrain.elevationM - 1000) / 3500, 0.15, 0.95)
    : null;

  addInput({
    key: "terrain",
    label: "Terrain and elevation",
    display: terrain.ok ? `${terrain.elevationM} m, ${terrain.slopeDeg ?? "?"}° slope` : "not available",
    value: terrain.ok ? terrain.elevationM : null,
    unit: "m",
    weight: 8,
    state: terrain.ok ? "measured" : "missing",
    source: terrain.ok ? terrain.source : "AWS Terrain Tiles",
    url: terrain.ok ? terrain.url : null,
    observedAt: null,
    note: terrain.ok
      ? "Elevation from the DEM pixel under the point; slope from its immediate neighbours. Catchment size and shape are not available keylessly and are not scored." +
        (water.section.status === "no-water" ? " A dry click has no score for elevation to change, but the elevation is still shown." : "")
      : `Terrain lookup failed: ${terrain.reason}`,

    sub: elevSub,
  });

  const priorSub = water.section.status === "no-water" ? null : prior.total > 0 ? priorFit(prior.total) : 0;
  addInput({
    key: "prior",
    label: "GBIF occurrence prior",
    display: `${prior.total} cleaned target-genus records within 250 km`,
    value: prior.total,
    unit: "records",
    weight: 22,
    state: "measured",
    source: prior.section.source,
    url: null,
    observedAt: prior.section.generatedAt,
    note: prior.section.note,
    sub: priorSub,
  });

  const scored = inputs.filter((input) => input.sub != null);
  const availableWeight = scored.reduce((sum, input) => sum + input.weight, 0);
  const earned = scored.reduce((sum, input) => sum + input.weight * (input.sub ?? 0), 0);
  const score100 = clamp(earned / TOTAL_WEIGHT, 0, 1) * 100;
  const score10 = round1(score100 / 10);

  const missing: MissingInput[] = inputs
    .filter((input) => input.sub == null)
    .map((input) => ({ key: input.key, label: input.label, weight: input.weight, reason: input.note }));

  const dry = water.section.status === "no-water" || water.section.status === "incomplete";
  const confidence: HabitatScore["confidence"] =
    dry ? "none" : availableWeight >= 88 ? "high" : availableWeight >= 70 ? "medium" : "low";

  const habitat: HabitatScore = dry
    ? {
        score10: null,
        score100: null,
        band: "none",
        sentence:
          water.section.status === "no-water"
            ? "No prediction — dry land, with no water within 10 km"
            : "No prediction — the water checks did not complete",
        indexLabel: INDEX_LABEL,
        indexNote: INDEX_NOTE,
        indices: {
          environment: { key: "environment", label: "Environmental suitability", index: null, scale: 10, note: "No water at this point, so no environmental index is given.", parts: [] },
          occurrence: { key: "occurrence", label: "Occurrence evidence", index: null, scale: 10, note: "A dry point is not ranked.", parts: [] },
          confidence: { key: "confidence", label: "Evidence confidence", index: null, scale: 100, note: "No inputs were scored.", parts: [] },
        },
        availableWeight,
        totalWeight: TOTAL_WEIGHT,
        confidence: "none",
        confidenceNote: water.section.summary,
      }
    : {
        score10,
        score100: Math.round(score100),
        band: band(score10),
        sentence: `${score10.toFixed(1)}/10 index — ${BAND_WORDS[band(score10)]}`,
        indexLabel: INDEX_LABEL,
        indexNote: INDEX_NOTE,
        indices: {
          environment: { key: "environment", label: "Environmental suitability", index: null, scale: 10, note: "", parts: [] },
          occurrence: { key: "occurrence", label: "Occurrence evidence", index: null, scale: 10, note: "", parts: [] },
          confidence: { key: "confidence", label: "Evidence confidence", index: null, scale: 100, note: "", parts: [] },
        },
        availableWeight,
        totalWeight: TOTAL_WEIGHT,
        confidence,
        confidenceNote:
          missing.length === 0
            ? `All six inputs have a value (${availableWeight} of ${TOTAL_WEIGHT} weight).`
            : `${availableWeight} of ${TOTAL_WEIGHT} weight has a real value; ${missing.map((m) => m.label).join(", ")} ${missing.length === 1 ? "is" : "are"} missing and the score is lower for it.`,
      };

  const ranked = dry
    ? []
    : rankTaxa({
        waterType: water.waterType.value,
        waterTempC: tempC,
        tempIsProxy: waterTempC == null && airTempC != null,
        prior,
      });

  // The density band and algal kind are final numbers from this model. Groq
  // only writes words about them; it never sees a task to compute them.
  const density = densityReadout({
    waterType: water.waterType.value,
    temperatureC: tempC,
    temperatureSub: inputs.find((input) => input.key === "temperature")?.sub ?? null,
    temperatureState: tempState,
    parWm2: par.parWm2,
    parUmol: par.parUmol,
    parSource: par.source,
    parState: par.state,
    dischargeM3s: env?.riverDischargeM3s ?? null,
    precipMm: env?.today?.precipSumMm ?? null,
    nearbyRecords: prior.total,
    habitatScore10: habitat.score10,
    dry,
    ranked: ranked.slice(0, 6).map((taxon) => ({ targetKey: taxon.targetKey ?? "", name: taxon.name, score10: taxon.score10 })),
  });

  // ---- three separate numbers, never multiplied into one headline ----------
  // Environment: the density inputs (nutrients proxy, temperature, PAR light,
  // water type). Occurrence: the GBIF prior, which is sampling effort.
  // Confidence: how much weight has a value and how much of it is measured.
  const measuredWeight = inputs.filter((input) => input.state === "measured").reduce((sum, input) => sum + input.weight, 0);
  const measuredShare = measuredWeight / TOTAL_WEIGHT;
  const availableShare = availableWeight / TOTAL_WEIGHT;
  const confidenceIndex = dry ? null : Math.round(100 * availableShare * (0.5 + 0.5 * measuredShare));
  const occurrenceIndex = dry ? null : prior.total > 0 ? round1(priorFit(prior.total) * 10) : 0;
  const environmentIndex = dry ? null : density.score100 == null ? null : round1(density.score100 / 10);

  const indices: HabitatScore["indices"] = {
    environment: {
      key: "environment",
      label: "Environmental suitability",
      index: environmentIndex,
      scale: 10,
      note:
        "Can the water and light support this organism? Weighted from the density inputs: the nutrient proxy, water temperature, PAR light and water type. It says nothing about whether anyone has sampled here.",
      parts: density.factors.map((factor) => ({
        label: factor.label,
        value: `${factor.value} — ${factor.state}`,
        state: factor.state,
      })),
    },
    occurrence: {
      key: "occurrence",
      label: "Occurrence evidence",
      index: occurrenceIndex,
      scale: 10,
      note: dry
        ? "A dry point is not ranked, so there is no occurrence evidence to show."
        : "Has this genus actually been recorded here? From the cached GBIF + OBIS index within 250 km. Record counts measure sampling effort, not abundance.",
      parts: [
        { label: "Cleaned target-genus records within 250 km", value: `${prior.total}`, state: "measured" },
        { label: "Genera with records here", value: `${prior.section.taxa.length}`, state: "measured" },
        {
          label: "Share within 25 km",
          value: `${Math.round((prior.section.fraction.within25Km ?? 0) * 100)}%`,
          state: "measured",
        },
        { label: "Index generated", value: prior.section.generatedAt.slice(0, 10), state: "measured" },
      ],
    },
    confidence: {
      key: "confidence",
      label: "Evidence confidence",
      index: confidenceIndex,
      scale: 100,
      note:
        "How good are the inputs? Combines how much of the published weight has a value with how much of that weight is a measurement rather than a proxy or a model. This is confidence in the inputs, not in the habitat.",
      parts: [
        { label: "Weight with a value", value: `${availableWeight} of ${TOTAL_WEIGHT}`, state: "measured" },
        { label: "Weight measured in situ", value: `${measuredWeight} of ${TOTAL_WEIGHT}`, state: "measured" },
        { label: "Light source", value: `${par.state === "modelled" ? "modelled PAR" : "no PAR"} (${par.method})`, state: par.state },
        { label: "Missing inputs", value: missing.length ? missing.map((entry) => entry.label).join(", ") : "none", state: missing.length ? "missing" : "measured" },
      ],
    },
  };

  const habitatWithIndices: HabitatScore = { ...habitat, indices };

  const notes: string[] = [];
  if (dry) notes.push("A dry click produces no habitat score and no taxon ranking. That is the whole answer.");
  if (water.section.status === "near-water") notes.push("The score is for the nearest water body, not for the clicked point on land.");
  if (water.section.status === "incomplete") notes.push("One or more water checks failed. A failed check is not evidence of dry land, so no score is produced.");
  notes.push(`The prior counts ${prior.total} cleaned target-genus records within 250 km from a cached index generated ${prior.section.generatedAt.slice(0, 10)}; duplicates, genus-only rows and bad coordinates are removed first. It is sampling effort, not abundance.`);
  notes.push("Every taxon score uses the same water, temperature and prior inputs. Taxon trait ranges come from the cited statements in data/species/*.json, never from a default.");
  notes.push(`Light is modelled PAR (${par.method === "nasa-power" ? "NASA POWER, CERES SYN1deg" : par.method === "shortwave-fraction" ? "0.45 × Open-Meteo shortwave" : "unavailable"}), not UV. pH is not scored: no pH dataset is connected.`);
  if (tempC != null && tempC < 8) {
    notes.push(`Cold water is not a gate: at ${tempC.toFixed(1)} °C the ranking keeps cold-adapted genera such as Chlamydomonas, Chlorella, Scenedesmus and polar diatoms. The temperature range in a profile is a prior, not a limit.`);
  }
  if (tempC != null && tempC <= -2 && lat > 45) {
    notes.push("Ice is likely at this air temperature. An optical scene cannot read algae through ice, so a missing scene here is not evidence of no algae.");
  }

  return {
    ok: true,
    point: { lat, lon, checkedAt, label: water.section.nearest?.name ?? null },
    water: water.section,
    par: {
      valueWm2: par.parWm2,
      valueUmol: par.parUmol,
      peakWm2: par.peakParWm2,
      state: par.state,
      method: par.method,
      source: par.source,
      url: par.url,
      observedAt: par.observedAt,
      note: par.note,
    },
    habitat: habitatWithIndices,
    inputs,
    missing,
    prior: dry ? null : prior.section,
    taxa: {
      ranked: ranked.slice(0, 12),
      profiledCount: PROFILED_TAXA.length,
      catalogueOnlyCount: 0,
      note:
        ranked.length === 0
          ? "No profiled taxon has a prior record or a matching trait here, so the list is empty rather than filled with made-up candidates."
          : `${ranked.length} profiled taxa scored. Catalogue-only genera are scored only when their records appear in the cached index; a genus that is not profiled and has no cached records is not listed.`,
    },
    density,
    notes,
    methodology: { version: METHODOLOGY_VERSION, weights: WEIGHTS.map((entry) => ({ ...entry })), docUrl: "/api/predict?docs=1" },
  };
}

function rankTaxa(args: {
  waterType: WaterClass | "unknown";
  prior: ReturnType<typeof priorFor>;
  waterTempC: number | null;
  tempIsProxy: boolean;
}): TaxaPrediction[] {
  const out: TaxaPrediction[] = [];
  for (const trait of PROFILED_TAXA) {
    const local = args.prior.byTarget[trait.targetKey] ?? null;
    const priorValue = local ? priorFit(local.records) : null;
    const sal = salinityFit(trait, args.waterType);
    const temp = temperatureFit(trait, args.waterTempC, args.tempIsProxy);

    // Weights sum to 1 over the three axes. A missing axis contributes zero,
    // so a taxon with only an inferred water class cannot reach 10/10: it tops
    // out near 2/10 and says why.
    let score = 0;
    if (priorValue != null) score += 0.5 * priorValue;
    if (sal.value != null) score += 0.2 * sal.value;
    if (temp.value != null) score += 0.3 * temp.value;
    if (priorValue == null && sal.value == null && temp.value == null) continue;

    const reasons: string[] = [];
    if (local) reasons.push(`${local.records} ${trait.name} records within ${local.nearestKm != null ? `${local.nearestKm.toFixed(0)} km` : "250 km"}`);
    if (sal.reason) reasons.push(sal.reason);
    if (temp.reason) reasons.push(temp.reason);
    if (args.waterTempC != null && args.waterTempC < 8 && COLD_WATER_TAXA[trait.targetKey]) {
      reasons.push(`cold-water literature prior: ${COLD_WATER_TAXA[trait.targetKey]}`);
    }
    if (trait.bloomDocumented) reasons.push("its profile documents bloom formation");

    const gaps: string[] = [];
    if (priorValue == null) gaps.push("no cached records within 250 km");
    if (sal.value == null) gaps.push("no water class stated in its profile");
    if (temp.value == null) gaps.push(temp.reason ?? "no temperature axis");

    out.push({
      name: trait.name,
      gbifKey: trait.gbifKey,
      targetKey: trait.targetKey,
      status: "profiled",
      score10: round1(score * 10),
      score100: Math.round(score * 100),
      reasons: reasons.slice(0, 3),
      basis: {
        prior: priorValue == null ? null : round1(priorValue * 100),
        salinity: sal.value == null ? null : round1(sal.value * 100),
        habitat: null,
        temperature: temp.value == null ? null : round1(temp.value * 100),
      },
      gaps,
    });
  }

  return out
    // No hard score cut: a cold, low-evidence water body still gets a list, and
    // the low scores say how weak the evidence is.
    .filter((taxon) => taxon.score10 > 0)
    .sort((a, b) => b.score10 - a.score10 || a.name.localeCompare(b.name));
}
