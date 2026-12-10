/**
 * The occurrence cells the map draws, read from the same static index the
 * browser uses. No live GBIF call, no raw-record dump, no personal fields.
 *
 * Each index cell is [latIndex, lonIndex, recordCount, topTaxonIndex,
 * topCountryIndex]; the point is the centre of its 0.5° square. The count is
 * what the map's tooltip shows. This module only formats that file.
 */
import indexFile from "@/public/occurrence-index.json";
import { cellCentre, type OccurrenceIndex } from "./occurrence-index";

const index = indexFile as unknown as OccurrenceIndex;

export interface OccurrenceCellRow {
  lat: number;
  lon: number;
  /** Georeferenced records aggregated into this 0.5° cell. */
  records: number;
  /** Most frequent target taxon in the cell, as the map shows it. */
  taxon: string;
  /** Target key for the same taxon, for a filter. */
  taxonKey: string | null;
  /** Most frequent country in the cell, when the records carry one. */
  country: string | null;
  cellDeg: number;
}

export interface OccurrenceExport {
  rows: OccurrenceCellRow[];
  /** Cell count in the index. */
  cells: number;
  /** Sum of the per-cell record counts (records with coordinates). */
  records: number;
  generatedAt: string;
  cellDeg: number;
  note: string;
}

let cached: OccurrenceExport | null = null;

export function occurrenceExport(): OccurrenceExport {
  if (cached) return cached;
  const cellDeg = index.cellDeg;
  const rows: OccurrenceCellRow[] = index.cells.map((cell) => {
    const [lat, lon] = cellCentre(cell, cellDeg);
    const taxon = index.taxa[cell[3]];
    const country = cell[4] >= 0 ? index.countries[cell[4]] : null;
    return {
      lat,
      lon,
      records: cell[2],
      taxon: taxon?.label ?? "target taxa",
      taxonKey: taxon?.key ?? null,
      country: country?.name ?? null,
      cellDeg,
    };
  });
  cached = {
    rows,
    cells: rows.length,
    records: rows.reduce((sum, row) => sum + row.records, 0),
    generatedAt: index.generatedAt,
    cellDeg,
    note: index.note,
  };
  return cached;
}
