import type { RiskItem } from "./types";

export interface RiskInput {
  salinityPsu: number | null;
  salinitySource: string;
  ph: number | null;
  /** Where the pH came from. It is never a scored input; handling guidance only. */
  phSource?: string;
  tempMaxC: number | null;
  waterType: string;
  kind: string;
}

/**
 * Handling / corrosion guidance derived by explicit rules from the environment.
 * This is general culturing and materials engineering guidance, not a site
 * inspection: sealed by the "basis" string shown with each item.
 */
export function riskGuidance(input: RiskInput): RiskItem[] {
  const items: RiskItem[] = [];
  const sal = input.salinityPsu;
  const wt = (input.waterType || "unknown").toLowerCase();
  const ph = input.ph;

  if (sal == null) {
    items.push({
      key: "salinity-unknown",
      title: "Salinity unmeasured",
      severity: "moderate",
      detail:
        "No salinity observation is attached to this point. Measure conductance on site before choosing materials, dilution protocols or a culture medium; a 35 PSU assumption is not safe for inland basins.",
      basis: "Rule: salinity input missing",
    });
  } else if (sal >= 80) {
    items.push({
      key: "chloride-corrosion",
      title: "Severe chloride corrosion",
      severity: "high",
      detail:
        "Brine this concentrated attacks 304 and even 316 stainless at welds and crevices. Use HDPE, PP, PVDF or FRP for wetted parts, 904L/duplex where metal is unavoidable, and rinse fittings with fresh water after each use. Expect salt creep, seized threads and galvanic attack wherever dissimilar metals meet.",
      basis: `Rule: salinity ≥ 80 PSU (input ${sal} PSU, ${input.salinitySource})`,
    });
  } else if (sal >= 30) {
    items.push({
      key: "chloride-corrosion",
      title: "Chloride corrosion risk",
      severity: "moderate",
      detail:
        "Seawater-strength chloride. 316L is the practical minimum for wetted metal; avoid 304, passivate welds, and isolate dissimilar metals. Plastic tubing hardens and perishes faster in warm brine.",
      basis: `Rule: 30 ≤ salinity < 80 PSU (input ${sal} PSU, ${input.salinitySource})`,
    });
  }

  if (sal != null && sal >= 80) {
    items.push({
      key: "osmotic-handling",
      title: "Osmotic shock and salt carry-over",
      severity: "moderate",
      detail:
        "Cells from saturated brine lyse if transferred straight to freshwater medium. Dilute in steps (roughly halving salinity per transfer) and wash with isotonic brine before fixation. Dried salt on labware will contaminate downstream freshwater cultures.",
      basis: "Rule: salinity ≥ 80 PSU",
    });
  }

  if ((ph != null && ph >= 9) || wt === "alkaline") {
    items.push({
      key: "alkaline-brine",
      title: "Alkaline brine: scaling and caustic hazard",
      severity: "high",
      detail:
        "Carbonate/bicarbonate brine at pH 9+ scales heat exchangers and pH probes with carbonate crust, and drives CO₂ out of solution so pH rises further as cultures photosynthesise. Use acid-wash protocols, calibrate probes often, and treat the brine as caustic: gloves and eye protection are mandatory. Metal is attacked by carbonate at high pH as well as by chloride.",
      basis: ph != null ? `Rule: pH ≥ 9 (documented site pH ${ph}; ${input.phSource ?? "not a measured input"})` : "Rule: classified alkaline water body",
    });
  } else if (ph != null && ph >= 8.5) {
    items.push({
      key: "alkaline-drift",
      title: "pH drift under photosynthesis",
      severity: "moderate",
      detail:
        "At pH 8.5+ dense cultures can push pH past the tolerance of the target genus within a day. Budget for CO₂ dosing or a bicarbonate-buffered medium, and log pH at the same time each day.",
      basis: `Rule: 8.5 ≤ pH < 9 (documented site pH ${ph}; ${input.phSource ?? "not a measured input"})`,
    });
  }

  if ((ph != null && ph <= 5) || wt === "hot spring") {
    items.push({
      key: "sulfur-hotspring",
      title: "Sulfur and hot-spring chemistry",
      severity: "high",
      detail:
        "Thermal sulfur systems carry H₂S and reduced sulfur species: toxic by inhalation in confined spaces, and a sulfide-stress-cracking risk for high-strength steels. Silica supersaturation scales everything it touches. Work upwind, never in a pit, and use a respirator rated for acid gas if H₂S is possible.",
      basis: ph != null ? `Rule: pH ≤ 5 or thermal spring classification (documented pH ${ph}; ${input.phSource ?? "not a measured input"})` : "Rule: thermal spring classification",
    });
  }

  if ((input.tempMaxC != null && input.tempMaxC >= 45) || wt === "hot spring") {
    items.push({
      key: "thermal",
      title: "Thermal handling",
      severity: "moderate",
      detail:
        "Source water approaches or exceeds 45 °C. Only thermophilic cyanobacteria and a few chlorophytes will survive transport at that temperature; cool samples slowly (about 1 °C per minute) and use insulated containers. Scald risk is real at spring margins.",
      basis: input.tempMaxC != null ? `Rule: site temperature maximum ≥ 45 °C (input ${input.tempMaxC} °C)` : "Rule: thermal spring classification",
    });
  }

  if (["marine", "brackish", "hypersaline"].includes(wt)) {
    items.push({
      key: "biofouling",
      title: "Biofouling and biofilm",
      severity: "moderate",
      detail:
        "Any marine or brackish line becomes a biofilm reactor within days. Diatom and bacterial films seed contamination and foul sensors and light surfaces. Plan chlorination or UV between runs, use opaque tubing, and clean rather than top up.",
      basis: `Rule: water type ${wt}`,
    });
  }

  if (["freshwater", "brackish", "unknown"].includes(wt) || (sal != null && sal < 10)) {
    items.push({
      key: "contamination",
      title: "Contamination and grazing",
      severity: "moderate",
      detail:
        "Low-salinity habitats are rich in grazers (ciliates, rotifers, amoebae) and fungal spores. Field samples need sterile amber bottles, 4 °C and dark transport, then a quick enrichment rather than direct plating. Expect a mixed consortium, not an axenic isolate.",
      basis: `Rule: freshwater/low-salinity classification (${wt})`,
    });
  }

  if (input.tempMaxC != null && input.tempMaxC <= 10) {
    items.push({
      key: "cold-chain",
      title: "Cold-chain fragility",
      severity: "moderate",
      detail:
        "Cold-adapted strains die fast above about 15 °C. Ship on gel packs, avoid freeze–thaw of live cultures, and expect very slow growth — plan weeks, not days, for enrichment.",
      basis: `Rule: habitat temperature maximum ≤ 10 °C (input ${input.tempMaxC} °C)`,
    });
  }

  items.push({
    key: "field-permits",
    title: "Access and permits",
    severity: "low",
    detail:
      "Protected areas, saltworks, hot springs and Antarctic sites all need permission before sampling — and algal collection is separately regulated in many countries under biodiversity access laws. Catalogue vouchers and coordinates are usually a condition of the permit.",
    basis: "General guidance for field collection",
  });

  return items;
}
