import { readRecentBloomReadings } from "@/lib/bloom-history";
import { validLatLon } from "@/lib/geo";
import {
  csvFile,
  csvResponse,
  exportDate,
  exportError,
  round,
  type ExportProvenance,
} from "@/lib/export-files";

export const dynamic = "force-dynamic";

/**
 * The last clear NDCI readings for one point, in the same order and from the
 * same monthly route the click panel reads. This is the panel's five-reading
 * series as CSV, not a new 24-month read: a large read cannot finish inside one
 * request, so it is refused with a plain message instead of a timeout.
 */
const DEFAULT_MONTHS = 5;
const MAX_MONTHS = 8;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const format = (url.searchParams.get("format") ?? "csv").toLowerCase();
  if (format !== "csv") {
    return exportError(400, "The bloom history export is CSV only. Use format=csv.");
  }

  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return exportError(400, "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180).");
  }

  const rawMonths = url.searchParams.get("months");
  const months = rawMonths == null || rawMonths.trim() === "" ? DEFAULT_MONTHS : Number(rawMonths);
  if (!Number.isInteger(months) || months < 1) {
    return exportError(400, "months must be a whole number from 1 to 8.");
  }
  if (months > MAX_MONTHS) {
    return exportError(
      400,
      `The export can read at most ${MAX_MONTHS} monthly windows in one request; ${months} would time out. Ask for ${MAX_MONTHS} or fewer.`,
    );
  }

  const result = await readRecentBloomReadings(coords.lat, coords.lon, {
    count: months,
    maxMonths: months,
    baseUrl: url.origin,
  });
  const readings = result.readings;
  const exportedAt = new Date().toISOString();

  const provenance: ExportProvenance = {
    title: "Bloom history — clear NDCI readings",
    source:
      "Sentinel-2 L2A via Element84 Earth Search, NDCI from bands B04, B05 and B08 over JRC water pixels, " +
      "read through the app's own /api/bloom/history month route.",
    sourcePulledAt: exportedAt,
    exportedAt,
    cleaning:
      "One monthly window per month; the newest scene under 30% cloud with usable JRC water pixels is read. " +
      "A month with no clear scene is not a zero and is not a row here.",
    caveat:
      "NDCI is an optical proxy and the bloom probability is an estimate from past satellite colour, not a forecast. " +
      "The /10 Habitat Suitability Index is a weighted heuristic, not a probability. This is not a toxin test.",
    rows: readings.length,
    point: { lat: coords.lat, lon: coords.lon },
    notes: [
      `The panel shows the same last-${months} clear reading${months === 1 ? "" : "s"} for this point; this file adds no scene.`,
      "Cloud, no scene and no water pixels are reported in the panel, not written as zero NDCI rows.",
      ...(readings.length === 0
        ? [`No clear reading came back for this point in ${months} monthly window${months === 1 ? "" : "s"}; the file has provenance and the header only.`]
        : []),
      ...(result.error ? [`Some monthly windows did not answer: ${result.error}`] : []),
    ],
  };

  const body = csvFile(
    provenance,
    ["month", "date", "ndci"],
    readings.map((reading) => [reading.date.slice(0, 7), reading.date.slice(0, 10), round(reading.ndci, 3)]),
  );
  return csvResponse(body, `phycolens-bloom-history-${exportDate()}.csv`, "live");
}
