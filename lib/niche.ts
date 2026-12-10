/**
 * SPECIES NICHE VIEW — where a species' environment fits, and where it was
 * recorded. Two separate things, deliberately never merged.
 *
 * THE LAYER (environment)
 *   A 5° world grid built from NOAA World Ocean Atlas 2018 annual means:
 *   sea-surface salinity and sea-surface temperature. Both are the same two
 *   measured inputs the score uses. The third axis is the solar season, which
 *   is the same astronomical day-length term the score already computes
 *   (lib/geo.ts). The layer takes the LOWEST of the three axis scores, so one
 *   failed axis cannot be hidden behind two good ones. The weights of the
 *   headline index are not changed and are not used to make a new headline.
 *
 *   The area share is water-weighted: a 5° cell counts for cos(latitude) ×
 *   its water fraction, so a mostly-land square cannot be counted as full
 *   ocean. The map fades the same squares by the same fraction.
 *
 *   PAR strength and the nutrient proxy are not in the layer: neither has a
 *   global field this build can read, and inventing one is not allowed. pH,
 *   nitrate and phosphate remain unavailable everywhere.
 *
 * THE RECORDS
 *   Cleaned GBIF/OBIS records from the shipped harvest, passed through the
 *   same cleaner as the rest of the app (lib/occurrence-quality.ts): duplicates,
 *   genus-only rows and bad coordinates are removed. A record is a place
 *   someone sampled; it is not evidence of abundance and it is not a score.
 *
 * A species entry uses a published species-level range when the committed
 * profile has one (Tisochrysis lutea does), and its genus prior from
 * lib/genera.ts otherwise. The panel says which was used.
 */
import gridFile from "@/data/niche-grid.json";
import rawFile from "@/data/gbif-raw-occurrences.json";
import { GENUS_BY_ID, nicheMatch } from "./genera";
import { clamp, seasonDays } from "./geo";
import { cleanOccurrences } from "./occurrence-quality";
import type { CleanOccurrence } from "./occurrence-quality";
import { NICHE_SPECIES, nicheSpeciesById, nicheSpeciesByQuery, speciesNiche } from "./niche-species";
import type { NicheRange, NicheSpecies } from "./niche-species";

// The species list lives in lib/niche-species.ts, which imports no data, so the
// browser bundle can show the picker without the world grid or the harvest.
export { NICHE_SPECIES, nicheSpeciesById, nicheSpeciesByQuery, speciesNiche };
export type { NicheRange, NicheSpecies, NicheSpeciesKind } from "./niche-species";

export const NICHE_RESOLUTION_DEG = 5;

/** Above this fit a cell is called suitable. Half marks, stated in the panel. */
export const NICHE_SUITABLE_CUT = 0.5;

/** One axis is allowed to fall this low before the trapezoid gives up. */
const NICHE_FLOOR = 0.05;

/** Mean daylight hours over a year at any latitude is 12. */
const ANNUAL_MEAN_DAYLIGHT_HOURS = 12;

export interface NicheGridCell {
  lat: number;
  lon: number;
  sstC: number;
  salinityPsu: number;
  oneDegreeValues: number;
  /** 25 chars, south to north then west to east: "1" where the 1° cell has both values. */
  waterMask: string;
  waterCells: number;
  waterFraction: number;
}

export interface NicheGridFile {
  generatedAt: string;
  resolutionDeg: number;
  oneDegreeResolutionDeg: number;
  aggregation: string;
  source: {
    product: string;
    statistic: string;
    publisher: string;
    citation: string;
    salinity: { field: string; url: string; file: string };
    temperature: { field: string; url: string; file: string };
  };
  cells: NicheGridCell[];
  counts: { cells: number; assessed: number };
  limits: string[];
}

export const NICHE_GRID = gridFile as unknown as NicheGridFile;

/** The solar-season axis, identical in shape to the score's season subscore. */
export function nicheSeasonSub(lat: number): number {
  const season = seasonDays(lat);
  return clamp(
    0.7 * clamp((season - 60) / 260, NICHE_FLOOR, 1) + 0.3 * clamp(ANNUAL_MEAN_DAYLIGHT_HOURS / 14, NICHE_FLOOR, 1),
    NICHE_FLOOR,
    1,
  );
}

export interface NicheAxisScores {
  salinity: number;
  thermal: number;
  season: number;
}

export interface NicheFit {
  fit: number;
  /** The axis that set the fit. One of salinity, thermal, season. */
  limiting: keyof NicheAxisScores;
  parts: NicheAxisScores;
}

/**
 * Limiting-factor niche fit, 0–1. Salinity and temperature use the same soft
 * trapezoid membership as the score (lib/genera.ts); season uses the same
 * astronomical day-length proxy. The smallest axis wins.
 */
export function nicheFitRange(
  range: Pick<NicheRange, "salinityPsu" | "tempC">,
  lat: number,
  sstC: number,
  salinityPsu: number,
): NicheFit | null {
  const salinity = nicheMatch(salinityPsu, range.salinityPsu);
  const thermal = nicheMatch(sstC, range.tempC);
  if (salinity == null || thermal == null) return null;
  const parts: NicheAxisScores = { salinity, thermal, season: nicheSeasonSub(lat) };
  const limiting = (Object.keys(parts) as (keyof NicheAxisScores)[]).reduce((lowest, key) =>
    parts[key] < parts[lowest] ? key : lowest,
  );
  return { fit: round3(parts[limiting]), limiting, parts };
}

const grid = NICHE_GRID.cells;
const gridIndex = new Map<string, NicheGridCell>();
for (const cell of grid) gridIndex.set(cellKey(cell.lat, cell.lon), cell);

/** The grid cell containing a point, or null when the cell is land or missing. */
export function nicheCellAt(lat: number, lon: number): NicheGridCell | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const cellLat = clampCell(lat, -87.5, 87.5);
  const wrapped = ((lon + 180) % 360 + 360) % 360 - 180;
  const cellLon = clampCell(wrapped, -177.5, 177.5);
  return gridIndex.get(cellKey(cellLat, cellLon)) ?? null;
}

/** Fit for one species at one point, from the cell that contains it. */
export function nicheFitAt(speciesId: string, lat: number, lon: number): NicheFit | null {
  const species = nicheSpeciesById(speciesId);
  const cell = nicheCellAt(lat, lon);
  if (!species || !cell) return null;
  return nicheFitRange(speciesNiche(species), cell.lat, cell.sstC, cell.salinityPsu);
}

export interface NicheRecord {
  lat: number;
  lon: number;
  year: number | null;
  name: string;
  source: string;
  country: string | null;
  region: string | null;
  /** Fit of the grid cell the record falls in; null when there is no cell. */
  fit: number | null;
}

interface RawRecord {
  src?: string;
  genus?: string;
  scientificName?: string;
  lat?: number | null;
  lon?: number | null;
  year?: number | null;
  country?: string | null;
  region?: string | null;
  datasetKey?: string | null;
}

const raw = rawFile as unknown as { generatedAt: string; count: number; records: RawRecord[] };

let cleanedCache: { records: CleanOccurrence[]; report: ReturnType<typeof cleanOccurrences>["report"] } | null = null;

/** Every raw row cleaned once, by the same module the score uses. */
export function cleanedHarvest() {
  if (!cleanedCache) {
    cleanedCache = cleanOccurrences(
      raw.records.map((record) => ({
        src: record.src ?? null,
        genus: record.genus ?? "",
        scientificName: record.scientificName ?? null,
        lat: record.lat ?? null,
        lon: record.lon ?? null,
        year: record.year ?? null,
        datasetKey: record.datasetKey ?? null,
      })),
    );
  }
  return cleanedCache;
}

/** True when a cleaned record belongs to the species the user picked. */
function recordMatches(species: NicheSpecies, record: CleanOccurrence, rawRecord: RawRecord): boolean {
  if (species.binomial) {
    const name = (rawRecord.scientificName ?? "").trim().toLowerCase();
    return name.startsWith(species.binomial.toLowerCase());
  }
  return record.genus === species.genusId;
}

export function nicheRecords(species: NicheSpecies): { records: NicheRecord[]; kept: number; input: number } {
  const { records } = cleanedHarvest();
  const out: NicheRecord[] = [];
  for (const record of records) {
    const rawRecord = raw.records[record.index] ?? {};
    if (!recordMatches(species, record, rawRecord)) continue;
    const fit = nicheFitAt(species.id, record.lat, record.lon);
    out.push({
      lat: round3(record.lat),
      lon: round3(record.lon),
      year: record.year == null ? null : Math.round(record.year),
      name: (rawRecord.scientificName ?? species.label).trim(),
      source: (rawRecord.src ?? "GBIF").trim(),
      country: rawRecord.country ?? null,
      region: rawRecord.region ?? null,
      fit: fit == null ? null : fit.fit,
    });
  }
  const input = raw.records.reduce((count, entry) => count + (recordMatches(species, { genus: entry.genus ?? "" } as CleanOccurrence, entry) ? 1 : 0), 0);
  return { records: out, kept: out.length, input };
}

export interface NicheCellPoint {
  lat: number;
  lon: number;
  fit: number;
  band: "suitable" | "marginal" | "unsuitable";
  limiting: "salinity" | "thermal" | "season";
  /** Share of the 5° square that holds water, 0–1. The map fades by this. */
  waterFraction: number;
}

export function nicheLayer(species: NicheSpecies): NicheCellPoint[] {
  const out: NicheCellPoint[] = [];
  const range = speciesNiche(species);
  for (const cell of grid) {
    const fit = nicheFitRange(range, cell.lat, cell.sstC, cell.salinityPsu);
    if (!fit) continue;
    out.push({
      lat: cell.lat,
      lon: cell.lon,
      fit: fit.fit,
      band: fit.fit >= NICHE_SUITABLE_CUT ? "suitable" : fit.fit >= 0.3 ? "marginal" : "unsuitable",
      limiting: fit.limiting,
      waterFraction: cell.waterFraction,
    });
  }
  return out;
}

export interface NichePlace {
  label: string;
  records: number;
  lat: number;
  lon: number;
}

export interface NicheSummary {
  /** One plain sentence set a student can read. */
  text: string;
  suitableAreaPct: number | null;
  suitableCells: number;
  cellsAssessed: number;
  recordsChecked: number;
  recordsSuitable: number;
  recordsOutside: number;
  agreementPct: number | null;
  bestKnown: NichePlace[];
  niche: { salinityPsu: [number, number]; tempC: [number, number] };
}

export function nicheSummary(species: NicheSpecies, cells: NicheCellPoint[], records: NicheRecord[]): NicheSummary {
  const assessed = cells.length;
  let suitable = 0;
  let area = 0;
  let suitableArea = 0;
  for (const cell of cells) {
    // Each 5° square is counted for its water part only: latitude weight times
    // the share of its 25 one-degree cells that hold water.
    const weight = Math.cos((cell.lat * Math.PI) / 180) * cell.waterFraction;
    area += weight;
    if (cell.fit >= NICHE_SUITABLE_CUT) {
      suitable += 1;
      suitableArea += weight;
    }
  }
  const suitableAreaPct = area > 0 ? round1((suitableArea / area) * 100) : null;

  const checked = records.filter((record) => record.fit != null);
  const inSuitable = checked.filter((record) => (record.fit ?? 0) >= NICHE_SUITABLE_CUT).length;
  const outside = checked.length - inSuitable;
  const agreementPct = checked.length ? Math.round((inSuitable / checked.length) * 100) : null;

  const groups = new Map<string, { records: number; lat: number; lon: number }>();
  for (const record of records) {
    const label = [record.region, record.country].filter(Boolean).join(", ") || "place not named";
    const entry = groups.get(label) ?? { records: 0, lat: record.lat, lon: record.lon };
    entry.records += 1;
    groups.set(label, entry);
  }
  const bestKnown: NichePlace[] = [...groups.entries()]
    .map(([label, entry]) => ({ label, records: entry.records, lat: entry.lat, lon: entry.lon }))
    .sort((a, b) => b.records - a.records || a.label.localeCompare(b.label))
    .slice(0, 3);

  const range = speciesNiche(species);
  const niche = { salinityPsu: range.salinityPsu, tempC: range.tempC };

  const shareText =
    suitableAreaPct == null
      ? `No 5° ocean cell could be assessed for ${species.label}.`
      : `${suitableAreaPct >= 99.5 ? "Almost all" : "About"} ${suitableAreaPct.toFixed(1)}% of the assessed ocean area, counting each five-degree cell for its water part only, fits ${species.label} (${suitable} of ${assessed} cells).`;

  const bestText = bestKnown.length
    ? `The best-known places are ${bestKnown.map((place) => `${place.label} (${place.records} cleaned record${place.records === 1 ? "" : "s"})`).join(", ")}.`
    : `No cleaned ${species.kind === "species" ? "species" : "genus"} record exists in this harvest, so there is no "best known" place to name.`;

  const offGrid = records.length - checked.length;
  const offGridText =
    offGrid > 0
      ? ` (${offGrid} more kept record${offGrid === 1 ? " falls" : "s fall"} outside the 5° ocean grid)`
      : "";
  const agreeText = !checked.length
    ? "No kept record falls inside the 5° ocean grid, so the records cannot be compared with the layer."
    : outside === 0
      ? `All ${checked.length} cleaned records that fall in a 5° cell sit where the environment fits${offGridText}, so the records agree with the layer.`
      : inSuitable === 0
        ? `None of the ${checked.length} cleaned records that fall in a 5° cell sits where the environment fits${offGridText}, so the records and the layer disagree. Treat both with care.`
        : `${inSuitable} of ${checked.length} cleaned records (${agreementPct}%) sit where the environment fits${offGridText}, so ${
            (agreementPct ?? 0) >= 67 ? "the records mostly agree with the layer" : "the records and the layer partly disagree"
          }.`;

  return {
    text: `${shareText} ${bestText} ${agreeText} The layer is an annual climate average (WOA18, 1955–2017), not today's water, and records show where people sampled, not where the alga is common.`,
    suitableAreaPct,
    suitableCells: suitable,
    cellsAssessed: assessed,
    recordsChecked: checked.length,
    recordsSuitable: inSuitable,
    recordsOutside: outside,
    agreementPct,
    bestKnown,
    niche,
  };
}

export interface NichePayload {
  ok: true;
  species: NicheSpecies;
  grid: {
    resolutionDeg: number;
    generatedAt: string;
    product: string;
    statistic: string;
    publisher: string;
    citation: string;
    sourceUrls: { salinity: string; temperature: string };
    cellsAssessed: number;
    limits: string[];
  };
  cells: NicheCellPoint[];
  records: NicheRecord[];
  recordsKept: number;
  recordsRaw: number;
  summary: NicheSummary;
  notes: string[];
}

export function buildNichePayload(species: NicheSpecies): NichePayload {
  const cells = nicheLayer(species);
  const harvested = nicheRecords(species);
  const summary = nicheSummary(species, cells, harvested.records);

  return {
    ok: true,
    species,
    grid: {
      resolutionDeg: NICHE_GRID.resolutionDeg,
      generatedAt: NICHE_GRID.generatedAt,
      product: NICHE_GRID.source.product,
      statistic: NICHE_GRID.source.statistic,
      publisher: NICHE_GRID.source.publisher,
      citation: NICHE_GRID.source.citation,
      sourceUrls: { salinity: NICHE_GRID.source.salinity.url, temperature: NICHE_GRID.source.temperature.url },
      cellsAssessed: cells.length,
      limits: NICHE_GRID.limits,
    },
    cells,
    records: harvested.records,
    recordsKept: harvested.kept,
    recordsRaw: harvested.input,
    summary,
    notes: [
      "The layer answers a different question from the records: where the climate fits, and where people have found the alga. They are drawn separately and never combined into one number.",
      `Fit is the lowest of three axis scores: salinity ${summary.niche.salinityPsu[0]}–${summary.niche.salinityPsu[1]} PSU, temperature ${summary.niche.tempC[0]}–${summary.niche.tempC[1]} °C, and the solar season at that latitude. A cell counts as suitable at ${NICHE_SUITABLE_CUT} of 1 or more. ${speciesNiche(species).basis}`,
      "The area share is water-weighted: each 5° cell counts for cos(latitude) × its water fraction, taken from the same WOA18 files. A mostly-land square counts only for its water part, and the map fades it by the same fraction.",
      "PAR strength and the nutrient proxy are not in the layer: no global field is connected for either. pH, nitrate and phosphate remain unavailable.",
      `${
        species.niche
          ? "The range is the published species-level field range committed for this species."
          : `The range is the documented genus prior for ${GENUS_BY_ID[species.genusId]?.label ?? species.label}.`
      } No range is invented.`,
      "The layer is sea-surface only: for a freshwater genus, its sea fit is not its habitat.",
      "Records are cleaned: duplicate taxon-cell-day rows, genus-only rows and records with coordinate problems are removed. A record shows sampling effort, not abundance.",
    ],
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function cellKey(lat: number, lon: number): string {
  return `${lat.toFixed(1)}|${lon.toFixed(1)}`;
}

function clampCell(value: number, min: number, max: number): number {
  // Cell centres are 2.5 modulo 5 for both axes (…, −87.5, −82.5, …, 87.5).
  const snapped = Math.round((value - 2.5) / NICHE_RESOLUTION_DEG) * NICHE_RESOLUTION_DEG + 2.5;
  return Math.min(max, Math.max(min, snapped));
}
