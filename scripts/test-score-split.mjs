#!/usr/bin/env node
/**
 * Unit tests for the science-review pass. No network call is made.
 *
 *   1. PAR parsing and the 0.45 × shortwave fallback.
 *   2. Ice/shortwave are not UV: light is PAR and is labelled modelled.
 *   3. The 0–10 number is named an index and is never called a probability.
 *   4. pH is not scored and reads "data unavailable".
 *   5. The provenance table names every variable, with a weight of 0 for pH.
 *   6. The methodology page carries the three limitations named in the review.
 *
 *   node scripts/test-score-split.mjs
 */
import { readFileSync } from "node:fs";
import { INDEX_LABEL, INDEX_NOTE } from "../lib/index-label.ts";
import {
  PAR_SHORTWAVE_FRACTION,
  PAR_SATURATION_WM2,
  powerParUrl,
  parsePowerPar,
  resolvePar,
  parSubscore,
} from "../lib/par.ts";

let pass = 0;
let fail = 0;

function check(name, cond, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

console.log("PhycoLens science-review test\n");

// ---------------------------------------------------------------------------
// 1. PAR parsing and fallback
// ---------------------------------------------------------------------------
check("the index has one name", INDEX_LABEL === "Exploratory Habitat Suitability Index", INDEX_LABEL);
check("the index note denies probability", /not a probability/i.test(INDEX_NOTE));

const url = powerParUrl(51.5, -0.12, new Date("2026-12-10T12:00:00Z"));
check("POWER is asked for the PAR parameter", /parameters=ALLSKY_SFC_PAR_TOT/.test(url), url.slice(0, 90));
check("POWER is asked keyless in community RE", /community=RE/.test(url) && !/api[_-]?key|token/i.test(url));
check("POWER is asked in UTC JSON", /time-standard=UTC/.test(url) && /format=JSON/.test(url));

const payload = {
  properties: {
    parameter: {
      ALLSKY_SFC_PAR_TOT: {
        "2026120912": 0,
        "2026120913": 120,
        "2026120914": 180.4,
        "2026120915": -999,
      },
    },
  },
};
const parsed = parsePowerPar(payload, url);
check("daylight mean ignores night and fill values", parsed.parWm2 === 150.2, `${parsed.parWm2} W/m²`);
check("peak PAR is kept", parsed.peakParWm2 === 180.4, `${parsed.peakParWm2} W/m²`);
check("PAR is labelled modelled", parsed.state === "modelled" && parsed.method === "nasa-power");
check("PAR is converted to µmol", parsed.parUmol === Math.round(150.2 * 4.57), `${parsed.parUmol} µmol/m²/s`);

const fallback = resolvePar(parsed, 10);
check("a real POWER value is not replaced by a fallback", fallback.method === "nasa-power" && fallback.parWm2 === 150.2);

const noPower = { ...parsed, parWm2: null, parUmol: null, state: "missing", method: "none", note: "no POWER" };
const estimated = resolvePar(noPower, 400);
check(
  "shortwave fallback states the 0.45 conversion",
  PAR_SHORTWAVE_FRACTION === 0.45 && estimated.parWm2 === 180,
  `${estimated.parWm2} W/m²`,
);
check("the fallback is modelled, not measured", estimated.state === "modelled" && estimated.method === "shortwave-fraction");
check("the fallback names its source", /Open-Meteo shortwave/.test(estimated.source), estimated.source);
const nothing = resolvePar(noPower, null);
check("no PAR source leaves the value missing", nothing.parWm2 === null && nothing.state === "missing");

check("full sun saturates the light subscore", parSubscore({ parWm2: PAR_SATURATION_WM2 * 2 }) === 1);
check("half of saturation is half marks", Math.abs(parSubscore({ parWm2: PAR_SATURATION_WM2 / 2 }) - 0.5) < 1e-9);
check("no PAR gives no subscore", parSubscore({ parWm2: null }) === null);

// ---------------------------------------------------------------------------
// 2. UV is gone from the scoring paths
// ---------------------------------------------------------------------------
const scoring = read("../lib/scoring.ts");
const density = read("../lib/predict/density.ts");
const engine = read("../lib/predict/engine.ts");
check("scoring does not use peak UV", !/uvMax|peak UV|uvIndex/i.test(scoring));
check("density does not use the UV index", !/uvMax|uvIndex/i.test(density));
check("the engine does not pass UV into the light term", !/uvMax:\s*env/.test(engine));
check("the engine reads PAR", /fetchPar/.test(engine) && /parWm2:\s*par\.parWm2/.test(engine));
check("the engine forecasts PAR in its notes", /modelled PAR/.test(engine));

// ---------------------------------------------------------------------------
// 3. The index is named, and pH is not scored
// ---------------------------------------------------------------------------
check("scoring exports the index label", /INDEX_LABEL/.test(scoring));
check("the index is called an index, not a rating", !/Model-inferred rating/.test(read("../components/AssessmentView.tsx")));
const view = read("../components/AssessmentView.tsx");
check("the panel prints the index name", /indexLabel/.test(view) && /not a probability/.test(view));
check(
  "the panel shows the three numbers",
  /IndexCard index=\{suitability\.environment\}/.test(view) &&
    /IndexCard index=\{suitability\.occurrence\}/.test(view) &&
    /IndexCard index=\{suitability\.confidence\}/.test(view),
);
check("the panel has a provenance table", /ProvenanceTable/.test(view) && /Weight/.test(view));
check("pH reads data unavailable", /data unavailable/.test(scoring) && /ProvenanceTable/.test(view));
check("pH is not in the extremophile term", !/extremePh/.test(scoring));
check("pH is not in the genus fit", !/bestNicheMatch\(ph\b/.test(scoring));
check("pH carries no weight in provenance", /variable: \"pH\"[\s\S]{0,700}?weight: 0/.test(scoring));

// ---------------------------------------------------------------------------
// 4. Other inputs are audited, without inventing a source
// ---------------------------------------------------------------------------
check("nitrate is named as missing", /Nitrate/.test(scoring) && /None connected/.test(scoring));
check("phosphate is named as missing", /Phosphate/.test(scoring) && /None connected/.test(scoring));
check("nutrients stay labelled proxy", /Nutrient context \(proxy\)/.test(scoring) && /state: nutrientEvidence/.test(scoring));
check("salinity names OBIS and site records", /OBIS/.test(scoring) && /salinity observations/.test(scoring));
check("temperature can be modelled", /modelled — Open-Meteo Marine/.test(scoring));

// ---------------------------------------------------------------------------
// 5. Methodology matches the behaviour
// ---------------------------------------------------------------------------
const method = read("../app/methodology/page.tsx");
check("methodology names the index", /Exploratory Habitat Suitability Index/.test(method));
check("methodology says it is not a probability", /not a probability/.test(method));
check("methodology explains the three numbers", /why they disagree/.test(method) && /well-sampled/.test(method));
check("methodology names PAR and the fallback", /ALLSKY_SFC_PAR_TOT/.test(method) && /0\.45/.test(method));
check("methodology says pH is not scored", /pH is not scored/i.test(method) || /Not scored\. No pH dataset/.test(method));
check("methodology has the ERDDAP timeout limit", /ERDDAP \/ chlorophyll timeout/.test(method));
check("methodology has the single-scene NDCI limit", /Single-scene NDCI/.test(method));
check("methodology has the GBIF/OBIS sampling bias limit", /GBIF and OBIS sampling bias/.test(method));
check("methodology no longer scores peak UV", !/Peak UV index/.test(method));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
