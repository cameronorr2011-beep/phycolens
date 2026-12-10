import { GENERA, GENUS_BY_ID, bestNicheMatch, nicheMatch, genusLabel } from "./genera";
import { clamp, dayLengthHours, round, seasonDays } from "./geo";
import { riskGuidance } from "./risk";
import { modelConfidence, type ConfidenceInput } from "./confidence";
import { nearestEvidence } from "./evidence";
import { occurrenceEvidenceSubscore } from "./occurrence-quality";
import type { SamplingEffort } from "./occurrence-quality";
import { parSubscore, type ParReading } from "./par";
import { INDEX_LABEL, INDEX_NOTE } from "./index-label";

export { INDEX_LABEL, INDEX_NOTE };
import type {
  Assessment,
  EnvironmentSnapshot,
  EvidenceKind,
  ProvenanceRow,
  ScoreLane,
  ScorePart,
  Site,
  SitePayload,
  StrainCandidate,
  SuitabilityIndex,
  SuitabilitySplit,
} from "./types";

export const METHODOLOGY_VERSION = "2.0.0";

/**
 * Weights, published on /methodology and shown on every score.
 * Location lane totals 55, strain lane totals 45 → 100.
 * Salinity and temperature are the only measured scenery inputs; light is a
 * modelled PAR value and nutrients are a proxy. pH is reported, not scored.
 */
export const LOCATION_WEIGHTS = [
  { key: "salinity", label: "Salinity fit", weight: 12 },
  { key: "thermal", label: "Temperature regime", weight: 12 },
  { key: "light", label: "PAR light availability", weight: 9 },
  { key: "nutrients", label: "Nutrient context (proxy)", weight: 8 },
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

/** The four environmental weights, renormalised for the environmental index. */
const ENVIRONMENT_WEIGHTS = [
  { key: "salinity", label: "Salinity", weight: 12 },
  { key: "thermal", label: "Temperature", weight: 12 },
  { key: "light", label: "PAR light", weight: 9 },
  { key: "nutrients", label: "Nutrients (proxy)", weight: 8 },
] as const;

interface EvidenceView {
  distanceKm: number;
  /** Cleaned records in the cell window (duplicates, genus-only and bad coordinates removed). */
  records: number;
  /** Raw records in the same window, before cleaning. */
  rawRecords: number;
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
  /** Effort in the cell and its eight neighbours, from lib/occurrence-quality.ts. */
  quality: SamplingEffort | null;
}

interface Resolved {
  value: number | null;
  source: string;
  evidence: EvidenceKind;
  timestamp?: string | null;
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
  /** PAR for this point, already resolved by lib/par.ts. */
  par?: ParReading | null;
  /**
   * Year used for record recency. Defaults to the current UTC year. Only a
   * validation script passes it, so a published test can be reproduced later.
   */
  nowYear?: number;
}

export function assess(input: AssessInput): Assessment {
  const { lat, lon, site, env, elevationM } = input;
  const nowYear = input.nowYear ?? new Date().getUTCFullYear();
  const nearest = site ? null : nearestEvidence(lat, lon, 300);
  const par = input.par ?? null;

  const evidence: EvidenceView | null = site
    ? {
        distanceKm: 0,
        records: site.quality ? site.quality.records : site.records ?? 0,
        rawRecords: site.records ?? 0,
        datasets: site.quality ? site.quality.datasets : site.datasetCount ?? 0,
        generaCount: Object.keys(site.genera ?? {}).length,
        genusMap: site.genera ?? {},
        latestYear: site.latestYear ?? null,
        label: site.name,
        radiusKm: site.radiusKm ?? null,
        salinityPsu: site.observedSalinityPsu ?? null,
        salinityObs: site.salinityObs ?? 0,
        waterTempC: site.observedTempC ?? null,
        tempObs: site.tempObs ?? 0,
        quality: site.quality ?? null,
      }
    : nearest
      ? {
          distanceKm: nearest.distanceKm,
          records: nearest.cluster.quality ? nearest.cluster.quality.records : nearest.cluster.records,
          rawRecords: nearest.cluster.records,
          datasets: nearest.cluster.quality ? nearest.cluster.quality.datasets : nearest.cluster.datasetCount,
          generaCount: Object.keys(nearest.cluster.genera).length,
          genusMap: nearest.cluster.genera,
          latestYear: nearest.cluster.latestYear,
          label: [nearest.cluster.region, nearest.cluster.country].filter(Boolean).join(", ") || "nearest recorded cluster",
          radiusKm: nearest.cluster.radiusKm,
          salinityPsu: nearest.cluster.salinityPsu,
          salinityObs: nearest.cluster.salinityObs,
          waterTempC: nearest.cluster.waterTempC,
          tempObs: nearest.cluster.waterTempObs,
          quality: nearest.cluster.quality ?? null,
        }
      : null;

  // ---- resolve physical inputs, each with an explicit provenance -------------
  const salinity: Resolved =
    site?.observedSalinityPsu != null
      ? {
          value: site.observedSalinityPsu,
          source: `measured — median of ${site.salinityObs ?? 0} salinity observations at this site`,
          evidence: "measured",
          timestamp: site.updatedAt,
        }
      : site?.salinityTypicalPsu != null
        ? {
            value: site.salinityTypicalPsu,
            source: `site record — ${site.salinityBasis ?? "editorial salinity estimate"}`,
            evidence: "inferred",
            timestamp: site.updatedAt,
          }
        : evidence?.salinityPsu != null
          ? {
              value: evidence.salinityPsu,
              source: `measured — median of ${evidence.salinityObs} sea-surface salinity observations in the nearest cluster (${evidence.distanceKm?.toFixed(0) ?? "0"} km away)`,
              evidence: "measured",
              timestamp: null,
            }
          : { value: null, source: "no salinity measurement for this point", evidence: "missing", timestamp: null };

  const siteTempMid = site?.tempMinC != null && site?.tempMaxC != null ? round((site.tempMinC + site.tempMaxC) / 2, 1) : null;
  const temperature: Resolved =
    site?.observedTempC != null
      ? {
          value: site.observedTempC,
          source: `measured — median of ${site.tempObs ?? 0} in-situ water temperatures`,
          evidence: "measured",
          timestamp: site.updatedAt,
        }
      : env?.current.waterTempC != null
        ? {
            value: env.current.waterTempC,
            source: "modelled — Open-Meteo Marine sea-surface temperature (now)",
            evidence: "modelled",
            timestamp: env.observedAt ?? env.fetchedAt,
          }
        : siteTempMid != null
          ? {
              value: siteTempMid,
              source: `site record — midpoint of the documented ${site?.tempMinC}–${site?.tempMaxC} °C range`,
              evidence: "inferred",
              timestamp: site?.updatedAt ?? null,
            }
          : env?.current.airTempC != null
            ? {
                value: env.current.airTempC,
                source: "proxy — Open-Meteo air temperature (no water temperature at this point)",
                evidence: "proxy",
                timestamp: env.observedAt ?? env.fetchedAt,
              }
            : { value: null, source: "no temperature data", evidence: "missing", timestamp: null };

  /**
   * pH is reported, never scored.
   *
   * Seven editorial sites carry a documented pH range, but no pH dataset is
   * connected and the range has no per-variable provenance row of its own. A
   * default or an editorial midpoint must not look like a measurement, so pH is
   * removed from every weighted term and shown as "data unavailable".
   */
  const ph: Resolved = {
    value: null,
    source: "pH: data unavailable — no pH dataset is connected, so pH is not scored",
    evidence: "missing",
    timestamp: null,
  };
  // The documented site range is still used for handling guidance only (below),
  // with its basis named there. It never enters the index.
  const documentedPh =
    site?.phMin != null && site?.phMax != null ? round((site.phMin + site.phMax) / 2, 1) : site?.phMin ?? site?.phMax ?? null;

  const waterType =
    site?.waterType ?? (salinity.value != null && salinity.value >= 70 ? "hypersaline" : salinity.value != null && salinity.value >= 27 ? "marine" : salinity.value != null && salinity.value >= 5 ? "brackish" : "unknown");

  const salMatch = bestNicheMatch(salinity.value, (g) => g.salinity);
  const tempMatch = bestNicheMatch(temperature.value, (g) => g.temp);

  // Genus fit is salinity + temperature only. pH used to be a third axis here;
  // with no pH source it is gone rather than silently averaged at a default.
  const genusFitValues = [salMatch.value, tempMatch.value].filter((v): v is number => v != null);
  const genusFit = genusFitValues.length ? genusFitValues.reduce((s, v) => s + v, 0) / genusFitValues.length : 0.4;

  // ---- light: PAR, measured or modelled, never UV ---------------------------
  const lightSub = parSubscore(par);
  const lightValue = lightSub ?? 0.05;
  const lightRaw =
    par?.parWm2 != null
      ? `${round(par.parWm2, 1)} W/m² PAR (${round(par.parUmol ?? 0, 0)} µmol m⁻² s⁻¹), modelled`
      : "no PAR value for this point";
  const lightEvidence: EvidenceKind = par?.parWm2 != null ? (par.state === "modelled" ? "modelled" : "measured") : "missing";

  // ---- nutrients (proxy, stated as such) -----------------------------------
  const discharge = env?.riverDischargeM3s ?? null;
  const precip = env?.today?.precipSumMm ?? null;
  const occurrenceDensity = evidence ? clamp(Math.log10(1 + evidence.records) / Math.log10(1 + 80)) : 0;
  const hasNutrientProxy = discharge != null || precip != null || Boolean(evidence);
  const nutrientSub = hasNutrientProxy
    ? clamp(
        0.42 * clamp((discharge ?? 0) / 250) + 0.33 * occurrenceDensity + 0.25 * clamp((precip ?? 0) / 20),
        0.08,
        1,
      )
    : 0.05;
  const nutrientRaw = [
    discharge != null ? `${round(discharge, 0)} m³/s modelled river discharge` : null,
    precip != null ? `${round(precip, 1)} mm precipitation today` : null,
    evidence ? `${evidence.records} algal records nearby` : null,
  ]
    .filter(Boolean)
    .join("; ") || "no nutrient proxy inputs";
  const nutrientEvidence: EvidenceKind = hasNutrientProxy ? "proxy" : "missing";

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
  // Occurrence evidence reads the cleaned count, the distinct datasets and the
  // published effort factor for the cell window. Raw record counts never enter
  // the index: they would reward a repeated survey more than a real habitat.
  const evidenceSub = occurrenceEvidenceSubscore({
    records: evidence?.records ?? 0,
    datasets: evidence?.datasets ?? 0,
    latestYear: evidence?.latestYear ?? null,
    nowYear,
    distanceKm: evidence?.distanceKm ?? null,
    effortFactor: evidence?.quality?.factor ?? null,
  });

  const extremeSal = salinity.value == null ? 0.2 : clamp((salinity.value - 40) / 240);
  const extremeTemp = temperature.value == null ? 0.15 : clamp((temperature.value - 28) / 35);
  // Ecology is salinity and temperature only. pH used to carry 0.28 of this
  // term; that weight is now split across the two inputs that have a source.
  const ecologySub = clamp(0.2 + 0.8 * (0.55 * extremeSal + 0.45 * extremeTemp));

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
    partOf(
      LOCATION_WEIGHTS[2],
      LANE_WEIGHTS.location,
      lightRaw,
      lightValue,
      lightEvidence,
      par?.parWm2 != null
        ? `Photosynthetically active radiation, daylight mean, scaled against ${200} W/m² (about 900 µmol m⁻² s⁻¹). ${par.state === "modelled" ? "Modelled, not measured." : ""}`
        : "No PAR value: the light term is floored and flagged. UV index is not used for algae.",
    ),
    partOf(
      LOCATION_WEIGHTS[3],
      LANE_WEIGHTS.location,
      nutrientRaw,
      nutrientSub,
      nutrientEvidence,
      "Proxy only: modelled river discharge, precipitation and nearby algal records stand in for measured nitrate and phosphate. Neither nutrient is measured here.",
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
        ? `${evidence.records} cleaned records (${Math.max(0, evidence.rawRecords - evidence.records)} removed), ${evidence.datasets} datasets, effort ${evidence.quality?.factor ?? "n/a"}, ${evidence.distanceKm === 0 ? "at site" : `${round(evidence.distanceKm, 0)} km away`}`
        : "no records within 300 km",
      evidenceSub,
      "measured",
      "Occurrence records measure sampling effort as much as abundance. Records are cleaned first (duplicates, genus-only and bad coordinates removed) and the term is discounted by effort in the cell and its eight neighbours — read this as 'someone looked here thoroughly', not 'this is a bloom'.",
    ),
    partOf(
      STRAIN_WEIGHTS[1],
      LANE_WEIGHTS.strain,
      `salinity ${salinity.value ?? "?"} PSU, ${temperature.value ?? "?"} °C, pH data unavailable`,
      ecologySub,
      "inferred",
      "Extremophile ecology prior: brine, thermal, soda and hypersaline habitats historically yield unusual isolates. pH is not an axis because no pH source exists.",
    ),
    partOf(
      STRAIN_WEIGHTS[2],
      LANE_WEIGHTS.strain,
      `best niche match ${Math.round(genusFit * 100)}%`,
      genusFit,
      "inferred",
      "Average of salinity and temperature membership against published niche priors for the ten target genera. pH priors exist in the table but are not scored.",
    ),
    partOf(
      STRAIN_WEIGHTS[3],
      LANE_WEIGHTS.strain,
      evidence ? `${evidence.records} records vs. ${Math.round(genusFit * 100)}% habitat fit` : "no records, habitat fit only",
      gapSub,
      "inferred",
      "Undersampled but plausible habitat — where a strain hunter adds the most value, and also where the index is least certain.",
    ),
  ];

  const location: ScoreLane = {
    key: "location",
    label: "Environmental terms",
    weight: LANE_WEIGHTS.location,
    score: laneScore(locationParts, LANE_WEIGHTS.location),
    parts: locationParts,
  };
  const strain: ScoreLane = {
    key: "strain",
    label: "Evidence and strain terms",
    weight: LANE_WEIGHTS.strain,
    score: laneScore(strainParts, LANE_WEIGHTS.strain),
    parts: strainParts,
  };

  const score = round(location.score * 5.5 + strain.score * 4.5, 1);

  // ---- the three numbers shown beside each other ---------------------------
  const envByKey = (key: string) => locationParts.find((p) => p.key === key) ?? null;
  const envParts = ENVIRONMENT_WEIGHTS.map((def) => ({ def, part: envByKey(def.key) }));
  const availableEnv = envParts.filter((entry) => entry.part != null && entry.part.evidence !== "missing");
  const envScore = availableEnv.length
    ? availableEnv.reduce((sum, entry) => sum + entry.def.weight * (entry.part?.sub ?? 0), 0) /
      availableEnv.reduce((sum, entry) => sum + entry.def.weight, 0)
    : null;

  const environment: SuitabilityIndex = {
    key: "environment",
    label: "Environmental suitability",
    index: envScore == null ? null : round(envScore * 10, 1),
    scale: 10,
    note:
      "Can the water and light support this organism? Built from salinity, temperature, PAR light and the nutrient proxy. A high value means the conditions fit; it says nothing about whether anyone has sampled here.",
    parts: envParts.map(({ def, part }) => ({
      label: def.label,
      value:
        part == null || part.sub == null
          ? "not available"
          : `${round(part.sub * 10, 1)}/10 · ${Math.round(def.weight)} of 41 weight`,
      state: part?.evidence ?? "missing",
    })),
  };

  const occIndex = round(evidenceSub * 10, 1);
  const occurrence: SuitabilityIndex = {
    key: "occurrence",
    label: "Occurrence evidence",
    index: occIndex,
    scale: 10,
    note: evidence
      ? "Has this genus actually been recorded here, after cleaning? Duplicate taxon-cell-day records, genus-only records and records with coordinate problems are removed, then the count is discounted by sampling effort in the cell and its eight neighbours. Sampling effort, not abundance."
      : "No GBIF or OBIS record of a target genus within 300 km. That is a sampling gap, not proof that nothing lives here.",
    parts: [
      {
        label: "Records after cleaning (3 × 3 window)",
        value: evidence ? `${evidence.records}` : "0",
        state: "measured",
      },
      {
        label: "Raw cluster records (map count)",
        value: evidence ? `${evidence.rawRecords}` : "0",
        state: "measured",
      },
      {
        label: "Sampling effort factor",
        value: evidence?.quality ? `${evidence.quality.factor} of 1 · ${evidence.quality.cells} cell${evidence.quality.cells === 1 ? "" : "s"}` : "not available",
        state: evidence?.quality ? "measured" : "missing",
      },
      {
        label: "Distinct datasets",
        value: evidence ? `${evidence.datasets}` : "0",
        state: "measured",
      },
      {
        label: "Latest record year",
        value: evidence?.latestYear != null ? `${evidence.latestYear}` : "no dated record",
        state: evidence?.latestYear != null ? "measured" : "missing",
      },
      {
        label: "Distance to nearest cluster",
        value: evidence ? (evidence.distanceKm === 0 ? "at this site" : `${round(evidence.distanceKm, 1)} km`) : "none within 300 km",
        state: evidence ? "measured" : "missing",
      },
    ],
  };

  const evidencePayload = {
    kind: (site?.kind ?? (evidence ? "data" : "community")) as NonNullable<SitePayload["kind"]>,
    sources: site?.sources ?? [],
    records: evidence && evidence.distanceKm <= 30 ? evidence.rawRecords : 0,
    datasetCount: evidence && evidence.distanceKm <= 30 ? evidence.datasets : 0,
    latestYear: evidence?.latestYear ?? null,
    radiusKm: evidence?.radiusKm ?? null,
    salinityObs: evidence?.salinityObs ?? 0,
    tempObs: evidence?.tempObs ?? 0,
    genera: evidence?.genusMap ?? {},
    // Confidence reads the cleaned effort, so a duplicated or thin cluster cannot
    // earn high confidence from its raw record count.
    quality: evidence && evidence.distanceKm <= 30 ? evidence.quality ?? null : null,
  };
  const evidenceConfidence = modelConfidence(evidencePayload as ConfidenceInput);

  const measuredWeight = [...locationParts, ...strainParts]
    .filter((p) => p.evidence === "measured")
    .reduce((sum, p) => sum + p.weight, 0);
  const confidence: SuitabilityIndex = {
    key: "confidence",
    label: "Evidence confidence",
    index: evidenceConfidence.model,
    scale: 100,
    note:
      "How good are the inputs? Record density after cleaning, source diversity, freshness, spatial precision, sampling effort, and how much of the score weight is measured rather than modelled or a proxy. This is confidence in the inputs, not in the habitat.",
    parts: [
      {
        label: "Measured share of score weight",
        value: `${Math.round(measuredWeight)}/100 points measured`,
        state: "measured",
      },
      {
        label: "Sampling effort factor",
        value: evidence?.quality ? `${evidence.quality.factor} of 1 · ${evidence.quality.datasetsPerCell} datasets per cell` : "no cleaned effort available",
        state: evidence?.quality ? "measured" : "missing",
      },
      {
        label: "Modelled or proxy weight",
        value: `${100 - Math.round(measuredWeight)}/100 points`,
        state: "measured",
      },
      { label: "Record density", value: `${evidence?.records ?? 0} cleaned records in the cell window`, state: "measured" },
      { label: "Source diversity", value: `${evidence?.datasets ?? 0} distinct datasets`, state: "measured" },
      {
        label: "Freshness",
        value: evidence?.latestYear != null ? `latest record ${evidence.latestYear}` : "no dated record",
        state: evidence?.latestYear != null ? "measured" : "missing",
      },
      {
        label: "Spatial precision",
        value: evidence?.radiusKm != null ? `cluster footprint ${evidence.radiusKm} km` : "named site, no cluster footprint",
        state: evidence?.radiusKm != null ? "measured" : "inferred",
      },
    ],
  };

  const suitability: SuitabilitySplit = { environment, occurrence, confidence };

  const candidates = buildCandidates({ salinity, temperature, evidence, waterType });
  const risks = riskGuidance({
    salinityPsu: salinity.value,
    salinitySource: salinity.source,
    ph: documentedPh,
    phSource:
      documentedPh == null
        ? "no documented pH"
        : "documented editorial site range used for handling guidance only; not a measurement and not scored",
    tempMaxC: site?.tempMaxC ?? temperature.value,
    waterType: String(waterType),
    kind: site?.kind ?? "community",
  });

  const caveats: string[] = [
    `${INDEX_LABEL} is a weighted heuristic from 0 to 10, not a probability. 8/10 is not an 80% chance of anything.`,
    "Environmental suitability, occurrence evidence and evidence confidence are shown separately on purpose; they can disagree.",
    "Occurrence records reflect where people sampled, not where algae are abundant; remote habitats are systematically under-recorded.",
    "The cached occurrence index is cleaned before scoring: duplicate taxon-cell-day records, genus-only records and records with coordinate problems are removed, and occurrence evidence and evidence confidence are discounted by sampling effort in the cell and its eight neighbours.",
    "Genus niche ranges are literature priors used as plausibility filters, not local measurements.",
    "pH is not scored: no pH dataset is connected, so the field reads 'data unavailable' rather than a default value.",
  ];
  if (salinity.evidence === "missing") caveats.push("Salinity is unknown for this point, so the salinity input is a flagged placeholder rather than data.");
  if (par?.parWm2 == null) caveats.push("No PAR value was available for this point, so the light term is floored and flagged rather than filled with a UV reading.");
  if (!env) caveats.push("No live environmental snapshot was available, so light, nutrients and temperature were scored from site data or neutral values.");
  if (site?.kind === "community") caveats.push("This site was added by the community and has not been independently verified.");

  const provenance: ProvenanceRow[] = [
    {
      variable: "Salinity",
      value: salinity.value != null ? `${salinity.value}` : "unavailable",
      unit: "PSU",
      source: salinity.source,
      state: salinity.evidence,
      timestamp: salinity.timestamp ?? null,
      weight: 12,
      note: salinity.value == null ? "No salinity measurement reached this point; the term is floored and flagged." : "Feeds the salinity fit weight and the environmental index.",
    },
    {
      variable: "Water temperature",
      value: temperature.value != null ? `${round(temperature.value, 1)}` : "unavailable",
      unit: "°C",
      source: temperature.source,
      state: temperature.evidence,
      timestamp: temperature.timestamp ?? null,
      weight: 12,
      note: "Feeds the thermal weight and the environmental index.",
    },
    {
      variable: "pH",
      value: "unavailable",
      unit: "pH units",
      source: "No pH dataset is connected. The seven editorial sites carry a documented range, but it has no per-variable provenance and is used for handling guidance only.",
      state: "missing",
      timestamp: null,
      weight: 0,
      note: "Removed from every weighted term. It was previously in genus fit and the extremophile term, where a default could look like a measurement.",
    },
    {
      variable: "PAR (light)",
      value: par?.parWm2 != null ? `${round(par.parWm2, 1)}` : "unavailable",
      unit: "W/m² (400–700 nm)",
      source: par?.source ?? "No PAR source answered",
      state: lightEvidence,
      timestamp: par?.observedAt ?? null,
      weight: 9,
      note:
        par?.parWm2 != null
          ? `${par.note} Daylight mean; the peak in the window was ${par.peakParWm2 ?? "?"} W/m².`
          : "No PAR value. UV index is a human-skin weighting and is not used as a substitute.",
    },
    {
      variable: "Nitrate",
      value: "no measurement",
      unit: "mg/L NO₃-N",
      source: "None connected. No keyless nitrate dataset is used by this build.",
      state: "missing",
      timestamp: null,
      weight: 0,
      note: "Not measured and not scored on its own; the nutrient term below is a proxy, labelled as one.",
    },
    {
      variable: "Phosphate",
      value: "no measurement",
      unit: "mg/L PO₄-P",
      source: "None connected. No keyless phosphate dataset is used by this build.",
      state: "missing",
      timestamp: null,
      weight: 0,
      note: "Not measured and not scored on its own; the nutrient term below is a proxy, labelled as one.",
    },
    {
      variable: "Nutrient context (proxy)",
      value: hasNutrientProxy ? `${round(nutrientSub, 2)}` : "unavailable",
      unit: "0–1 subscore",
      source: "Open-Meteo Flood modelled river discharge; Open-Meteo precipitation; cached GBIF/OBIS record density",
      state: nutrientEvidence,
      timestamp: env?.fetchedAt ?? null,
      weight: 8,
      note: "A stand-in for nitrate and phosphate, not a concentration. It is labelled proxy everywhere it appears.",
    },
    {
      variable: "Occurrence records",
      value: evidence ? `${evidence.records} cleaned of ${evidence.rawRecords}` : "0",
      unit: "records",
      source: evidence
        ? `GBIF + OBIS clustered index — ${evidence.label}, cleaned by lib/occurrence-quality.ts (${evidence.quality ? `effort ${evidence.quality.factor} over ${evidence.quality.cells} cells` : "no cleaned effort available"})`
        : "GBIF + OBIS clustered index, nothing within 300 km",
      state: "measured",
      timestamp: evidence?.latestYear != null ? `${evidence.latestYear}` : null,
      weight: 26,
      note: "18 points of occurrence evidence plus 8 points of sampling gap. Duplicates, genus-level records and bad coordinates are removed; the count is discounted by effort, not by abundance.",
    },
    {
      variable: "Solar season",
      value: `${season}`,
      unit: "days ≥ 10 h daylight",
      source: "Astronomical day length from latitude",
      state: "inferred",
      timestamp: new Date().toISOString().slice(0, 10),
      weight: 8,
      note: "Ice cover, turbidity and stratification are not included.",
    },
    {
      variable: "Elevation",
      value: elev != null ? `${round(elev, 0)}` : "unavailable",
      unit: "m",
      source: elev != null ? "AWS Terrain Tiles (DEM pixel under the point)" : "no terrain value",
      state: elev != null ? "measured" : "missing",
      timestamp: null,
      weight: 6,
      note: "Feeds the accessibility heuristic only.",
    },
  ];

  const summary = buildSummary({ score, environment, occurrence, confidence, salinity, temperature, evidence });

  return {
    lat,
    lon,
    score,
    indexLabel: INDEX_LABEL,
    indexNote: INDEX_NOTE,
    verdict: verdictFor(score),
    summary,
    location,
    strain,
    suitability,
    provenance,
    candidates,
    risks,
    caveats,
    evidenceConfidence,
    evidence: evidence
      ? {
          distanceKm: round(evidence.distanceKm, 1),
          records: evidence.records,
          rawRecords: evidence.rawRecords,
          duplicatesRemoved: Math.max(0, evidence.rawRecords - evidence.records),
          datasets: evidence.datasets,
          genera: evidence.generaCount,
          latestYear: evidence.latestYear,
          label: evidence.label,
          effort: evidence.quality,
        }
      : null,
    par: {
      valueWm2: par?.parWm2 ?? null,
      valueUmol: par?.parUmol ?? null,
      peakWm2: par?.peakParWm2 ?? null,
      state: lightEvidence,
      method: par?.method ?? "none",
      source: par?.source ?? "No PAR source answered",
      observedAt: par?.observedAt ?? null,
      note: par?.note ?? "No PAR reading was requested for this point.",
    },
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
  if (score >= 8) return "High index — strong candidate to sample";
  if (score >= 6.5) return "Elevated index — good candidate";
  if (score >= 5) return "Middle index — reasonable candidate, with caveats";
  if (score >= 3.5) return "Low index — weak candidate";
  return "Very low index — poor candidate";
}

function buildSummary(args: {
  score: number;
  environment: SuitabilityIndex;
  occurrence: SuitabilityIndex;
  confidence: SuitabilityIndex;
  salinity: Resolved;
  temperature: Resolved;
  evidence: EvidenceView | null;
}): string {
  const { score, environment, occurrence, confidence, salinity, temperature, evidence } = args;
  const bits: string[] = [];
  bits.push(
    `${INDEX_LABEL} ${score.toFixed(1)}/10 — a weighted heuristic, not a probability. Environmental suitability ${environment.index == null ? "unavailable" : `${environment.index.toFixed(1)}/10`}, occurrence evidence ${occurrence.index == null ? "unavailable" : `${occurrence.index.toFixed(1)}/10`}, evidence confidence ${confidence.index ?? "unavailable"}/100.`,
  );
  if (salinity.value != null) bits.push(`Water is about ${salinity.value} PSU at ${temperature.value != null ? `${round(temperature.value, 1)} °C` : "an unknown temperature"}.`);
  if (evidence && evidence.rawRecords > 0) {
    bits.push(
      `${evidence.records} cleaned algal records of ${evidence.rawRecords} raw (${evidence.datasets} datasets) sit ${evidence.distanceKm < 1 ? "at this point" : `${round(evidence.distanceKm, 0)} km away`}.`,
    );
  } else {
    bits.push("No algal occurrence records were found within 300 km, so this is a discovery-style bet rather than a confirmed habitat.");
  }
  return bits.join(" ");
}

function buildCandidates(args: {
  salinity: Resolved;
  temperature: Resolved;
  evidence: EvidenceView | null;
  waterType: unknown;
}): StrainCandidate[] {
  const { salinity, temperature, evidence, waterType } = args;
  const out: StrainCandidate[] = [];

  for (const g of GENERA) {
    // pH is not one of these axes: there is no pH source, so including a pH
    // prior would reward a value nobody measured.
    const parts = [nicheMatch(salinity.value, g.salinity), nicheMatch(temperature.value, g.temp)].filter(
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
