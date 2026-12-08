/**
 * Niche priors for the ten target genera.
 *
 * These ranges are compiled from standard culturing/ecology references and are
 * used ONLY as plausibility filters. They are not measurements and they do not
 * replace site data. Every site score that uses them says so on the score.
 */

export type GenusGroup =
  | "Cyanobacteria"
  | "Chlorophyta"
  | "Eustigmatophyceae"
  | "Haptophyta"
  | "Rhodophyta"
  | "Trebouxiophyceae";

export interface GenusNiche {
  id: string;
  label: string;
  short: string;
  group: GenusGroup;
  /** PSU */
  salinity: [number, number];
  /** °C */
  temp: [number, number];
  ph: [number, number];
  water: string[];
  why: string;
  caution: string;
  refs: { label: string; url: string }[];
}

const ALGAEBASE = { label: "Guiry & Guiry — AlgaeBase", url: "https://www.algaebase.org" };
const RICHMOND_HU = {
  label: "Richmond & Hu (eds.) Handbook of Microalgal Culture, 2nd ed., Wiley-Blackwell 2013",
  url: "https://doi.org/10.1002/9781118567166",
};
const MATA = {
  label: "Mata, Martins & Caetano (2010) Microalgae for biodiesel production and other applications. Renew Sustain Energy Rev 14:217–232",
  url: "https://doi.org/10.1016/j.rser.2009.07.020",
};

export const GENERA: GenusNiche[] = [
  {
    id: "arthrospira",
    label: "Arthrospira (Spirulina)",
    short: "Arthrospira",
    group: "Cyanobacteria",
    salinity: [5, 150],
    temp: [18, 40],
    ph: [8.5, 11],
    water: ["alkaline", "hypersaline", "brackish"],
    why: "Soda-lake cyanobacterium with a long commercial history: phycocyanin, high pH and carbonate tolerance, and filamentous biomass that harvests easily by screen filtration.",
    caution: "Needs high pH and carbonate alkalinity; open ponds fail from grazing ciliates, dust contamination and pH crash. Wild isolates are often non-axenic — expect a consortium.",
    refs: [
      {
        label: "Cyanobacteria and cyanobacterial toxins in the alkaline-saline Lakes Natron and Momela, Tanzania",
        url: "https://www.suaire.sua.ac.tz/server/api/core/bitstreams/4e4b38e3-2eae-4c81-bda9-6a032dc3b123/content",
      },
      { label: "Vonshak (ed.) Spirulina platensis (Arthrospira): Physiology, Cell-biology and Biotechnology, Taylor & Francis 1997", url: "https://www.algaebase.org" },
    ],
  },
  {
    id: "chlorella",
    label: "Chlorella",
    short: "Chlorella",
    group: "Trebouxiophyceae",
    salinity: [0, 8],
    temp: [10, 38],
    ph: [5, 9.5],
    water: ["freshwater", "brackish"],
    why: "Fast-growing single cells, robust in freshwater and soil, the default chassis for protein and lutein work; many wild strains are thermotolerant and acid-tolerant.",
    caution: "Extremely contamination-prone in open culture; cell size around 3–6 µm makes harvesting the bottleneck unless flocculated or centrifuged.",
    refs: [RICHMOND_HU, MATA],
  },
  {
    id: "nannochloropsis",
    label: "Nannochloropsis",
    short: "Nannochloropsis",
    group: "Eustigmatophyceae",
    salinity: [10, 50],
    temp: [8, 32],
    ph: [6.5, 9.5],
    water: ["marine", "brackish"],
    why: "Marine oleaginous eustigmatophyte: EPA and lipid rich, 2–5 µm cells, and the backbone of rotifer and Artemia enrichment in hatcheries. Cameron already cultures N. oculata, so a wild relative is directly comparable.",
    caution: "Cell wall thickness limits digestibility and extraction without bead milling; cultures crash quickly if pH or CO₂ is unmanaged at high density.",
    refs: [MATA, ALGAEBASE],
  },
  {
    id: "dunaliella",
    label: "Dunaliella",
    short: "Dunaliella",
    group: "Chlorophyta",
    salinity: [40, 330],
    temp: [5, 42],
    ph: [6, 10.5],
    water: ["hypersaline", "marine", "alkaline"],
    why: "The most halotolerant eukaryotic alga known: grows from seawater to NaCl saturation and accumulates β-carotene and glycerol under stress. Excellent source of osmotolerance traits and carotenoid strains.",
    caution: "Requires high salinity to outcompete contaminants; evaporation shifts salinity fast, and saturated brine is aggressively corrosive to metals.",
    refs: [
      { label: "Oren A. (2014) The ecology of Dunaliella in high-salt environments. J Biol Res-Thessaloniki 21:23", url: "https://doi.org/10.1186/s40709-014-0023-y" },
      { label: "Borowitzka M.A. (2013) Dunaliella: biology, production and markets (in Handbook of Microalgal Culture)", url: "https://doi.org/10.1002/9781118567166" },
    ],
  },
  {
    id: "haematococcus",
    label: "Haematococcus",
    short: "Haematococcus",
    group: "Chlorophyta",
    salinity: [0, 8],
    temp: [8, 28],
    ph: [6, 9],
    water: ["freshwater"],
    why: "The astaxanthin specialist: green motile cells turn red cysts under nitrogen stress and high light. Wild isolates from temporary rock pools are often more stress-tolerant than culture-collection strains.",
    caution: "Slow and contamination-prone; two-stage culture (green biomass, then red cyst induction) is essentially mandatory, and cysts are hard to break for extraction.",
    refs: [
      { label: "Boussiba S. (2000) Carotenogenesis in Haematococcus pluvialis. Physiologia Plantarum 108:111–117", url: "https://doi.org/10.1034/j.1399-3054.2000.108002111.x" },
      RICHMOND_HU,
    ],
  },
  {
    id: "porphyridium",
    label: "Porphyridium",
    short: "Porphyridium",
    group: "Rhodophyta",
    salinity: [10, 60],
    temp: [12, 32],
    ph: [6.5, 9],
    water: ["marine", "brackish", "hypersaline"],
    why: "Unicellular red alga that excretes sulfated exopolysaccharides and phycoerythrin into the medium — a strain with real value in cosmetics and immunology adjuvants.",
    caution: "Exopolysaccharide makes cultures viscous and fouling; light penetration collapses at moderate density, so thin-panel reactors work better than deep ponds.",
    refs: [RICHMOND_HU, ALGAEBASE],
  },
  {
    id: "tetraselmis",
    label: "Tetraselmis",
    short: "Tetraselmis",
    group: "Chlorophyta",
    salinity: [5, 50],
    temp: [8, 32],
    ph: [6.5, 9.5],
    water: ["marine", "brackish", "hypersaline"],
    why: "Motile marine flagellate, 6–12 µm, widely used as live feed and in outdoor halophile ponds; high protein and good settleability with flocculants.",
    caution: "Motility and a cell wall make it robust but grazing pressure is high; dense batch cultures need mixing and CO₂.",
    refs: [MATA, ALGAEBASE],
  },
  {
    id: "tisochrysis",
    label: "Tisochrysis / Isochrysis",
    short: "Tisochrysis",
    group: "Haptophyta",
    salinity: [20, 40],
    temp: [4, 30],
    ph: [7.5, 9],
    water: ["marine"],
    why: "The aquaculture workhorse: DHA-rich haptophyte used for bivalve and fish larvae. Cameron cultures Tisochrysis lutea; wild relatives from cold, high-light coastal water are the interesting comparison.",
    caution: "Poor shelf stability and sensitive to handling and temperature spikes; cultures are usually maintained as continuous low-density chemostats rather than batch ponds.",
    refs: [{ label: "Cameron Orr — Orr Biologicals live culture practice (T. lutea, N. oculata)", url: "https://orrbiologicals.com" }, ALGAEBASE],
  },
  {
    id: "botryococcus",
    label: "Botryococcus",
    short: "Botryococcus",
    group: "Trebouxiophyceae",
    salinity: [0, 5],
    temp: [5, 32],
    ph: [6, 9.5],
    water: ["freshwater", "brackish"],
    why: "Colonial green alga that excretes long-chain hydrocarbons — the classic model for direct algal oil. Slow growing, but the extracellular matrix is a genuinely unusual trait.",
    caution: "Notoriously slow: doubling times are measured in days, and the hydrocarbon-rich matrix makes it hard to harvest and easy to contaminate.",
    refs: [
      { label: "Metzger & Largeau (2005) Botryococcus braunii: a rich source for hydrocarbons. Appl Microbiol Biotechnol 66:486–496", url: "https://doi.org/10.1007/s00253-004-1779-z" },
      ALGAEBASE,
    ],
  },
  {
    id: "scenedesmus",
    label: "Scenedesmus",
    short: "Scenedesmus",
    group: "Chlorophyta",
    salinity: [0, 8],
    temp: [10, 38],
    ph: [5.5, 9.5],
    water: ["freshwater", "brackish"],
    why: "Four-celled coenobia, very fast growth, tolerant of high ammonia and warm water. One of the most practical genera for wastewater-coupled biomass and protein.",
    caution: "Colonial morphology breaks down under stress; grazing and fungal infection are common in outdoor cultures.",
    refs: [MATA, RICHMOND_HU],
  },
];

export const GENUS_BY_ID: Record<string, GenusNiche> = Object.fromEntries(GENERA.map((g) => [g.id, g]));

export const genusLabel = (id: string): string => GENUS_BY_ID[id]?.label ?? id;

/** Soft trapezoid membership: 1 inside the range, tapering outside, 0.05 beyond. */
export function nicheMatch(value: number | null | undefined, range: [number, number]): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const [lo, hi] = range;
  if (value >= lo && value <= hi) return 1;
  const width = Math.max(hi - lo, 1);
  const margin = Math.max(width * 0.5, 2.5);
  const dist = value < lo ? lo - value : value - hi;
  if (dist >= margin) return 0.05;
  return Math.round((1 - 0.85 * (dist / margin)) * 100) / 100;
}

export function bestNicheMatch(
  value: number | null | undefined,
  pick: (g: GenusNiche) => [number, number],
): { value: number | null; genus: GenusNiche | null } {
  if (value == null) return { value: null, genus: null };
  let best: { value: number; genus: GenusNiche } | null = null;
  for (const g of GENERA) {
    const m = nicheMatch(value, pick(g));
    if (m == null) continue;
    if (!best || m > best.value) best = { value: m, genus: g };
  }
  return best ?? { value: null, genus: null };
}
