/**
 * Machine-readable traits for the prediction engine.
 *
 * The source of truth is the written profiles in data/species/*.json. The engine
 * does not read the prose: it reads data/prediction-traits.json, which
 * scripts/build-prediction-traits.mjs generates from those profiles and which
 * the `prebuild` script regenerates on every build. Water classes and numeric
 * ranges are extracted from the cited statements, each keeping its sentence and
 * citation URL, plus a SHA-256 prefix of the profile file it came from.
 *
 * Nothing here is typed in by hand. A profile that states no range yields null,
 * and the engine reports the gap instead of substituting a value.
 */
import traitsFile from "@/data/prediction-traits.json";

export type WaterClass = "freshwater" | "brackish" | "marine" | "hypersaline" | "alkaline" | "thermal" | "meltwater";

export interface TraitMatch {
  value: string;
  quote: string;
  url: string;
}

export interface NumericRange {
  min: number;
  max: number;
  quote: string;
  url: string;
}

export interface TaxonTrait {
  targetKey: string;
  name: string;
  gbifKey: number;
  status: "profiled";
  rank: string;
  globalRecords: number | null;
  citedClaims: number;
  fieldsWithSources: number;
  waterClasses: TraitMatch[];
  tempRange: NumericRange | null;
  salinityRange: NumericRange | null;
  bloomDocumented: boolean;
  toxinsDocumented: boolean;
  profileFile: string;
}

interface TraitsFile {
  generatedAt: string;
  builtFrom: string;
  rules: string[];
  counts: {
    profiles: number;
    withWaterClass: number;
    withTempRange: number;
    withSalinityRange: number;
    citedClaims: number;
  };
  problems: string[];
  taxa: (Omit<TaxonTrait, "status"> & { status: string; profileSha256: string })[];
}

const file = traitsFile as unknown as TraitsFile;

export const TRAITS_META = {
  generatedAt: file.generatedAt,
  builtFrom: file.builtFrom,
  counts: file.counts,
  problems: file.problems,
  rules: file.rules,
};

export const TRAITS: TaxonTrait[] = file.taxa.map((taxon) => ({ ...taxon, status: "profiled" as const }));

/** One trait row per target genus, so a genus with two accepted keys is not doubled. */
export const TRAIT_BY_TARGET: Record<string, TaxonTrait> = Object.fromEntries(
  TRAITS.map((trait) => [trait.targetKey, trait]),
);

const TRAIT_BY_KEY: Record<number, TaxonTrait> = Object.fromEntries(TRAITS.map((trait) => [trait.gbifKey, trait]));

export const traitForKey = (key: number): TaxonTrait | null => TRAIT_BY_KEY[key] ?? null;

export const PROFILED_TAXA: TaxonTrait[] = Object.values(TRAIT_BY_TARGET);
