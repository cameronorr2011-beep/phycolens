/**
 * The species and genus entries the niche view offers, and the range each one
 * is judged against. This file has no data imports, so a client component can
 * read it without pulling the world grid or the GBIF harvest into the browser.
 *
 * A species entry uses a published species-level range when one is committed
 * (currently only Tisochrysis lutea). Everything else uses the genus prior from
 * lib/genera.ts, and the panel says which was used.
 */
import { GENERA, GENUS_BY_ID } from "./genera";

export type NicheSpeciesKind = "species" | "genus";

export interface NicheSpecies {
  id: string;
  label: string;
  short: string;
  kind: NicheSpeciesKind;
  /** Niche prior from lib/genera.ts. A species uses its genus prior here. */
  genusId: string;
  /** Exact binomial prefix used to select this species' records. */
  binomial?: string;
  /** A published species-level range, when the committed profile has one. */
  niche?: { salinityPsu: [number, number]; tempC: [number, number]; basis: string };
  note: string;
}

const SPECIES_ENTRIES: NicheSpecies[] = [
  {
    id: "tisochrysis-lutea",
    label: "Tisochrysis lutea",
    short: "T. lutea",
    kind: "species",
    genusId: "tisochrysis",
    binomial: "Tisochrysis lutea",
    niche: {
      salinityPsu: [31.1, 40.7],
      tempC: [15.4, 27.0],
      basis:
        "Published field range from the committed profile: mean 35.9 ± 4.8 g/L salinity and 21.2 ± 5.8 °C across the ocean regions where T. lutea was detected (one standard error either side).",
    },
    note: "The strain Cameron cultures. This entry uses its published field range (mean ± 1 SE) rather than the wider genus prior.",
  },
  {
    id: "nannochloropsis-oculata",
    label: "Nannochloropsis oculata",
    short: "N. oculata",
    kind: "species",
    genusId: "nannochloropsis",
    binomial: "Nannochloropsis oculata",
    note: "The strain Cameron cultures. No species-level field range is committed, so this entry uses the Nannochloropsis genus prior; the profile cites 22–49 g/L for N. oceanica cultures.",
  },
];

const GENUS_ENTRIES: NicheSpecies[] = GENERA.map((genus) => ({
  id: `genus-${genus.id}`,
  label: genus.label,
  short: genus.short,
  kind: "genus",
  genusId: genus.id,
  note: `Genus entry: the niche range is the published genus prior (${genus.salinity[0]}–${genus.salinity[1]} PSU, ${genus.temp[0]}–${genus.temp[1]} °C). Records cover every species in the genus.`,
}));

/** The two named strains first, then the ten genera the app already lists. */
export const NICHE_SPECIES: NicheSpecies[] = [...SPECIES_ENTRIES, ...GENUS_ENTRIES];

export function nicheSpeciesById(id: string | null | undefined): NicheSpecies | null {
  if (!id) return null;
  return NICHE_SPECIES.find((entry) => entry.id === id) ?? null;
}

/**
 * Resolve a route query to an entry. The id is primary, but the panel's label
 * ("Tisochrysis lutea") and the short name ("T. lutea") also answer, so a
 * shared link with the readable name works the same as one with the id.
 */
export function nicheSpeciesByQuery(query: string | null | undefined): NicheSpecies | null {
  if (!query) return null;
  const byId = nicheSpeciesById(query);
  if (byId) return byId;
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  return (
    NICHE_SPECIES.find((entry) => entry.label.toLowerCase() === needle || entry.short.toLowerCase() === needle) ?? null
  );
}

export interface NicheRange {
  salinityPsu: [number, number];
  tempC: [number, number];
  basis: string;
}

/** The range a species entry is judged against: a published species range, or its genus prior. */
export function speciesNiche(species: NicheSpecies): NicheRange {
  if (species.niche) return { ...species.niche };
  const genus = GENUS_BY_ID[species.genusId];
  return {
    salinityPsu: genus.salinity,
    tempC: genus.temp,
    basis: `Genus niche prior for ${genus.label} from lib/genera.ts (${genus.salinity[0]}–${genus.salinity[1]} PSU, ${genus.temp[0]}–${genus.temp[1]} °C).`,
  };
}
