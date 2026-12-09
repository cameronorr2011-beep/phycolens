/**
 * Plain-words prose for the pages that are mostly numbers.
 *
 * These functions never compute anything. They take facts that already exist in
 * code or in the committed data and ask Groq to say them in words. Without a
 * key they return the deterministic template, so every surface still has text.
 */
import { EVIDENCE, EVIDENCE_META } from "./evidence";
import { GROQ_MODEL, GROQ_SYSTEM, groqText } from "./groq";
import { LANE_WEIGHTS, LOCATION_WEIGHTS, METHODOLOGY_VERSION, STRAIN_WEIGHTS } from "./scoring";
import { WEIGHTS, METHODOLOGY_VERSION as PREDICT_VERSION } from "./predict/engine";
import type { SpeciesProfile } from "./species/catalog";

export type ExplainKind = "methodology" | "evidence" | "species";

export interface ExplainedText {
  kind: ExplainKind;
  subject: string | null;
  text: string;
  source: "groq" | "template";
  model: string | null;
}

const CACHE_TTL_MS = 60 * 60 * 1000;
type CacheEntry = { expires: number; value: ExplainedText };
const globalCache = globalThis as unknown as { __phycolensExplainCache?: Map<string, CacheEntry> };
const cache: Map<string, CacheEntry> = globalCache.__phycolensExplainCache ?? new Map();
globalCache.__phycolensExplainCache = cache;

function cached(key: string, build: () => Promise<ExplainedText>): Promise<ExplainedText> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.value);
  return build().then((value) => {
    if (cache.size > 100) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  });
}

const listWeights = (entries: readonly { label?: string; key?: string; weight: number }[]) =>
  entries.map((entry) => `${entry.label ?? entry.key ?? "input"} ${entry.weight}`).join(", ");

const METHODOLOGY_FACTS =
  `PhycoLens rates a point out of 10 with two lanes. ` +
  `The /10 is 5.5 × location suitability (0 to 1) plus 4.5 × strain potential (0 to 1). ` +
  `The two lanes carry ${LANE_WEIGHTS.location} and ${LANE_WEIGHTS.strain} of the 100 points of lane weight; that 100 is the weight budget, not a score out of 100. ` +
  `Location suitability is built from ${listWeights(LOCATION_WEIGHTS)}. ` +
  `Strain potential is built from ${listWeights(STRAIN_WEIGHTS)}. ` +
  `Methodology version ${METHODOLOGY_VERSION}. ` +
  `The click prediction uses six weighted inputs (${listWeights(WEIGHTS)}) out of 100; a missing input is named, keeps its weight, and lowers the score instead of being guessed. ` +
  `Every input carries a source and a state: measured, derived, proxy, inferred or missing. ` +
  `A dry point gets no habitat score and no taxa. No value is invented to fill a gap, and a failed lookup is never shown as a finding. ` +
  `The text in this paragraph is written by Groq; it cannot change a score.`;

export function templateMethodology(): ExplainedText {
  return {
    kind: "methodology",
    subject: null,
    text:
      `The /10 is deterministic. Location suitability (${LANE_WEIGHTS.location} points) and strain potential (${LANE_WEIGHTS.strain} points) are combined from published weights, ` +
      `and the click prediction scores six inputs out of 100. An input with no value is listed, keeps its weight, and lowers the score. ` +
      `Nothing is interpolated, and a failed lookup is not a finding. Methodology version ${METHODOLOGY_VERSION}.`,
    source: "template",
    model: null,
  };
}

export function explainMethodology(): Promise<ExplainedText> {
  return cached("methodology", async () => {
    const text = await groqText({
      system: `${GROQ_SYSTEM} Write 4 short sentences for a scientist who wants the method, not marketing. Do not do arithmetic and do not recombine the weights: quote the formula exactly as given.`,
      user: `Facts:\n${METHODOLOGY_FACTS}\n\nExplain how the scores are made and what the gaps mean. Use only the numbers above, exactly as written.`,
      maxTokens: 460,
    });
    return text
      ? { kind: "methodology", subject: null, text, source: "groq", model: GROQ_MODEL }
      : templateMethodology();
  });
}

const EVIDENCE_FACTS =
  `${EVIDENCE.length} occurrence clusters from GBIF and OBIS, at a ${EVIDENCE_META.clusterRadiusKm} km cluster radius, ` +
  `${EVIDENCE_META.totalRecords.toLocaleString("en-US")} target-genus records in total, index generated ${EVIDENCE_META.generatedAt.slice(0, 10)}. ` +
  `The layer draws every cluster whose measured footprint touches the searched area, with no top-N cut. ` +
  `It is record evidence, not a suitability score: a cluster is a place where specimens were recorded, and its centre is a cluster centre, not a sampling station. ` +
  `Absence is a sampling gap, not proof that the water is empty.`;

export function templateEvidence(): ExplainedText {
  return {
    kind: "evidence",
    subject: null,
    text:
      `${EVIDENCE.length} GBIF and OBIS clusters hold ${EVIDENCE_META.totalRecords.toLocaleString("en-US")} target-genus records, clustered at ${EVIDENCE_META.clusterRadiusKm} km ` +
      `(index built ${EVIDENCE_META.generatedAt.slice(0, 10)}). The layer shows every cluster whose footprint touches the searched area. ` +
      `It is evidence of where specimens were recorded, not a suitability score, and an empty area is a sampling gap rather than proof of absence.`,
    source: "template",
    model: null,
  };
}

export function explainEvidence(): Promise<ExplainedText> {
  return cached("evidence", async () => {
    const text = await groqText({
      system: `${GROQ_SYSTEM} Write 3 short sentences that explain what the occurrence layer is and is not.`,
      user: `Facts:\n${EVIDENCE_FACTS}\n\nExplain the evidence layer for a reader who is about to trust it. Use only the numbers above.`,
      maxTokens: 380,
    });
    return text
      ? { kind: "evidence", subject: null, text, source: "groq", model: GROQ_MODEL }
      : templateEvidence();
  });
}

function speciesFacts(profile: SpeciesProfile): string {
  const name = profile.data.acceptedScientificName.value;
  const records = profile.data.globalGeoreferencedRecords.value;
  const countries = profile.data.countries.value?.length ?? 0;
  const claims: string[] = [];
  for (const [field, list] of Object.entries(profile.biology)) {
    for (const claim of list ?? []) {
      claims.push(`${field}: ${claim.statement} [${claim.citation.title}, ${claim.citation.publisher}]`);
    }
  }
  return [
    `Profile: ${name} (GBIF key ${profile.gbifKey}, target ${profile.targetKey}).`,
    `Status: ${profile.status}${profile.reviewed ? `, reviewed by ${profile.reviewer ?? "a reviewer"}` : ", not yet reviewed by a person"}.`,
    records != null ? `Global georeferenced records: ${records} across ${countries} countries.` : "No global record count.",
    profile.summary ? `Editorial summary: ${profile.summary.quote}` : "No editorial summary is stored.",
    claims.length ? `Cited biology: ${claims.slice(0, 8).join(" ")}` : "No cited biology claims are stored.",
  ].join("\n");
}

export function templateSpecies(profile: SpeciesProfile): ExplainedText {
  const name = profile.data.acceptedScientificName.value;
  const first = profile.summary?.quote ?? Object.values(profile.biology).flatMap((list) => list ?? [])[0]?.statement ?? null;
  return {
    kind: "species",
    subject: name,
    text:
      `${name} is one of the profiled target taxa. ` +
      (first ? `${first} ` : "") +
      (profile.status === "draft"
        ? "This profile is a draft: the statements are cited, but no person has reviewed it yet."
        : `Status: ${profile.status}.`),
    source: "template",
    model: null,
  };
}

export function explainSpecies(profile: SpeciesProfile): Promise<ExplainedText> {
  const name = profile.data.acceptedScientificName.value;
  return cached(`species:${profile.gbifKey}`, async () => {
    const text = await groqText({
      system: `${GROQ_SYSTEM} Write 4 short sentences about this species for a culturist. Distinguish cited fact from anything unknown.`,
      user: `Facts:\n${speciesFacts(profile)}\n\nWrite the field note. Do not add a species, a use or a measurement that is not above. If a field is empty, say it is not recorded.`,
      maxTokens: 460,
    });
    return text
      ? { kind: "species", subject: name, text, source: "groq", model: GROQ_MODEL }
      : templateSpecies(profile);
  });
}
