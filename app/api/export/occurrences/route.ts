import { occurrenceExport } from "@/lib/occurrence-export";
import {
  compactProperties,
  csvFile,
  csvResponse,
  exportDate,
  exportError,
  geojsonFile,
  geojsonResponse,
  round,
  type ExportProvenance,
  type GeoFeature,
} from "@/lib/export-files";

export const dynamic = "force-dynamic";

/**
 * The 0.5° occurrence cells behind the map, not a new occurrence harvest.
 *
 * The map draws these exact cells from public/occurrence-index.json. A row is
 * one cell: its centre, the number of georeferenced records in it, and the top
 * taxon and country the map shows. Individual record positions and observer
 * fields are deliberately not exported; the map does not show them.
 *
 * 12,000 is the map's own highest cell-draw cap at close zoom. The current
 * index is well below it; a future index above it is cut and the file says so.
 */
const MAX_CELLS = 12_000;
const HEADER = ["lat", "lon", "records", "taxon", "country", "cell_deg"];

export async function GET(request: Request) {
  const url = new URL(request.url);
  const format = (url.searchParams.get("format") ?? "csv").toLowerCase();
  if (format !== "csv" && format !== "geojson") {
    return exportError(400, `Unknown format "${format}". Use format=csv or format=geojson.`);
  }

  const taxonFilter = (url.searchParams.get("taxon") ?? "").trim().toLowerCase();
  const harvest = occurrenceExport();
  const matching = taxonFilter
    ? harvest.rows.filter(
        (row) => row.taxonKey === taxonFilter || row.taxon.toLowerCase().includes(taxonFilter),
      )
    : harvest.rows;
  const totalCells = matching.length;
  const rows =
    totalCells > MAX_CELLS
      ? [...matching].sort((a, b) => b.records - a.records).slice(0, MAX_CELLS)
      : matching;
  const truncated = rows.length < totalCells;
  const exportedAt = new Date().toISOString();

  const provenance: ExportProvenance = {
    title: "Occurrence records behind the map (0.5° cells)",
    source:
      "GBIF, filtered to the app's target taxa with coordinates and no geospatial issue, built into " +
      "public/occurrence-index.json for the map's occurrence layer.",
    sourcePulledAt: harvest.generatedAt,
    exportedAt,
    cleaning:
      "The map's own build rule: one 0.5° cell per occupied square, counting GBIF records with coordinates and " +
      "occurrenceStatus=PRESENT. No record-level deduplication or genus filter is applied to this file; " +
      "records without coordinates never become a dot.",
    caveat:
      "The /10 Habitat Suitability Index is a weighted heuristic, not a probability. A cell is presence evidence " +
      "from sampling, not abundance; an empty cell means no georeferenced record there, not that the alga is absent.",
    rows: rows.length,
    truncated,
    totalRows: truncated ? totalCells : undefined,
    notes: [
      `${harvest.cells} cells hold ${harvest.records.toLocaleString("en-US")} georeferenced records. Each row is one cell, not one record.`,
      "The map draws these same cells; it does not draw individual record positions.",
      "Country totals in the map include records without coordinates; this file does not.",
      ...(truncated
        ? [`Capped at ${MAX_CELLS} cells (the map's highest close-zoom draw cap); the index has ${totalCells}.`]
        : []),
    ],
  };

  const stamp = exportDate();
  if (format === "csv") {
    const body = csvFile(
      provenance,
      HEADER,
      rows.map((row) => [
        round(row.lat, 3),
        round(row.lon, 3),
        row.records,
        row.taxon,
        row.country,
        row.cellDeg,
      ]),
    );
    return csvResponse(body, `phycolens-occurrence-cells-${stamp}.csv`);
  }

  const features: GeoFeature[] = rows.map((row) => ({
    type: "Feature",
    geometry: {
      type: "Point",
      coordinates: [round(row.lon, 3) as number, round(row.lat, 3) as number],
    },
    properties: compactProperties({
      records: row.records,
      taxon: row.taxon,
      country: row.country,
      cellDeg: row.cellDeg,
    }),
  }));
  return geojsonResponse(geojsonFile(provenance, features), `phycolens-occurrence-cells-${stamp}.geojson`);
}
