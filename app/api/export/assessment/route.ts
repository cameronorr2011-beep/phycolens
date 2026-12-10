import { predictPoint } from "@/lib/predict/engine";
import { validLatLon } from "@/lib/geo";
import {
  csvFile,
  csvResponse,
  exportDate,
  exportError,
  jsonResponse,
  round,
  type ExportProvenance,
} from "@/lib/export-files";

export const dynamic = "force-dynamic";

/**
 * The current reading for one clicked point: the same prediction object the
 * click panel gets, plus provenance. This route calls the engine directly, so
 * no readout is written and no model is asked to word anything.
 *
 * A dry point is still a valid answer: the index is empty and the JSON says
 * why. A missing upstream stays missing; the route never fills a value.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const format = (url.searchParams.get("format") ?? "json").toLowerCase();
  if (format !== "json" && format !== "csv") {
    return exportError(400, `Unknown format "${format}". Use format=json or format=csv.`);
  }

  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return exportError(400, "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180).");
  }

  const rawNdci = url.searchParams.get("ndci");
  const parsedNdci = rawNdci == null || rawNdci.trim() === "" ? Number.NaN : Number(rawNdci);
  const rawSceneDate = url.searchParams.get("sceneDate");
  const sceneDate = rawSceneDate && /^\d{4}-\d{2}-\d{2}$/.test(rawSceneDate) ? rawSceneDate : null;
  const hints = Number.isFinite(parsedNdci) && Math.abs(parsedNdci) <= 1 ? { ndci: parsedNdci, sceneDate } : {};

  try {
    const prediction = await predictPoint(coords.lat, coords.lon, hints);
    if (prediction.ok !== true) {
      return exportError(502, "The assessment engine did not return a reading for this point.");
    }

    const provenance: ExportProvenance = {
      title: "Point assessment",
      source:
        "PhycoLens habitat engine (computed in code) with live keyless reads from Open-Meteo, NOAA POWER, " +
        "JRC Global Surface Water and OpenStreetMap. Sentinel-2 NDCI is used when the panel supplies it.",
      sourcePulledAt: prediction.point.checkedAt,
      exportedAt: new Date().toISOString(),
      cleaning: "None. Every input keeps its measured, modelled, proxy or missing state; no value is filled.",
      caveat:
        "The /10 Habitat Suitability Index is a weighted heuristic, not a probability, so 8/10 does not mean an 80% chance. " +
        "The bloom estimate is not a toxin test.",
      rows: 1,
      point: { lat: prediction.point.lat, lon: prediction.point.lon },
      notes: ["This is the same reading the click panel shows for this point; no extra site or model call is made."],
    };

    const stamp = exportDate();
    if (format === "json") {
      return jsonResponse(
        {
          ok: true,
          format: "phycolens-assessment-v1",
          provenance,
          assessment: prediction,
        },
        `phycolens-assessment-${stamp}.json`,
      );
    }

    const habitat = prediction.habitat;
    const indices = habitat.indices;
    const ranked = prediction.taxa?.ranked ?? [];
    const top = ranked[0] ?? null;
    const body = csvFile(
      provenance,
      [
        "lat",
        "lon",
        "checked_at",
        "index_10",
        "band",
        "index_label",
        "environment_10",
        "occurrence_10",
        "confidence_100",
        "confidence",
        "water_status",
        "top_taxon",
        "top_taxon_score_10",
        "taxa_count",
        "summary",
      ],
      [
        [
          round(prediction.point.lat, 5),
          round(prediction.point.lon, 5),
          prediction.point.checkedAt,
          round(habitat.score10, 1),
          habitat.band,
          habitat.indexLabel,
          round(indices?.environment?.index, 1),
          round(indices?.occurrence?.index, 1),
          round(indices?.confidence?.index, 1),
          habitat.confidence,
          prediction.water.status,
          top?.name ?? null,
          round(top?.score10, 1),
          ranked.length,
          habitat.sentence,
        ],
      ],
    );
    return csvResponse(body, `phycolens-assessment-${stamp}.csv`, "live");
  } catch (error) {
    return exportError(502, `Could not build the assessment for this point: ${(error as Error).message}`);
  }
}
