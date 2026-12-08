import { GENERA, GENUS_BY_ID, bestNicheMatch, nicheMatch, genusLabel } from "./genera";
import { clamp, dayLengthHours, round, seasonDays } from "./geo";
import { riskGuidance } from "./risk";
import { modelConfidence, type ConfidenceInput } from "./confidence";
import { nearestEvidence } from "./evidence";
import type {
  Assessment,
  EnvironmentSnapshot,
  EvidenceKind,
  ScoreLane,
  ScorePart,
  Site,
  SitePayload,
  StrainCandidate,
} from "./types";

export const METHODOLOGY_VERSION = "1.0.0";

/**
 * Weights, published on /methodology and shown on every score.
 * Location lane totals 55, strain lane totals 45 → 100.
 */
export const LOCATION_WEIGHTS = [
  { key: "salinity", label: "Salinity fit", weight: 12 },
  { key: "thermal", label: "Temperature regime", weight: 12 },
  { key: "light", label: "Light availability", weight: 9 },
  { key: "nutrients", label: "Nutrient context", weight: 8 },
  { key: "season", label: "Photosynthetic season", weight: 8 },
  { key: "access", label: "Accessibility", weight: 6 },
] as const;

export const STRAIN_WEIGHTS = [
  { key: "evidence", label: "Occurrence evidence", weight: 18 },
  { key: "ecology", label: "Extremophile ecology", weight: 10 },
  { key: "genusFit", label: "Target-genus fit", weight: 9 },
  { key: "gap", label: "Sampling gap", weight: 8 },
] as const;

export const LANE_WEIGHTS = { location: 55, strain: 45 } as const;

interface EvidenceView {
  distanceKm: number;
  records: number;
  datasets: number;
  generaCount: number;
  genusMap: Record<string, number>;
  latestYear: number | null;
  label: string;
  radiusKm: number | null;
  salinityPsu: number | null;
  salinityObs: number;
  waterTempC: number | null;
  tempObs: number;
}

interface Resolved {
  value: number | null;
  source: string;
  evidence: EvidenceKind;
}

function partOf(
  def: { key: string; label: string; weight: number },
  laneTotal: number,
  raw: string,
  sub: number,
  evidence: EvidenceKind,
  note: string,
): ScorePart {
  const s = clamp(sub);
  return {
    key: def.key,
    label: def.label,
    weight: def.weight,
    share: round((def.weight / laneTotal) * 100, 1),
    raw,
    sub: round(s, 3),
    contribution: round(def.weight * s, 2),
    evidence,
    note,
  };
}

const laneScore = (parts: ScorePart[], total: number) =>
  round(parts.reduce((sum, p) => sum + p.contribution, 0) / total, 4);

export interface AssessInput {
  lat: number;
  lon: number;
  site?: Site | null;
  env?: EnvironmentSnapshot | null;
  elevationM?: number | null;
  narrative?: string | null;
}

export function assess(input: AssessInput): Assessment {
  const { lat, lon, site, env, elevationM } = input;
  const nearest = site ? null : nearestEvidence(lat, lon, 300);

  const evidence: EvidenceView | null = site
    ? {
        distanceKm: 0,
        records: site.records ?? 0,
        datasets: site.datasetCount ?? 0,
        generaCount: Object.keys(site.genera ?? {}).length,
        genusMap: site.genera ?? {},
        latestYear: site.latestYear ?? null,
        label: site.name,
        radiusKm: site.radiusKm ?? null,
        salinityPsu: site.observedSalinityPsu ?? null,
        salinityObs: site.salinityObs ?? 0,
        waterTempC: site.observedTempC ?? null,
        tempObs: site.tempObs ?? 0,
      }
    : nearest
      ? {
          distanceKm: nearest.distanceKm,
          records: nearest.cluster.records,
          datasets: nearest.cluster.datasetCount,
          generaCount: Object.keys(nearest.cluster.genera).length,
          genusMap: nearest.cluster.genera,
          latestYear: nearest.cluster.latestYear,
          label: [nearest.cluster.region, nearest.cluster.country].filter(Boolean).join(", ") || "nearest recorded cluster",
          radiusKm: nearest.cluster.radiusKm,
          salinityPsu: nearest.cluster.salinityPsu,
          salinityObs: nearest.cluster.salinityObs,
          waterTempC: nearest.cluster.waterTempC,
          tempObs: nearest.cluster.waterTempObs,
        }
      : null;

  // ---- resolve physical inputs, each with an explicit provenance -------------
  const salinity: Resolved =
    site?.observedSalinityPsu != null
      ? {
          value: site.observedSalinityPsu,
          source: `measured — median of ${site.salinityObs ?? 0} salinity observations at this site`,
          evidence: "measured",
        }
      : site?.salinityTypicalPsu != null
        ? {
            value: site.salinityTypicalPsu,
            source: `site record — ${site.salinityBasis ?? "editorial salinity estimate"}`,
            evidence: "inferred",
          }
        : evidence?.salinityPsu != null
          ? {
              value: evidence.salinityPsu,
              source: `measured — median of ${evidence.salinityObs} sea-surface salinity observations in the nearest cluster (${evidence.distanceKm?.toFixed(0) ?? "0"} km away)`,
              evidence: "measured",
            }
          : env?.current.waterTempC != null
            ? {
                value: 35,
                source: "assumed open-ocean 35 PSU — no salinity measurement is available here",
                evidence: "inferred",
              }
            : { value: null, source: "no salinity data for this point", evidence: "missing" };

  const siteTempMid = site?.tempMinC != null && site?.tempMaxC != null ? round((site.tempMinC + site.tempMaxC) / 2, 1) : null;
  const temperature: Resolved =
    site?.observedTempC != null
      ? { value: site.observedTempC, source: `measured — median of ${site.tempObs ?? 0} in-situ water temperatures`, evidence: "measured" }
      : env?.current.waterTempC != null
        ? { value: env.current.waterTempC, source: "measured — Open-Meteo Marine sea-surface temperature (now)", evidence: "measured" }
        : siteTempMid != null
          ? { value: siteTempMid, source: `site record — midpoint of the documented ${site?.tempMinC}–${site?.tempMaxC} °C range`, evidence: "inferred" }
          : env?.current.airTempC != null
            ? { value: env.current.airTempC, source: "proxy — Open-Meteo air temperature (no water temperature at this point)", evidence: "proxy" }
            : { value: null, source: "no temperature data", evidence: "missing" };

  const phMid =
    site?.phMin != null && site?.phMax != null ? round((site.phMin + site.phMax) / 2, 1) : site?.phMin ?? site?.phMax ?? null;
  const ph: Resolved =
    phMid != null
      ? { value: phMid, source: "site record — editorial or community pH range", evidence: "inferred" }
      : { value: null, source: "no pH data for this point", evidence: "missing" };

  const waterType =
    site?.waterType ?? (salinity.value != null && salinity.value >= 70 ? "hypersaline" : salinity.value != null && salinity.value >= 27 ? "marine" : salinity.value != null && salinity.value >= 5 ? "brackish" : "unknown");

  const salMatch = bestNicheMatch(salinity.value, (g) => g.salinity);
  const tempMatch = bestNicheMatch(temperature.value, (g) => g.temp);
  const phMatch = bestNicheMatch(ph.value, (g) => g.ph);

  const genusFitValues = [salMatch.value, tempMatch.value, phMatch.value].filter((v): v is number => v != null);
  const genusFit = genusFitValues.length ? genusFitValues.reduce((s, v) => s + v, 0) / genusFitValues.length : 0.4;

  // ---- light ----------------------------------------------------------------
  const uvMax = env?.today?.uvMax ?? env?.current.uvIndex ?? null;
  const shortwave = env?.current.shortwaveWm2 ?? null;
  const lightValue = uvMax != null ? clamp(uvMax / 10, 0.08, 1) : shortwave != null ? clamp(shortwave / 900, 0.05, 1) : 0.35;
  const lightRaw = uvMax != null ? `${round(uvMax, 1)} peak UV index` : shortwave != null ? `${round(shortwave, 0)} W/m² shortwave now` : "no irradiance data";

  // ---- nutrients (proxy, stated as such) -----------------------------------
  const discharge = env?.riverDischargeM3s ?? null;
  const precip = env?.today?.precipSumMm ?? null;
  const occurrenceDensity = evidence ? clamp(Math.log10(1 + evidence.records) / Math.log10(1 + 80)) : 0;
  const nutrientSub = clamp(
    0.42 * clamp((discharge ?? 0) / 250) + 0.33 * occurrenceDensity + 0.25 * clamp((precip ?? 0) / 20),
    0.08,
    1,
  );
  const nutrientRaw = [
    discharge != null ? `${round(discharge, 0)} m³/s modelled river discharge` : null,
    precip != null ? `${round(precip, 1)} mm precipitation today` : null,
    evidence ? `${evidence.records} algal records nearby` : null,
  ]
    .filter(Boolean)
    .join("; ") || "no nutrient proxy inputs";
  const nutrientEvidence: EvidenceKind = discharge != null ? "measured" : "proxy";

  // ---- season (astronomy, not water temperature) ---------------------------
  const season = seasonDays(lat);
  const todayHours = env?.today?.daylightHours ?? dayLengthHours(lat, dayOfYear(new Date()));
  const seasonSub = clamp(0.7 * clamp((season - 60) / 260, 0.05, 1) + 0.3 * clamp(todayHours / 14), 0.05, 1);

  // ---- accessibility (heuristic, stated as such) --------------------------
  const elev = elevationM != null && Number.isFinite(elevationM) ? elevationM : null;
  const elevFactor = elev == null ? 0.6 : clamp(1 - Math.abs(elev) / 4000, 0.15, 1);
  const proximityFactor = evidence ? clamp(1 - evidence.distanceKm / 250, 0.1, 1) : 0.15;
  const waterFactor = ["marine", "meltwater"].includes(String(waterType)) ? 0.55 : 1;
  const accessSub = clamp(0.42 * elevFactor + 0.38 * proximityFactor + 0.2 * waterFactor, 0.05, 1);

  // ---- strain lane ---------------------------------------------------------
  const recordScore = evidence ? clamp(Math.log10(1 + evidence.records) / Math.log10(1 + 120)) : 0;
  const datasetScore = evidence ? clamp(evidence.datasets / 4) : 0;
  const nowYear = new Date().getUTCFullYear();
  const recencyScore = evidence?.latestYear ? clamp(1 - Math.max(0, nowYear - evidence.latestYear) / 20) : 0;
  const proximity = evidence ? clamp(1 - evidence.distanceKm / 300, 0.12, 1) : 0;
  const evidenceSub = clamp((0.58 * recordScore + 0.27 * datasetScore + 0.15 * recencyScore) * (0.45 + 0.55 * proximity));

  const extremeSal = salinity.value == null ? 0.2 : clamp((salinity.value - 40) / 240);
  const extremePh = ph.value == null ? 0.15 : clamp(Math.abs(ph.value - 8) / 3);
  const extremeTemp = temperature.value == null ? 0.15 : clamp((temperature.value - 28) / 35);
  const ecologySub = clamp(0.2 + 0.8 * (0.4 * extremeSal + 0.28 * extremePh + 0.32 * extremeTemp));

  const gapSub = clamp((1 - clamp((evidence?.records ?? 0) / 60)) * (0.4 + 0.85 * genusFit), 0.05, 1);

  const locationParts: ScorePart[] = [
    partOf(
      LOCATION_WEIGHTS[0],
      LANE_WEIGHTS.location,
      salinity.value != null ? `${salinity.value} PSU` : "unknown",
      salMatch.value ?? 0.35,
      salinity.evidence,
      salinity.value == null
        ? "No salinity input: neutral-poor value used and flagged."
        : `Best-fitting target genus: ${salMatch.genus?.label ?? "none"} (${salinity.source}).`,
    ),
    partOf(
      LOCATION_WEIGHTS[1],
      LANE_WEIGHTS.location,
      temperature.value != null ? `${round(temperature.value, 1)} °C` : "unknown",
      tempMatch.value ?? 0.35,
      temperature.evidence,
      temperature.value == null
        ? "No temperature input."
        : `Closest genus thermal niche: ${tempMatch.genus?.label ?? "none"} (${temperature.source}).`,
    ),
    partOf(LOCATION_WEIGHTS[2], LANE_WEIGHTS.location, lightRaw, lightValue, uvMax != null ? "measured" : "missing", "Peak UV index scaled against 10; below 1.5 is a genuinely light-limited site."),
    partOf(
      LOCATION_WEIGHTS[3],
      LANE_WEIGHTS.location,
      nutrientRaw,
      nutrientSub,
      nutrientEvidence,
      "Proxy only: modelled river discharge, precipitation and nearby algal records stand in for measured N/P. No global nutrient measurement is used.",
    ),
    partOf(
      LOCATION_WEIGHTS[4],
      LANE_WEIGHTS.location,
      `${season} days ≥ 10 h daylight; ${round(todayHours, 1)} h today`,
      seasonSub,
      "inferred",
      "Astronomical day length only — ice cover, water temperature and turbidity are not included.",
    ),
    partOf(
      LOCATION_WEIGHTS[5],
      LANE_WEIGHTS.location,
      elev != null ? `${round(elev, 0)} m elevation` : "elevation unknown",
      accessSub,
      "proxy",
      "Heuristic: elevation, distance to the nearest recorded site, and whether the point is open water. No road or boat-access dataset is used.",
    ),
  ];

  const strainParts: ScorePart[] = [
    partOf(
      STRAIN_WEIGHTS[0],
      LANE_WEIGHTS.strain,
      evidence
        ? `${evidence.records} records, ${evidence.datasets} datasets, ${evidence.distanceKm === 0 ? "at site" : `${round(evidence.distanceKm, 0)} km away`}`
        : "no records within 300 km",
      evidenceSub,
      "measured",
      "Occurrence records measure sampling effort as much as abundance — read this as 'someone looked here', not 'this is a bloom'.",
    ),
    partOf(
      STRAIN_WEIGHTS[1],
      LANE_WEIGHTS.strain,
      `salinity ${salinity.value ?? "?"} PSU, pH ${ph.value ?? "?"}, ${temperature.value ?? "?"} °C`,
      ecologySub,
      "inferred",
      "Extremophile ecology prior: soda, brine, thermal and hypersaline habitats historically yield unusual isolates.",
    ),
    partOf(
      STRAIN_WEIGHTS[2],
      LANE_WEIGHTS.strain,
      `best niche match ${Math.round(genusFit * 100)}%`,
      genusFit,
      "inferred",
      "Average of salinity/temperature/pH membership against published niche priors for the ten target genera.",
    ),
    partOf(
      STRAIN_WEIGHTS[3],
      LANE_WEIGHTS.strain,
      evidence ? `${evidence.records} records vs. ${Math.round(genusFit * 100)}% habitat fit` : "no records, habitat fit only",
      gapSub,
      "inferred",
      "Undersampled but plausible habitat — where a strain hunter adds the most value, and also where the score is least certain.",
    ),
  ];

  const location: ScoreLane = {
    key: "location",
    label: "Location suitability",
    weight: LANE_WEIGHTS.location,
    score: laneScore(locationParts, LANE_WEIGHTS.location),
    parts: locationParts,
  };
  const strain: ScoreLane = {
    key: "strain",
    label: "Strain potential",
    weight: LANE_WEIGHTS.strain,
    score: laneScore(strainParts, LANE_WEIGHTS.strain),
    parts: strainParts,
  };

  const score = round(location.score * 5.5 + strain.score * 4.5, 1);

  const candidates = buildCandidates({ salinity, temperature, ph, evidence, waterType });
  const risks = riskGuidance({
    salinityPsu: salinity.value,
    salinitySource: salinity.source,
    ph: ph.value,
    tempMaxC: site?.tempMaxC ?? temperature.value,
    waterType: String(waterType),
    kind: site?.kind ?? "community",
  });

  const caveats: string[] = [
    "This rating is model-inferred and deterministic: the same inputs always produce the same score. It is not a measurement.",
    "Occurrence records reflect where people sampled, not where algae are abundant; remote habitats are systematically under-recorded.",
    "Genus niche ranges are literature priors used as plausibility filters, not local measurements.",
  ];
  if (salinity.evidence === "missing") caveats.push("Salinity is unknown for this point, so the salinity input is a flagged placeholder rather than data.");
  if (!env) caveats.push("No live environmental snapshot was available, so light, nutrients and temperature were scored from site data or neutral values.");
  if (site?.kind === "community") caveats.push("This site was added by the community and has not been independently verified.");

  const evidencePayload = {
    kind: (site?.kind ?? (evidence ? "data" : "community")) as NonNullable<SitePayload["kind"]>,
    sources: site?.sources ?? [],
    records: evidence && evidence.distanceKm <= 30 ? evidence.records : 0,
    datasetCount: evidence && evidence.distanceKm <= 30 ? evidence.datasets : 0,
    latestYear: evidence?.latestYear ?? null,
    radiusKm: evidence?.radiusKm ?? null,
    salinityObs: evidence?.salinityObs ?? 0,
    tempObs: evidence?.tempObs ?? 0,
    genera: evidence?.genusMap ?? {},
  };
  const evidenceConfidence = modelConfidence(evidencePayload as ConfidenceInput);

  const summary = buildSummary({ score, location, strain, salinity, temperature, evidence, waterType });

  return {
    lat,
    lon,
    score,
    verdict: verdictFor(score),
    summary,
    location,
    strain,
    candidates,
    risks,
    caveats,
    evidenceConfidence,
    evidence: evidence
      ? {
          distanceKm: round(evidence.distanceKm, 1),
          records: evidence.records,
          datasets: evidence.datasets,
          genera: evidence.generaCount,
          latestYear: evidence.latestYear,
          label: evidence.label,
        }
      : null,
    inputs: {
      salinityPsu: salinity.value,
      salinitySource: salinity.source,
      temperatureC: temperature.value,
      temperatureSource: temperature.source,
      ph: ph.value,
      phSource: ph.source,
      elevationM: elev,
      waterType: String(waterType),
    },
    methodologyVersion: METHODOLOGY_VERSION,
    narrative: input.narrative ?? null,
  };
}

function dayOfYear(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  return Math.floor((date.getTime() - start) / 86_400_000);
}

function verdictFor(score: number): string {
  if (score >= 8) return "Exceptional candidate — go and sample it";
  if (score >= 6.5) return "Strong candidate";
  if (score >= 5) return "Reasonable candidate, with caveats";
  if (score >= 3.5) return "Weak candidate";
  return "Poor candidate";
}

function buildSummary(args: {
  score: number;
  location: ScoreLane;
  strain: ScoreLane;
  salinity: Resolved;
  temperature: Resolved;
  evidence: EvidenceView | null;
  waterType: unknown;
}): string {
  const { score, location, strain, salinity, temperature, evidence } = args;
  const bits: string[] = [];
  bits.push(
    `Scores ${score.toFixed(1)}/10: location ${Math.round(location.score * 100)}% and strain potential ${Math.round(strain.score * 100)}%, weighted ${LANE_WEIGHTS.location}/${LANE_WEIGHTS.strain}.`,
  );
  if (salinity.value != null) bits.push(`Water is about ${salinity.value} PSU at ${temperature.value != null ? `${round(temperature.value, 1)} °C` : "an unknown temperature"}.`);
  if (evidence && evidence.records > 0) {
    bits.push(`${evidence.records} algal records (${evidence.datasets} datasets) sit ${evidence.distanceKm < 1 ? "at this point" : `${round(evidence.distanceKm, 0)} km away`}.`);
  } else {
    bits.push("No algal occurrence records were found within 300 km, so this is a discovery-style bet rather than a confirmed habitat.");
  }
  return bits.join(" ");
}

function buildCandidates(args: {
  salinity: Resolved;
  temperature: Resolved;
  ph: Resolved;
  evidence: EvidenceView | null;
  waterType: unknown;
}): StrainCandidate[] {
  const { salinity, temperature, ph, evidence, waterType } = args;
  const out: StrainCandidate[] = [];

  for (const g of GENERA) {
    const parts = [nicheMatch(salinity.value, g.salinity), nicheMatch(temperature.value, g.temp), nicheMatch(ph.value, g.ph)].filter(
      (v): v is number => v != null,
    );
    const niche = parts.length ? parts.reduce((s, v) => s + v, 0) / parts.length : 0.3;
    const occ = evidence?.genusMap[g.id] ?? 0;
    const occScore = clamp(Math.log10(1 + occ) / Math.log10(26));
    const score = clamp(0.6 * niche + 0.4 * occScore);

    const reasons: string[] = [];
    if (occ > 0) reasons.push(`${occ} ${g.short} record${occ === 1 ? "" : "s"} in the nearest cluster`);
    if (salinity.value != null) {
      if (salinity.value >= g.salinity[0] && salinity.value <= g.salinity[1]) reasons.push(`salinity ${salinity.value} PSU inside its ${g.salinity[0]}–${g.salinity[1]} PSU range`);
      else if ((nicheMatch(salinity.value, g.salinity) ?? 0) > 0.2) reasons.push(`salinity ${salinity.value} PSU just outside ${g.salinity[0]}–${g.salinity[1]} PSU but within tolerance`);
    }
    if (temperature.value != null && (nicheMatch(temperature.value, g.temp) ?? 0) >= 0.6) {
      reasons.push(`${round(temperature.value, 1)} °C fits its ${g.temp[0]}–${g.temp[1]} °C window`);
    }
    if (ph.value != null && (nicheMatch(ph.value, g.ph) ?? 0) >= 0.6) {
      reasons.push(`pH ${ph.value} within ${g.ph[0]}–${g.ph[1]}`);
    }
    if (String(waterType) === "hypersaline" && g.id === "dunaliella") reasons.push("hypersaline habitat is the Dunaliella niche");
    if (String(waterType) === "alkaline" && g.id === "arthrospira") reasons.push("alkaline soda chemistry is the Arthrospira niche");
    if (reasons.length === 0) reasons.push("no measured input supports this genus here");

    if (score >= 0.24) {
      out.push({
        genusId: g.id,
        label: g.label,
        score: round(score, 2),
        band: score >= 0.65 ? "strong" : score >= 0.42 ? "possible" : "unlikely",
        reasons: reasons.slice(0, 4),
        niche: { salinity: g.salinity, temp: g.temp, ph: g.ph },
      });
    }
  }

  return out.sort((a, b) => b.score - a.score).slice(0, 5);
}

/** Convenience used by the site panel and API: candidate genera names only. */
export function candidateSummary(a: Assessment): string {
  const top = a.candidates.filter((c) => c.band !== "unlikely").slice(0, 2);
  return top.length ? top.map((c) => genusLabel(c.genusId)).join(", ") : "no strong genus match";
}

export const GENUS_REFERENCE = GENUS_BY_ID;
