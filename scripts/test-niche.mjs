#!/usr/bin/env node
/**
 * Species niche view tests. No network call is made: every number here is
 * read from the committed data/niche-grid.json and the committed harvest.
 *
 *   1. Two species at known points, pinned to three decimals.
 *   2. The 5° cell lookup and the limiting-factor rule.
 *   3. The shipped grid is real WOA18 data with the stated provenance.
 *   4. The summary numbers, and the records kept apart from the layer.
 *   5. The layer's own switch starts off, and /api/predict keeps its shape.
 *
 *   node --import ./scripts/lib/ts-load.mjs scripts/test-niche.mjs
 */
import { readFileSync } from "node:fs";
import {
  NICHE_SPECIES,
  NICHE_SUITABLE_CUT,
  NICHE_GRID,
  buildNichePayload,
  nicheCellAt,
  nicheFitAt,
  nicheSpeciesById,
  nicheSpeciesByQuery,
  nicheSummary,
  speciesNiche,
} from "../lib/niche.ts";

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
const near = (value, expected, tol = 0.0005) => typeof value === "number" && Math.abs(value - expected) <= tol;

console.log("PhycoLens species niche test\n");

// ---------------------------------------------------------------------------
// 1. Pinned numbers for two species at known points
// ---------------------------------------------------------------------------
const luteaNorthSea = nicheFitAt("tisochrysis-lutea", 54.5, 3.5);
check(
  "T. lutea, North Sea (54.5N 3.5E): fit 0.380, limited by thermal",
  near(luteaNorthSea?.fit, 0.38) && luteaNorthSea?.limiting === "thermal",
  JSON.stringify(luteaNorthSea),
);
check(
  "T. lutea, North Sea: salinity fits (1) but 11.2 °C is below 15.4 °C",
  near(luteaNorthSea?.parts.salinity, 1) && near(luteaNorthSea?.parts.thermal, 0.38),
  JSON.stringify(luteaNorthSea?.parts),
);
check(
  "T. lutea, Baltic (57.5N 17.5E): 7.05 PSU is outside the published range, fit 0.050",
  near(nicheFitAt("tisochrysis-lutea", 57.5, 17.5)?.fit, 0.05),
  JSON.stringify(nicheFitAt("tisochrysis-lutea", 57.5, 17.5)),
);
check(
  "T. lutea, south-east Pacific (32.5S 117.5W): fit 0.957, limited by season",
  near(nicheFitAt("tisochrysis-lutea", -32.5, -117.5)?.fit, 0.957) &&
    nicheFitAt("tisochrysis-lutea", -32.5, -117.5)?.limiting === "season",
  JSON.stringify(nicheFitAt("tisochrysis-lutea", -32.5, -117.5)),
);
check(
  "N. oculata, Red Sea (17.5N 37.5E): fit 0.957, limited by season",
  near(nicheFitAt("nannochloropsis-oculata", 17.5, 37.5)?.fit, 0.957) &&
    nicheFitAt("nannochloropsis-oculata", 17.5, 37.5)?.limiting === "season",
  JSON.stringify(nicheFitAt("nannochloropsis-oculata", 17.5, 37.5)),
);
check(
  "N. oculata, Baltic (57.5N 17.5E): 7.05 PSU only tapers, fit 0.715",
  near(nicheFitAt("nannochloropsis-oculata", 57.5, 17.5)?.fit, 0.715),
  JSON.stringify(nicheFitAt("nannochloropsis-oculata", 57.5, 17.5)),
);
check(
  "N. oculata, equatorial Atlantic (2.5S 32.5W): fit 0.957",
  near(nicheFitAt("nannochloropsis-oculata", -2.5, -32.5)?.fit, 0.957),
  JSON.stringify(nicheFitAt("nannochloropsis-oculata", -2.5, -32.5)),
);
check(
  "the two species differ at the North Sea",
  (nicheFitAt("tisochrysis-lutea", 54.5, 3.5)?.fit ?? 0) < (nicheFitAt("nannochloropsis-oculata", 54.5, 3.5)?.fit ?? 0),
  `${nicheFitAt("tisochrysis-lutea", 54.5, 3.5)?.fit} vs ${nicheFitAt("nannochloropsis-oculata", 54.5, 3.5)?.fit}`,
);

// ---------------------------------------------------------------------------
// 2. Cell lookup and the limiting-factor rule
// ---------------------------------------------------------------------------
const cell = nicheCellAt(52.4, 2.6);
check("a point snaps to its 5° cell", cell?.lat === 52.5 && cell?.lon === 2.5, JSON.stringify(cell));
check("the point lookup matches the cell lookup", nicheFitAt("tisochrysis-lutea", 52.4, 2.6)?.fit === nicheFitAt("tisochrysis-lutea", 52.5, 2.5)?.fit);
check("land has no cell", nicheCellAt(46.5, 10.0) === null);
check("off-grid input has no cell", nicheCellAt(95, 0) === null && nicheCellAt(0, 181) === null);

const luteaRange = speciesNiche(nicheSpeciesById("tisochrysis-lutea"));
check(
  "the T. lutea entry uses the published field range, not the genus prior",
  luteaRange.salinityPsu[0] === 31.1 && luteaRange.salinityPsu[1] === 40.7 && luteaRange.tempC[0] === 15.4 && luteaRange.tempC[1] === 27,
  `${luteaRange.salinityPsu.join("–")} PSU, ${luteaRange.tempC.join("–")} °C`,
);
check("the range names its basis", /standard error|field range/i.test(luteaRange.basis), luteaRange.basis.slice(0, 90));
check(
  "one failed axis cannot be hidden: the fit is the lowest axis",
  near(nicheFitAt("tisochrysis-lutea", 57.5, 17.5)?.fit, 0.05) &&
    near(nicheFitAt("tisochrysis-lutea", 57.5, 17.5)?.parts.salinity ?? -1, 0.05),
);
check("every species entry has a recorded rationale", NICHE_SPECIES.every((entry) => entry.note.length > 20));
check(
  "a shared link with the readable name resolves to the same entry as its id",
  nicheSpeciesByQuery("Tisochrysis lutea")?.id === "tisochrysis-lutea" &&
    nicheSpeciesByQuery("nannochloropsis oculata")?.id === "nannochloropsis-oculata" &&
    nicheSpeciesByQuery("N. oculata")?.id === "nannochloropsis-oculata",
);
check("an id still resolves", nicheSpeciesByQuery("genus-arthrospira")?.id === "genus-arthrospira" && nicheSpeciesByQuery("tisochrysis-lutea")?.id === "tisochrysis-lutea");
check("an unknown name stays unknown", nicheSpeciesByQuery("Not a species") === null && nicheSpeciesByQuery("") === null);

// ---------------------------------------------------------------------------
// 3. The shipped grid is the real product
// ---------------------------------------------------------------------------
check("the grid is 5°", NICHE_GRID.resolutionDeg === 5, `${NICHE_GRID.resolutionDeg}°`);
check("the grid has cells", NICHE_GRID.cells.length > 1000, `${NICHE_GRID.cells.length} cells`);
check("the grid names WOA18", /World Ocean Atlas 2018/.test(NICHE_GRID.source.product), NICHE_GRID.source.product);
check(
  "the grid names both NCEI source files",
  /ncei\.noaa\.gov/.test(NICHE_GRID.source.salinity.url) &&
    /woa18_decav81B0_s00an01/.test(NICHE_GRID.source.salinity.url) &&
    /woa18_decav81B0_t00an01/.test(NICHE_GRID.source.temperature.url),
  NICHE_GRID.source.salinity.url,
);
check("the grid states its aggregation", /5°/.test(NICHE_GRID.aggregation) || /5°/.test(NICHE_GRID.aggregation));
check(
  "the grid has no invented nutrient or pH field",
  NICHE_GRID.cells.every((entry) => !("ph" in entry) && !("nitrate" in entry) && !("phosphate" in entry) && !("par" in entry)),
);
check(
  "every cell keeps a real salinity and temperature",
  NICHE_GRID.cells.every(
    (entry) => Number.isFinite(entry.salinityPsu) && entry.salinityPsu > 0 && Number.isFinite(entry.sstC) && entry.sstC > -3 && entry.sstC < 40,
  ),
);
check("the grid states its limits", NICHE_GRID.limits.length >= 3 && NICHE_GRID.limits.some((line) => /PAR/.test(line)));
check(
  "every cell stores its 25-cell water mask, south to north then west to east",
  NICHE_GRID.cells.every((entry) => typeof entry.waterMask === "string" && /^[01]{25}$/.test(entry.waterMask)),
);
check(
  "the water mask, water count and water fraction agree in every cell",
  NICHE_GRID.cells.every(
    (entry) =>
      entry.waterCells === [...entry.waterMask].filter((bit) => bit === "1").length &&
      Math.abs(entry.waterFraction - entry.waterCells / 25) < 0.0006,
  ),
);
check(
  "the mask marks real coastal cells as mostly land",
  NICHE_GRID.cells.some((entry) => entry.waterFraction < 0.5) && NICHE_GRID.cells.every((entry) => entry.waterFraction > 0 && entry.waterFraction <= 1),
  `${NICHE_GRID.cells.filter((entry) => entry.waterFraction < 0.5).length} cells below half water`,
);

// ---------------------------------------------------------------------------
// 4. Two separate things, and summary numbers
// ---------------------------------------------------------------------------
const lutea = buildNichePayload(nicheSpeciesById("tisochrysis-lutea"));
const nanno = buildNichePayload(nicheSpeciesById("nannochloropsis-oculata"));

check("the layer has one fit per species cell", lutea.cells.length === NICHE_GRID.cells.length, `${lutea.cells.length}`);
check("every fit is 0–1", lutea.cells.every((entry) => entry.fit >= 0 && entry.fit <= 1));
check(
  "cells carry environment values, records do not",
  "sstC" in (NICHE_GRID.cells[0] ?? {}) && !("sstC" in (lutea.records[0] ?? {})) && "fit" in (lutea.records[0] ?? {}),
);
check("T. lutea keeps 3 cleaned records of 7 raw rows", lutea.recordsKept === 3 && lutea.recordsRaw === 7, `${lutea.recordsKept} of ${lutea.recordsRaw}`);
check("N. oculata keeps 4 cleaned records of 263 raw rows", nanno.recordsKept === 4 && nanno.recordsRaw === 263, `${nanno.recordsKept} of ${nanno.recordsRaw}`);
check("cleaning only removes rows", lutea.recordsKept <= lutea.recordsRaw && nanno.recordsKept <= nanno.recordsRaw);
check(
  "the payload names the range it actually used, not the genus prior for a species entry",
  /published species-level field range/.test(lutea.notes.join(" ")) && /genus prior for/.test(nanno.notes.join(" ")) && !/Species entries use the documented genus niche prior/.test(lutea.notes.join(" ")),
);
check(
  "an unnamed record place is not called open water",
  /place not named/.test(read("../lib/niche.ts")) && !/"open water"/.test(read("../lib/niche.ts")),
);
check(
  "the summary pins the water-weighted share for T. lutea (996 of 1859 cells, 72.4%)",
  lutea.summary.suitableCells === 996 && lutea.summary.cellsAssessed === 1859 && near(lutea.summary.suitableAreaPct, 72.4, 0.05),
  `${lutea.summary.suitableCells}/${lutea.summary.cellsAssessed}, ${lutea.summary.suitableAreaPct}%`,
);
check(
  "the summary pins the water-weighted share for N. oculata (1402 of 1859 cells, 91.2%)",
  nanno.summary.suitableCells === 1402 && near(nanno.summary.suitableAreaPct, 91.2, 0.05),
  `${nanno.summary.suitableCells}/${nanno.summary.cellsAssessed}, ${nanno.summary.suitableAreaPct}%`,
);
check(
  "the map payload carries the water fraction, not the 25-char mask",
  (lutea.cells[0]?.waterFraction ?? -1) > 0 && !("waterMask" in (lutea.cells[0] ?? {})),
);
check(
  "the notes say the share is water-weighted",
  /water-weighted/.test(lutea.notes.join(" ")) && /water part/.test(lutea.notes.join(" ")),
);
check(
  "the summary says how the records compare with the layer",
  /%\) sit where the environment fits|agree with the layer|disagree/i.test(lutea.summary.text),
  lutea.summary.text.slice(0, 120),
);
check(
  "the summary names the best-known places",
  nanno.summary.bestKnown.length > 0 && nanno.summary.bestKnown[0].records >= 2,
  JSON.stringify(nanno.summary.bestKnown[0] ?? null),
);
check("the summary is plain words, not a probability claim", !/probability|chance of/i.test(lutea.summary.text));
check(
  "the summary says what the layer is not",
  /annual climate average/.test(lutea.summary.text) && /people sampled/.test(lutea.summary.text),
);
check(
  "the payload never merges the two into one number",
  lutea.summary.agreementPct == null || (lutea.summary.agreementPct >= 0 && lutea.summary.agreementPct <= 100),
);

const synthetic = nicheSummary(
  nicheSpeciesById("tisochrysis-lutea"),
  [
    { lat: 0, lon: 0, fit: 0.9, band: "suitable", limiting: "season", waterFraction: 1 },
    { lat: 50, lon: 0, fit: 0.2, band: "unsuitable", limiting: "thermal", waterFraction: 1 },
  ],
  [{ lat: 0, lon: 0, year: 2020, name: "x", source: "GBIF", country: "A", region: null, fit: 0.9 }],
);
check("the suitable cut is applied consistently", NICHE_SUITABLE_CUT === 0.5 && synthetic.suitableCells === 1 && synthetic.cellsAssessed === 2);
// The same two cells, but the suitable one is a mostly-land square (one fifth
// water). Full-box weighting would call this 50%; water weighting calls it about
// cos(50°) × 0.2 / (cos(50°) × 0.2 + 1) = 11.4%.
const coastal = nicheSummary(
  nicheSpeciesById("tisochrysis-lutea"),
  [
    { lat: 50, lon: 0, fit: 0.9, band: "suitable", limiting: "season", waterFraction: 0.2 },
    { lat: 0, lon: 0, fit: 0.2, band: "unsuitable", limiting: "thermal", waterFraction: 1 },
  ],
  [],
);
check(
  "a mostly-land suitable cell no longer counts as full ocean",
  near(coastal.suitableAreaPct, 11.4, 0.05) && !near(coastal.suitableAreaPct, 50, 0.05),
  `${coastal.suitableAreaPct}% (full box would be 50%)`,
);
check("agreement counts only checked records", synthetic.recordsChecked === 1 && synthetic.recordsSuitable === 1 && synthetic.agreementPct === 100);

// ---------------------------------------------------------------------------
// 5. The switch, the route and the untouched predict shape
// ---------------------------------------------------------------------------
const panel = read("../components/SpeciesNichePanel.tsx");
const app = read("../components/MapApp.tsx");
const predict = read("../app/api/predict/route.ts");
const route = read("../app/api/species/niche/route.ts");
check("the panel says the layer starts off", /Off by default/.test(panel));
check("the panel says the share is water-weighted", /water-weighted/.test(panel) && /water part only/.test(panel));
check("the panel calls the fade a grid, not a coastline", /grid fading, not a coastline/.test(panel));
check(
  "the fill fades by the water fraction, and the map gets that fraction",
  /"fill-opacity": \["interpolate", \["linear"\], \["get", "waterFraction"\]/.test(read("../components/map-layers.ts")) &&
    /waterFraction: cell.waterFraction/.test(read("../components/MapCanvas.tsx")),
);
check(
  "methodology 11 says the share counts a cell for its water part only",
  /water part only/.test(read("../app/methodology/page.tsx")) && /faded grid/.test(read("../app/methodology/page.tsx")),
);
check("the panel says the layer is sea-surface only", /sea-surface only/.test(panel));
check("the layer state starts false", /const \[nicheOn, setNicheOn\] = useState\(false\)/.test(app));
check(
  "the map receives the grid and the records with their own visibility",
  /niche=\{nicheOverlay\}/.test(app) && /cellsVisible: nicheOn/.test(app) && /recordsVisible: nicheOn \|\| speciesOpen/.test(app),
);
check("the records can show while the grid switch is off", /recordsVisible: nicheOn \|\| speciesOpen/.test(app));
check("no request is made while the panel and layer are off", /if \(!speciesOpen && !nicheOn\) return;/.test(app));
check("the new route is a separate route", /api\/species\/niche/.test(app) && /nicheSpeciesByQuery/.test(route));
check("the predict route does not import the niche view", !/niche/i.test(predict));
check("the predict route keeps its envelope", /resolved, readout, elapsedMs/.test(predict));
check("the layer is drawn with its own paint, not the site dots", /niche-fill/.test(read("../components/map-layers.ts")));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
