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
import profile2638467 from "@/data/species/2638467.json";
import profile2638624 from "@/data/species/2638624.json";
import profile2638796 from "@/data/species/2638796.json";
import profile2640664 from "@/data/species/2640664.json";
import profile2641141 from "@/data/species/2641141.json";
import profile2641996 from "@/data/species/2641996.json";
import profile2642015 from "@/data/species/2642015.json";
import profile2668951 from "@/data/species/2668951.json";
import profile2687976 from "@/data/species/2687976.json";
import profile2688033 from "@/data/species/2688033.json";
import profile3192923 from "@/data/species/3192923.json";
import profile3193372 from "@/data/species/3193372.json";
import profile3194417 from "@/data/species/3194417.json";
import profile3201505 from "@/data/species/3201505.json";
import profile3202247 from "@/data/species/3202247.json";
import profile3202265 from "@/data/species/3202265.json";
import profile3202275 from "@/data/species/3202275.json";
import profile3202305 from "@/data/species/3202305.json";
import profile3202413 from "@/data/species/3202413.json";
import profile3202546 from "@/data/species/3202546.json";
import profile3205073 from "@/data/species/3205073.json";
import profile3207519 from "@/data/species/3207519.json";
import profile3215940 from "@/data/species/3215940.json";
import profile3217052 from "@/data/species/3217052.json";
import profile3217749 from "@/data/species/3217749.json";
import profile3218374 from "@/data/species/3218374.json";
import profile3218397 from "@/data/species/3218397.json";
import profile3219149 from "@/data/species/3219149.json";
import profile3219380 from "@/data/species/3219380.json";
import profile3219519 from "@/data/species/3219519.json";
import profile5271044 from "@/data/species/5271044.json";
import profile5271881 from "@/data/species/5271881.json";
import profile5428755 from "@/data/species/5428755.json";
import profile7402345 from "@/data/species/7402345.json";
import profile7453566 from "@/data/species/7453566.json";
import profile7662144 from "@/data/species/7662144.json";
import profile7679569 from "@/data/species/7679569.json";
import profile7781533 from "@/data/species/7781533.json";
import profile7790038 from "@/data/species/7790038.json";
import profile8224926 from "@/data/species/8224926.json";
import profile8327141 from "@/data/species/8327141.json";
import profile8378375 from "@/data/species/8378375.json";
import profile8996763 from "@/data/species/8996763.json";
import profile9516573 from "@/data/species/9516573.json";
import profile9623827 from "@/data/species/9623827.json";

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
  "2638467": profile2638467 as unknown as SpeciesProfile,
  "2638624": profile2638624 as unknown as SpeciesProfile,
  "2638796": profile2638796 as unknown as SpeciesProfile,
  "2640664": profile2640664 as unknown as SpeciesProfile,
  "2641141": profile2641141 as unknown as SpeciesProfile,
  "2641996": profile2641996 as unknown as SpeciesProfile,
  "2642015": profile2642015 as unknown as SpeciesProfile,
  "2668951": profile2668951 as unknown as SpeciesProfile,
  "2687976": profile2687976 as unknown as SpeciesProfile,
  "2688033": profile2688033 as unknown as SpeciesProfile,
  "3192923": profile3192923 as unknown as SpeciesProfile,
  "3193372": profile3193372 as unknown as SpeciesProfile,
  "3194417": profile3194417 as unknown as SpeciesProfile,
  "3201505": profile3201505 as unknown as SpeciesProfile,
  "3202247": profile3202247 as unknown as SpeciesProfile,
  "3202265": profile3202265 as unknown as SpeciesProfile,
  "3202275": profile3202275 as unknown as SpeciesProfile,
  "3202305": profile3202305 as unknown as SpeciesProfile,
  "3202413": profile3202413 as unknown as SpeciesProfile,
  "3202546": profile3202546 as unknown as SpeciesProfile,
  "3205073": profile3205073 as unknown as SpeciesProfile,
  "3207519": profile3207519 as unknown as SpeciesProfile,
  "3215940": profile3215940 as unknown as SpeciesProfile,
  "3217052": profile3217052 as unknown as SpeciesProfile,
  "3217749": profile3217749 as unknown as SpeciesProfile,
  "3218374": profile3218374 as unknown as SpeciesProfile,
  "3218397": profile3218397 as unknown as SpeciesProfile,
  "3219149": profile3219149 as unknown as SpeciesProfile,
  "3219380": profile3219380 as unknown as SpeciesProfile,
  "3219519": profile3219519 as unknown as SpeciesProfile,
  "5271044": profile5271044 as unknown as SpeciesProfile,
  "5271881": profile5271881 as unknown as SpeciesProfile,
  "5428755": profile5428755 as unknown as SpeciesProfile,
  "7402345": profile7402345 as unknown as SpeciesProfile,
  "7453566": profile7453566 as unknown as SpeciesProfile,
  "7662144": profile7662144 as unknown as SpeciesProfile,
  "7679569": profile7679569 as unknown as SpeciesProfile,
  "7781533": profile7781533 as unknown as SpeciesProfile,
  "7790038": profile7790038 as unknown as SpeciesProfile,
  "8224926": profile8224926 as unknown as SpeciesProfile,
  "8327141": profile8327141 as unknown as SpeciesProfile,
  "8378375": profile8378375 as unknown as SpeciesProfile,
  "8996763": profile8996763 as unknown as SpeciesProfile,
  "9516573": profile9516573 as unknown as SpeciesProfile,
  "9623827": profile9623827 as unknown as SpeciesProfile,
};

export const speciesIndex = indexFile as unknown as SpeciesIndex;

/** A profile by GBIF key, or null. Keys are strings, exactly as they arrive in a URL. */
export function speciesProfile(key: string): SpeciesProfile | null {
  return PROFILES[key] ?? null;
}

export function speciesKeys(): string[] {
  return Object.keys(PROFILES);
}
