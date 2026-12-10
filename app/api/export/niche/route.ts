import { NICHE_GRID, NICHE_RESOLUTION_DEG, NICHE_SUITABLE_CUT, nicheLayer, nicheSpeciesByQuery } from "@/lib/niche";
import {
  compactProperties,
  csvFile,
  csvResponse,
  exportDate,
  exportError,
  geojsonFile,
  geojsonResponse,
  round,
  slug,
  type ExportProvenance,
  type GeoFeature,
} from "@/lib/export-files";

export const dynamic = "force-dynamic";

/**
 * The 5° climate-fit layer for one species, with the fit and the water fraction
 * of every cell. The cells are exactly the ones the map fades; no cell is
 * added, filled or recomputed differently here.
 */
const HEADER = ["species", "lat", "lon", "fit", "band", "limiting", "water_fraction"];

export async function GET(request: Request) {
  const url = new URL(request.url);
  const format = (url.searchParams.get("format") ?? "csv").toLowerCase();
  if (format !== "csv" && format !== "geojson") {
    return exportError(400, `Unknown format "${format}". Use format=csv or format=geojson.`);
  }

  const query = (url.searchParams.get("species") ?? "").trim();
  if (!query) return exportError(400, "Provide ?species=<id or name>.");
  const species = nicheSpeciesByQuery(query);
  if (!species) return exportError(404, `Unknown species "${query}". Use an id or name from the species panel.`);

  const cells = nicheLayer(species);
  const exportedAt = new Date().toISOString();
  const provenance: ExportProvenance = {
    title: `Species niche layer — ${species.label}`,
    source:
      `${NICHE_GRID.source.product}, ${NICHE_GRID.source.statistic}, published by ${NICHE_GRID.source.publisher}. ` +
      NICHE_GRID.source.citation,
    sourcePulledAt: NICHE_GRID.generatedAt,
    exportedAt,
    cleaning:
      "Each 5° cell is the mean of its valid 1° WOA18 values, kept only when both salinity and temperature have at least 3 valid values. " +
      "No value is filled. Fit is the lowest of the salinity, temperature and solar-season axis scores; " +
      `a cell is called suitable at ${NICHE_SUITABLE_CUT} of 1 or more.`,
    caveat:
      "The fit is a climate membership score from an annual 1955–2017 average, not today's water. " +
      "The /10 Habitat Suitability Index is a weighted heuristic, not a probability.",
    rows: cells.length,
    notes: [
      `${cells.length} 5° cells with a fit. The map's fade is the water fraction in this file.`,
      "The layer is sea-surface only; for a freshwater genus its sea fit is not its habitat.",
      "Each point is the centre of the 5° cell, not a measurement at that exact coordinate.",
    ],
  };

  const stamp = exportDate();
  const fileBase = `phycolens-niche-${slug(species.id)}-${stamp}`;
  if (format === "csv") {
    const body = csvFile(
      provenance,
      HEADER,
      cells.map((cell) => [
        species.label,
        round(cell.lat, 3),
        round(cell.lon, 3),
        round(cell.fit, 3),
        cell.band,
        cell.limiting,
        round(cell.waterFraction, 3),
      ]),
    );
    return csvResponse(body, `${fileBase}.csv`);
  }

  const features: GeoFeature[] = cells.map((cell) => ({
    type: "Feature",
    geometry: {
      type: "Point",
      coordinates: [round(cell.lon, 3) as number, round(cell.lat, 3) as number],
    },
    properties: compactProperties({
      species: species.label,
      fit: round(cell.fit, 3),
      band: cell.band,
      limiting: cell.limiting,
      waterFraction: round(cell.waterFraction, 3),
      resolutionDeg: NICHE_RESOLUTION_DEG,
    }),
  }));
  return geojsonResponse(geojsonFile(provenance, features), `${fileBase}.geojson`);
}
