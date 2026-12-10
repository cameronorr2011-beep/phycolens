/**
 * Bloom density band and algal kind for a clicked point.
 *
 * The numbers come from the app's own model, never from Groq:
 *   - nutrients: a stated proxy (modelled river discharge, today's precipitation
 *     and nearby target-genus records),
 *   - temperature: the temperature sub-score already computed by the engine,
 *   - light: photosynthetically active radiation (PAR), measured by no one here:
 *     NASA POWER models it, and the panel says so,
 *   - water type: the salinity regime the water checks inferred.
 *
 * UV index is not used. It is weighted for human skin and eyes, not for
 * photosynthesis.
 *
 * The output is a band (sparse / moderate / dense), not a cell count. This
 * build has no cells-per-mL measurement, so it does not print one. Every point
 * says "modelled, not measured".
 *
 * This file has no imports so the unit test can run it directly with Node and
 * so the engine can pass final values in without a second data path.
 */

export type DensityBand = "sparse" | "moderate" | "dense";
export type DensityFactorKey = "nutrients" | "temperature" | "light" | "water";
export type FactorState = "measured" | "modelled" | "proxy" | "inferred" | "missing";

/** Daylight-mean PAR that earns full marks for light, W/m² (about 900 µmol m⁻² s⁻¹). */
export const PAR_SATURATION_WM2 = 200;

export interface DensityFactor {
  key: DensityFactorKey;
  label: string;
  /** The actual input behind the score, in words. */
  value: string;
  /** 0..1 sub-score, or null when the input is missing. */
  score: number | null;
  state: FactorState;
  source: string;
}

export interface DensityType {
  /** Common name, e.g. "green algae". Null when no genus is ranked. */
  label: string | null;
  /** The genera behind the label, strongest first. */
  genera: string[];
  note: string;
}

export interface DensityReadout {
  band: DensityBand | null;
  /** Band word with its plain meaning, or the reason there is no band. */
  sentence: string;
  score100: number | null;
  /** Weight that had a real value, out of 100. */
  availableWeight: number;
  factors: DensityFactor[];
  type: DensityType;
  /** One line: modelled, not measured. */
  note: string;
}

/** Published weights for the band. They sum to 100 and are shown in the panel. */
export const DENSITY_WEIGHTS: Record<DensityFactorKey, number> = {
  nutrients: 35,
  temperature: 25,
  light: 25,
  water: 15,
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const round1 = (value: number): number => Math.round(value * 10) / 10;

/**
 * Band thresholds are thirds of the modelled index. They are a reading aid,
 * not a measurement: < 38 sparse, 38–61 moderate, >= 62 dense.
 */
export function densityBand(
  factors: Record<DensityFactorKey, number | null>,
): { band: DensityBand; score100: number; availableWeight: number; bandMax: DensityBand | null } | null {
  let earned = 0;
  let weight = 0;
  for (const key of Object.keys(DENSITY_WEIGHTS) as DensityFactorKey[]) {
    const score = factors[key];
    if (score == null || !Number.isFinite(score)) continue;
    earned += DENSITY_WEIGHTS[key] * clamp01(score);
    weight += DENSITY_WEIGHTS[key];
  }
  if (weight === 0) return null;
  const score100 = (earned / weight) * 100;
  const band: DensityBand = score100 >= 62 ? "dense" : score100 >= 38 ? "moderate" : "sparse";
  // Water type is also a cap: a hot spring is not a bloom pond at the same
  // nutrient load as a eutrophic lake. The factor already carries part of this;
  // the cap keeps a single strong input from lifting a poor water body.
  const bandMax: DensityBand | null =
    factors.water == null ? null : factors.water >= 0.8 ? "dense" : factors.water >= 0.5 ? "moderate" : "sparse";
  const rank: Record<DensityBand, number> = { sparse: 0, moderate: 1, dense: 2 };
  const capped: DensityBand = bandMax != null && rank[band] > rank[bandMax] ? bandMax : band;
  return { band: capped, score100: Math.round(score100), availableWeight: weight, bandMax };
}

/** How well each water type can hold a dense natural bloom, in this model. */
const WATER_SUPPORT: Record<string, { score: number; label: string }> = {
  freshwater: { score: 1, label: "freshwater" },
  brackish: { score: 1, label: "brackish water" },
  marine: { score: 0.9, label: "marine water" },
  alkaline: { score: 0.8, label: "alkaline water" },
  hypersaline: { score: 0.75, label: "hypersaline water" },
  "hot spring": { score: 0.65, label: "hot-spring water" },
  meltwater: { score: 0.55, label: "meltwater" },
};

/** Genus groups, copied from lib/genera.ts, mapped to a common name. */
const GROUP_OF: Record<string, string> = {
  arthrospira: "cyanobacteria",
  chlorella: "green algae",
  nannochloropsis: "eustigmatophytes",
  dunaliella: "green algae",
  haematococcus: "green algae",
  porphyridium: "red algae",
  tetraselmis: "green algae",
  tisochrysis: "haptophytes",
  botryococcus: "green algae",
  scenedesmus: "green algae",
};

export function typeFromRankedTaxa(ranked: { targetKey: string; name: string; score10: number }[]): DensityType {
  const totals = new Map<string, { score: number; genera: string[] }>();
  for (const taxon of ranked) {
    const label = GROUP_OF[taxon.targetKey];
    if (!label) continue;
    const entry = totals.get(label) ?? { score: 0, genera: [] };
    entry.score += Math.max(0, taxon.score10);
    if (!entry.genera.includes(taxon.name)) entry.genera.push(taxon.name);
    totals.set(label, entry);
  }
  const sorted = [...totals.entries()].sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]));
  if (!sorted.length) {
    return {
      label: null,
      genera: [],
      note: "No target genus is ranked at this point, so no algal kind is claimed.",
    };
  }
  const [label, entry] = sorted[0];
  return {
    label,
    genera: entry.genera.slice(0, 4),
    note:
      "Kind is modelled from the genera the app ranks here and their published groups. It is not a species identification. Diatoms and dinoflagellates are not in the target set, so they are not claimed.",
  };
}

export interface DensityArgs {
  waterType: string;
  temperatureC: number | null;
  /** The temperature sub-score from the engine, already 0..1. */
  temperatureSub: number | null;
  temperatureState: FactorState;
  /** Daylight-mean PAR in W/m², or null. */
  parWm2: number | null;
  /** The same value in µmol m⁻² s⁻¹, shown to the reader. */
  parUmol: number | null;
  /** Where the PAR came from, in words. */
  parSource: string;
  /** PAR is modelled by NASA POWER or from shortwave; never a measurement here. */
  parState: FactorState;
  dischargeM3s: number | null;
  precipMm: number | null;
  nearbyRecords: number;
  /** Final habitat index, used to keep the band from contradicting it. */
  habitatScore10: number | null;
  dry: boolean;
  ranked: { targetKey: string; name: string; score10: number }[];
}

export function densityReadout(args: DensityArgs): DensityReadout {
  const factors: DensityFactor[] = [];

  // --- nutrients: the published proxy from lib/scoring.ts -------------------
  const occurrenceDensity = clamp01(Math.log10(1 + Math.max(0, args.nearbyRecords)) / Math.log10(81));
  const nutrientScore =
    args.dischargeM3s == null && args.precipMm == null && args.nearbyRecords === 0
      ? null
      : clamp01(
          0.42 * clamp01((args.dischargeM3s ?? 0) / 250) +
            0.33 * occurrenceDensity +
            0.25 * clamp01((args.precipMm ?? 0) / 20),
        );
  factors.push({
    key: "nutrients",
    label: "Nutrients",
    value:
      [
        args.dischargeM3s != null ? `${Math.round(args.dischargeM3s)} m³/s modelled discharge` : null,
        args.precipMm != null ? `${round1(args.precipMm)} mm rain today` : null,
        args.nearbyRecords > 0 ? `${args.nearbyRecords} nearby records` : null,
      ]
        .filter(Boolean)
        .join(", ") || "no nutrient proxy input",
    score: nutrientScore,
    state: nutrientScore == null ? "missing" : "proxy",
    source: "Nutrient proxy: Open-Meteo discharge and precipitation plus the cached GBIF prior. No nitrate or phosphate measurement.",
  });

  // --- temperature ----------------------------------------------------------
  factors.push({
    key: "temperature",
    label: "Temperature",
    value: args.temperatureC != null ? `${round1(args.temperatureC)} °C` : "not available",
    score: args.temperatureSub,
    state: args.temperatureSub == null ? "missing" : args.temperatureState,
    source: "Open-Meteo water temperature, or its air-temperature proxy.",
  });

  // --- light: PAR, never UV -------------------------------------------------
  const lightScore = args.parWm2 != null ? clamp01(args.parWm2 / PAR_SATURATION_WM2) : null;
  factors.push({
    key: "light",
    label: "Light (PAR)",
    value:
      args.parWm2 != null
        ? `${round1(args.parWm2)} W/m² PAR${args.parUmol != null ? ` (${Math.round(args.parUmol)} µmol m⁻² s⁻¹)` : ""}`
        : "no PAR value",
    score: lightScore,
    state: lightScore == null ? "missing" : "modelled",
    source: args.parSource,
  });

  // --- water type -----------------------------------------------------------
  const water = WATER_SUPPORT[args.waterType] ?? null;
  factors.push({
    key: "water",
    label: "Water type",
    value: water?.label ?? (args.waterType === "unknown" ? "not known" : args.waterType),
    score: water?.score ?? null,
    state: water == null ? "missing" : "inferred",
    source: "Salinity regime inferred from mapped OSM tags and the Open-Meteo marine grid.",
  });

  if (args.dry) {
    return {
      band: null,
      sentence: "No band: a dry point has no water for a bloom.",
      score100: null,
      availableWeight: 0,
      factors,
      type: typeFromRankedTaxa(args.ranked),
      note: "Modelled, not measured. No cells-per-mL figure is given.",
    };
  }

  const result = densityBand({
    nutrients: nutrientScore,
    temperature: args.temperatureSub,
    light: lightScore,
    water: water?.score ?? null,
  });

  if (!result) {
    return {
      band: null,
      sentence: "No band: none of the four inputs has a value at this point.",
      score100: null,
      availableWeight: 0,
      factors,
      type: typeFromRankedTaxa(args.ranked),
      note: "Modelled, not measured. No cells-per-mL figure is given.",
    };
  }

  // The habitat index is the headline. Keep the density claim under it so the
  // two panels cannot contradict each other.
  let band = result.band;
  let capped = false;
  if (args.habitatScore10 != null) {
    const ceiling: DensityBand = args.habitatScore10 < 4 ? "sparse" : args.habitatScore10 < 6 ? "moderate" : "dense";
    const rank: Record<DensityBand, number> = { sparse: 0, moderate: 1, dense: 2 };
    if (rank[band] > rank[ceiling]) {
      band = ceiling;
      capped = true;
    }
  }

  const WORDS: Record<DensityBand, string> = {
    sparse: "sparse — a thin community is the realistic ceiling",
    moderate: "moderate — a visible bloom is possible",
    dense: "dense — a strong bloom is plausible",
  };
  const suffix =
    capped && args.habitatScore10 != null
      ? ` Capped by the ${args.habitatScore10.toFixed(1)}/10 habitat index.`
      : result.availableWeight < 100
        ? ` ${result.availableWeight} of 100 weight has a value; the rest is missing.`
        : "";

  return {
    band,
    sentence: `${WORDS[band]}.${suffix}`,
    score100: result.score100,
    availableWeight: result.availableWeight,
    factors,
    type: typeFromRankedTaxa(args.ranked),
    note: "Modelled from the inputs above, not measured. Light is modelled PAR from NASA POWER, never UV. It is a band, not a cell count, and no cells-per-mL figure is given.",
  };
}
