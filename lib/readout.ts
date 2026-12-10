/**
 * The short written readout on a clicked point.
 *
 * The facts are the finished prediction object. Groq turns them into prose;
 * the template does the same job with no key. Neither path can move a score,
 * because the score is copied into the payload by the engine before this runs.
 */
import { GROQ_MODEL, GROQ_SYSTEM, groqKey, groqText } from "./groq";
import type { Prediction } from "./predict/types";

export interface PointReadout {
  text: string;
  source: "groq" | "template";
  model: string | null;
  cause: "ai-off" | "no-key" | "call-failed" | "rate-limited" | null;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_LIMIT = 200;

type CacheEntry = { expires: number; value: PointReadout };
const globalCache = globalThis as unknown as { __phycolensReadoutCache?: Map<string, CacheEntry> };
const cache: Map<string, CacheEntry> = globalCache.__phycolensReadoutCache ?? new Map();
globalCache.__phycolensReadoutCache = cache;

/** Deterministic prose. This is what a reader sees with no key, and the floor a model may not lower. */
export function templateReadout(prediction: Prediction): string {
  const parts: string[] = [];
  const { habitat, water, taxa, missing } = prediction;

  if (habitat.score10 == null) {
    parts.push(water.summary);
    parts.push("No habitat score is given, because a dry point or an incomplete water check is not a finding about algae.");
    if (missing.length) parts.push(`Missing: ${missing.map((entry) => entry.label).join(", ")}.`);
    return parts.join(" ");
  }

  parts.push(`${prediction.point.lat.toFixed(4)}, ${prediction.point.lon.toFixed(4)} is ${water.label.toLowerCase()}: ${habitat.sentence}.`);
  parts.push(
    `Exploratory Habitat Suitability Index ${habitat.score10.toFixed(1)}/10 — a weighted index, not a probability. Read it beside environmental suitability ${prediction.habitat.indices.environment.index == null ? "unavailable" : `${prediction.habitat.indices.environment.index.toFixed(1)}/10`}, occurrence evidence ${prediction.habitat.indices.occurrence.index == null ? "unavailable" : `${prediction.habitat.indices.occurrence.index.toFixed(1)}/10`} and evidence confidence ${prediction.habitat.indices.confidence.index ?? "unavailable"}/100.`,
  );

  const top = taxa.ranked.slice(0, 3);
  if (top.length) {
    parts.push(
      `The strongest candidates from the cached records and cited traits are ${top
        .map((taxon) => `${taxon.name} (${taxon.score10.toFixed(1)}/10 index)`)
        .join(", ")}.`,
    );
  } else {
    parts.push("No profiled taxon has a prior record or a matching trait here, so the ranking stays empty.");
  }

  parts.push(
    `Light is modelled PAR (${prediction.par.state === "modelled" ? prediction.par.source : "no PAR value"}), not UV. pH is not scored because no pH dataset is connected.`,
  );

  if (missing.length) {
    parts.push(`Missing: ${missing.map((entry) => entry.label).join(", ")}. Each gap lowers the score and no value is filled in.`);
  } else {
    parts.push("All six inputs have a real value.");
  }
  return parts.join(" ");
}

function factsFor(prediction: Prediction): string {
  const lines: string[] = [];
  const score = prediction.habitat.score10;
  lines.push(`Point: ${prediction.point.lat.toFixed(4)}, ${prediction.point.lon.toFixed(4)}${prediction.point.label ? ` (${prediction.point.label})` : ""}.`);
  lines.push(`Water: ${prediction.water.label}. ${prediction.water.summary}`);
  if (prediction.water.occurrencePct != null) lines.push(`JRC surface-water occurrence at the point: ${prediction.water.occurrencePct}%.`);
  if (prediction.water.months != null) lines.push(`JRC months of water: ${prediction.water.months}.`);
  lines.push(
    score == null
      ? "Exploratory Habitat Suitability Index: none. Do not write a score."
      : `Exploratory Habitat Suitability Index: ${score.toFixed(1)}/10 (${prediction.habitat.band}). It is a weighted heuristic index, never a probability. This is the only number you may write.`,
  );
  const indices = prediction.habitat.indices;
  lines.push(
    `Three separate numbers: environmental suitability ${indices.environment.index ?? "unavailable"}/10, occurrence evidence ${indices.occurrence.index ?? "unavailable"}/10, evidence confidence ${indices.confidence.index ?? "unavailable"}/100. You may call each high, middle or low in words, but write no digits for them.`,
  );
  lines.push(
    `Light: modelled PAR ${prediction.par.valueWm2 != null ? `${prediction.par.valueWm2} W/m²` : "unavailable"} (${prediction.par.state}, ${prediction.par.source}). Never call it UV, and never write the UV index as the light input.`,
  );
  lines.push(`Confidence: ${prediction.habitat.confidence}. ${prediction.habitat.confidenceNote}`);
  lines.push(`Inputs: ${prediction.inputs.map((input) => `${input.label} — ${input.display} [${input.state}]`).join("; ")}.`);
  if (prediction.missing.length) {
    lines.push(`Missing inputs, each with a published weight: ${prediction.missing.map((entry) => `${entry.label} (${entry.weight}%) — ${entry.reason}`).join("; ")}.`);
  } else {
    lines.push("No input is missing.");
  }
  const top = prediction.taxa.ranked.slice(0, 4);
  if (top.length) {
    lines.push(
      `Top taxa: ${top
        .map((taxon) => `${taxon.name} at ${taxon.score10.toFixed(1)}/10 index because ${taxon.reasons.slice(0, 2).join(" and ") || "its traits match"}${taxon.gaps.length ? `; gaps: ${taxon.gaps.join(", ")}` : ""}`)
        .join(". ")}.`,
    );
  } else {
    lines.push("No taxon is ranked for this point.");
  }
  if (prediction.prior) {
    lines.push(`Cached occurrence prior: ${prediction.prior.totalRecords} cleaned target-genus records within 250 km, ${prediction.prior.taxa.length} genera. This is sampling effort, not abundance.`);
  }
  lines.push(`Habitat density band from the habitat model (not a live bloom estimate): ${prediction.density.band ?? "none"}. ${prediction.density.sentence}`);
  lines.push(`Modelled algal kind: ${prediction.density.type.label ?? "none"}.`);
  lines.push("The density band is a model output, not a cell count. Do not write a cells-per-mL number. Do not describe a bloom probability, a bloom severity or a moderate bloom; those are separate live estimates and are not in these facts.");
  return lines.join("\n");
}

export async function pointReadout(
  prediction: Prediction,
  allowModel = true,
  /** Why the model is skipped. The route passes "ai-off" when the switch is off. */
  skipCause: "ai-off" | "rate-limited" = "ai-off",
): Promise<PointReadout> {
  const template = templateReadout(prediction);
  // This return is the gate: when AI mode is off, no Groq request is made.
  if (!allowModel) return { text: template, source: "template", model: null, cause: skipCause };

  const key = `${prediction.point.lat.toFixed(3)},${prediction.point.lon.toFixed(3)},${prediction.habitat.score10 ?? "none"}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const text = await groqText({
    system: GROQ_SYSTEM,
    user:
      `${factsFor(prediction)}\n\n` +
      "Write the readout in 3 short sentences for an experienced microalgae culturist: " +
      "(1) what algae are likely here and why, (2) what the water and conditions say, (3) what is missing. " +
      "Call the score the Exploratory Habitat Suitability Index; it is an index, not a probability, so never suggest a percentage chance. " +
      "Say whether occurrence evidence is high, middle or low; a perfect habitat can have no records. " +
      "Use only the taxa and facts listed above; do not add an ecological claim that is not in them. " +
      "Only the items in the Missing inputs list are missing. An input marked proxy is a stand-in measurement, not a gap. " +
      "Grey water in a satellite scene means no data or cloud cover, never clean water; do not mention a scene value that is not in the facts. " +
      "Cold water can still grow algae, so never call cold water sterile. " +
      "Never write the word bloom or describe a bloom probability, bloom severity or a moderate bloom; the density band is a habitat-model output, not a bloom forecast. " +
      "Do not write digits except the habitat score, exactly as given. Do not add any other number, species, source or measurement. " +
      "If the score is none, say there is no score and why.",
    maxTokens: 420,
    temperature: 0.3,
  });

  const value: PointReadout = text
    ? { text, source: "groq", model: GROQ_MODEL, cause: null }
    : { text: template, source: "template", model: null, cause: groqKey() ? "call-failed" : "no-key" };

  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}
