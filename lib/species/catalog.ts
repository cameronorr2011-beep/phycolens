/**
 * The species catalogue the API serves.
 *
 * Profiles live in data/species/<gbif-key>.json and are built by
 * scripts/build-species-profiles.mjs from GBIF plus hand-curated citations.
 * They are imported statically so the same files work in a Worker bundle and
 * locally: there is no filesystem lookup at request time.
 *
 * Nothing in this module writes, ranks or fills in a field. A profile whose
 * biology field is null is returned with null and its "no source found" note.
 */
import indexFile from "@/data/species/index.json";
import profile3218397 from "@/data/species/3218397.json";
import profile8996763 from "@/data/species/8996763.json";
import profile2638467 from "@/data/species/2638467.json";
import profile3201505 from "@/data/species/3201505.json";
import profile2687976 from "@/data/species/2687976.json";
import profile2638796 from "@/data/species/2638796.json";
import profile7790038 from "@/data/species/7790038.json";
import profile2688033 from "@/data/species/2688033.json";
import profile8378375 from "@/data/species/8378375.json";
import profile3202305 from "@/data/species/3202305.json";
import profile2642015 from "@/data/species/2642015.json";
import profile2640664 from "@/data/species/2640664.json";

export type SpeciesStatus = "draft" | "reviewed" | "disputed";

export const BIOLOGY_FIELDS = [
  "habitat",
  "salinityTolerance",
  "bloomPotential",
  "knownToxins",
  "aquacultureUse",
] as const;

export type BiologyField = (typeof BIOLOGY_FIELDS)[number];

export interface Citation {
  title: string;
  publisher: string;
  url: string;
  quote: string;
  retrievedAt: string;
}

export interface Claim {
  statement: string;
  citation: Citation;
}

export interface Sourced<T> {
  value: T;
  source: { name: string; url: string; retrievedAt: string };
  note?: string;
}

export interface TaxonomyRank {
  rank: string;
  name: string;
  key: number | null;
}

export interface SpeciesProfile {
  schemaVersion: number;
  gbifKey: number;
  targetKey: string;
  status: SpeciesStatus;
  reviewed: boolean;
  reviewer: string | null;
  reviewedAt: string | null;
  summary: { quote: string; citation: Citation } | null;
  data: {
    acceptedScientificName: Sourced<string>;
    canonicalName: Sourced<string>;
    authorship: Sourced<string | null>;
    rank: Sourced<string>;
    taxonomicStatus: Sourced<string | null>;
    commonNames: Sourced<{ name: string; language: string | null; source: string | null }[]>;
    taxonomyPath: Sourced<TaxonomyRank[]>;
    globalGeoreferencedRecords: Sourced<number | null>;
    countries: Sourced<{ code: string; name: string; records: number }[]>;
    topDatasets: Sourced<{ key: string; title: string | null; records: number }[]>;
  };
  biology: Record<BiologyField, Claim[] | null>;
  notes: string[];
}

export interface SpeciesIndexEntry {
  gbifKey: number;
  targetKey: string;
  scientificName: string;
  canonicalName: string;
  rank: string;
  status: SpeciesStatus;
  reviewed: boolean;
  globalGeoreferencedRecords: number | null;
  countryCount: number;
  citedClaims: number;
  biologyFieldsWithSources: number;
  path: string;
}

export interface SpeciesIndex {
  generatedAt: string;
  builtFrom: { taxaFile: string; citations: string };
  rules: string[];
  counts: {
    profiles: number;
    citedClaims: number;
    biologyFieldsWithSources: number;
    biologyFieldsNull: number;
  };
  taxa: SpeciesIndexEntry[];
}

const PROFILES: Record<string, SpeciesProfile> = {
  "3218397": profile3218397 as unknown as SpeciesProfile,
  "8996763": profile8996763 as unknown as SpeciesProfile,
  "2638467": profile2638467 as unknown as SpeciesProfile,
  "3201505": profile3201505 as unknown as SpeciesProfile,
  "2687976": profile2687976 as unknown as SpeciesProfile,
  "2638796": profile2638796 as unknown as SpeciesProfile,
  "7790038": profile7790038 as unknown as SpeciesProfile,
  "2688033": profile2688033 as unknown as SpeciesProfile,
  "8378375": profile8378375 as unknown as SpeciesProfile,
  "3202305": profile3202305 as unknown as SpeciesProfile,
  "2642015": profile2642015 as unknown as SpeciesProfile,
  "2640664": profile2640664 as unknown as SpeciesProfile,
};

export const speciesIndex = indexFile as unknown as SpeciesIndex;

/** A profile by GBIF key, or null. Keys are strings, exactly as they arrive in a URL. */
export function speciesProfile(key: string): SpeciesProfile | null {
  return PROFILES[key] ?? null;
}

export function speciesKeys(): string[] {
  return Object.keys(PROFILES);
}
