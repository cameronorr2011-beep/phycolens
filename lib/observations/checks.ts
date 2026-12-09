/**
 * The deterministic review checks. No AI service, no key, no heuristics that
 * cannot be explained: every verdict below is a comparison a person could redo
 * by hand, and every one carries its evidence.
 *
 * A clean submission is stored as "unreviewed, auto-checked" and shows up
 * publicly. Anything ambiguous goes to the queue with its reasons, where a human
 * (or an agent reading the same JSON/CSV) can act on it.
 */
import type { Appearance, CheckEvidence, Measurements } from "./model";
import { metresBetween } from "./guard";
import type { ChlorophyllResult, WeatherSnapshot } from "./live";
import type { WaterLookup } from "./locate";

export interface AutoCheckInput {
  lat: number;
  lon: number;
  observedAt: string;
  submittedAt: string;
  note: string;
  appearance: Appearance | null;
  bloomVisible: boolean | null;
  severity: number | null;
  measurements: Measurements;
  photo: { hash: string; width: number; height: number; bytes: number; removed: string[] } | null;
  photoDuplicate: { id: string; observedAt: string } | null;
  nearDuplicate: { id: string; lat: number; lon: number; observedAt: string } | null;
  weather: WeatherSnapshot | null;
  chlorophyll: ChlorophyllResult | null;
  waterPoint: WaterLookup | null;
}

export interface AutoCheckResult {
  state: "auto-checked" | "queued";
  reasons: string[];
  evidence: CheckEvidence[];
}

const WEATHER_TOLERANCE_C = 3;

export function runAutoChecks(input: AutoCheckInput): AutoCheckResult {
  const evidence: CheckEvidence[] = [];
  const reasons: string[] = [];
  const flag = (check: string, detail: string, extra?: Partial<CheckEvidence>) => {
    evidence.push({ check, verdict: "flag", detail, ...extra });
    reasons.push(detail);
  };
  const pass = (check: string, detail: string, extra?: Partial<CheckEvidence>) =>
    evidence.push({ check, verdict: "pass", detail, ...extra });
  const skip = (check: string, detail: string) => evidence.push({ check, verdict: "skip", detail });

  // 1. Photo integrity and duplication.
  if (input.photo) {
    pass(
      "photo-metadata",
      `Photo re-encoded without metadata (${input.photo.removed.length} segment(s) removed: ${
        input.photo.removed.length ? input.photo.removed.join(", ") : "none present"
      }); ${input.photo.width}×${input.photo.height}, ${(input.photo.bytes / 1024).toFixed(0)} KB.`,
    );
    if (input.photoDuplicate) {
      flag("photo-duplicate", `This exact image was already submitted on ${input.photoDuplicate.observedAt.slice(0, 10)} (observation ${input.photoDuplicate.id}).`, {
        source: "content hash of the stripped bytes",
        date: input.photoDuplicate.observedAt,
      });
    } else {
      pass("photo-duplicate", "This image has not been submitted before.");
    }
  } else {
    skip("photo-metadata", "No photo attached.");
  }

  // 2. Coordinates must land on mapped water.
  if (!input.waterPoint) {
    skip("coordinate-in-water", "The water polygons could not be read, so the location was not judged.");
  } else if (input.waterPoint.inWater) {
    pass("coordinate-in-water", input.waterPoint.note, { source: input.waterPoint.source });
  } else if (input.waterPoint.nearestEdgeM != null && input.waterPoint.nearestEdgeM <= 300) {
    pass("coordinate-in-water", `Point is ${Math.round(input.waterPoint.nearestEdgeM)} m outside the mapped polygon — consistent with a shoreline or a generalised outline.`, {
      source: input.waterPoint.source,
    });
  } else {
    flag("coordinate-in-water", input.waterPoint.note, { source: input.waterPoint.source });
  }

  // 3. Reported weather must match the modelled weather for that point and hour.
  if (!input.weather || input.weather.airTempC == null) {
    skip("weather-match", "No modelled weather was available, so the weather claim was not judged.");
  } else if (input.measurements.airTempC == null) {
    skip("weather-match", "No air temperature was reported, so there is nothing to compare.");
  } else {
    const delta = Math.abs(input.measurements.airTempC - input.weather.airTempC);
    const detail = `Reported ${input.measurements.airTempC} °C, Open-Meteo ${input.weather.airTempC} °C for ${input.weather.time} — Δ ${delta.toFixed(1)} °C.`;
    if (delta <= WEATHER_TOLERANCE_C) pass("weather-match", detail, { source: input.weather.source, date: input.weather.time });
    else flag("weather-match", `${detail} That is outside the ${WEATHER_TOLERANCE_C} °C tolerance.`, { source: input.weather.source, date: input.weather.time });
  }

  if (input.weather?.waterTempC != null && input.measurements.waterTempC != null) {
    const delta = Math.abs(input.measurements.waterTempC - input.weather.waterTempC);
    const detail = `Reported water ${input.measurements.waterTempC} °C, marine model ${input.weather.waterTempC} °C — Δ ${delta.toFixed(1)} °C.`;
    if (delta <= WEATHER_TOLERANCE_C) pass("water-temperature-match", detail, { source: input.weather.source, date: input.weather.time });
    else flag("water-temperature-match", `${detail} That is outside the ${WEATHER_TOLERANCE_C} °C tolerance.`, { source: input.weather.source, date: input.weather.time });
  }

  // 4. Time sanity. The photo carries no metadata any more, by policy, so the
  //    only clocks we have are the observer's and ours.
  const observedMs = Date.parse(input.observedAt);
  const submittedMs = Date.parse(input.submittedAt);
  if (!Number.isFinite(observedMs) || !Number.isFinite(submittedMs)) {
    flag("time-sanity", "The observation time could not be parsed.");
  } else {
    const minutesAhead = (observedMs - submittedMs) / 60_000;
    const hoursOld = (submittedMs - observedMs) / 3_600_000;
    if (minutesAhead > 10) {
      flag("time-sanity", `Observed time is ${Math.round(minutesAhead)} minutes after submission, so it describes the future.`);
    } else if (hoursOld > 24 * 30) {
      flag("time-sanity", `Observed time is ${Math.round(hoursOld / 24)} days before submission.`);
    } else {
      pass(
        "time-sanity",
        `Observed ${new Date(observedMs).toISOString()}, submitted ${new Date(submittedMs).toISOString()} (${hoursOld <= 0 ? "same minute" : `${Math.round(hoursOld)} h apart`}). Photo metadata is removed on upload by policy, so EXIF cannot confirm the time and is not claimed to.`,
      );
    }
  }

  // 5. Appearance against chlorophyll — but only where chlorophyll exists.
  const green = input.appearance === "green" || input.appearance === "scummy" || input.bloomVisible === true;
  const clear = (input.appearance === "clear" || input.appearance === "opaque") && input.bloomVisible === false;
  if (!input.chlorophyll?.available || input.chlorophyll.medianMgM3 == null) {
    skip(
      "appearance-vs-chlorophyll",
      input.chlorophyll?.note ?? "No satellite chlorophyll at this point, so appearance was not cross-checked against it.",
    );
  } else {
    const chl = input.chlorophyll.medianMgM3;
    const detail = `Appearance "${input.appearance ?? "not stated"}", bloom ${input.bloomVisible == null ? "not stated" : input.bloomVisible ? "yes" : "no"}; satellite chlorophyll ${chl} mg/m³ on ${input.chlorophyll.date}.`;
    if (green && chl < 1) {
      flag("appearance-vs-chlorophyll", `${detail} A visible bloom with chlorophyll below 1 mg/m³ is a contradiction worth a look.`, {
        source: input.chlorophyll.dataset,
        date: input.chlorophyll.date,
      });
    } else if (clear && chl > 20) {
      flag("appearance-vs-chlorophyll", `${detail} Reported clear water with chlorophyll above 20 mg/m³ is a contradiction worth a look.`, {
        source: input.chlorophyll.dataset,
        date: input.chlorophyll.date,
      });
    } else {
      pass("appearance-vs-chlorophyll", detail, { source: input.chlorophyll.dataset, date: input.chlorophyll.date });
    }
  }

  // 6. Near-duplicate position and appearance.
  if (input.nearDuplicate) {
    const m = metresBetween(input.lat, input.lon, input.nearDuplicate.lat, input.nearDuplicate.lon);
    flag(
      "near-duplicate",
      `Another observation of the same appearance was submitted ${Math.round(m)} m away within the last 12 hours (${input.nearDuplicate.id}).`,
    );
  } else {
    pass("near-duplicate", "No matching observation within 25 m in the last 12 hours.");
  }

  return { state: reasons.length ? "queued" : "auto-checked", reasons, evidence };
}
