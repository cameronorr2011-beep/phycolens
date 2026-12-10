#!/usr/bin/env node
/**
 * Unit tests for the map readout changes. No network call is made.
 *
 *   1. AI mode gate: `ai=0` plans a template readout and no model call.
 *   2. Density band: the pure band function and the full readout.
 *   3. Other-country records: the same genus in other countries, or an honest
 *      empty answer.
 *
 *   node scripts/test-map-readout.mjs
 */
import { readoutMode, readoutPlan } from "../lib/readout-policy.ts";
import { DENSITY_WEIGHTS, densityBand, densityReadout, typeFromRankedTaxa } from "../lib/predict/density.ts";
import { otherCountryRecords } from "../lib/other-cultures.ts";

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

console.log("PhycoLens map readout test\n");

// ---------------------------------------------------------------------------
// 1. AI mode gate
// ---------------------------------------------------------------------------
const off = readoutPlan(readoutMode(null, "0"));
check("ai=0 plans a template readout", off.includeReadout === true && off.cause === "ai-off");
check("ai=0 makes no model call", off.callModel === false);
check("text=0 still skips the readout", readoutPlan(readoutMode("0", null)).includeReadout === false);
check("text=0 wins over ai=0", readoutMode("0", "0") === "none");
const on = readoutPlan(readoutMode(null, "1"));
check("ai=1 allows the model", on.callModel === true && on.cause === null);
const legacy = readoutPlan(readoutMode(null, null));
check("a plain link still uses the model path", legacy.callModel === true);
check("an unknown ai value is not off", readoutMode(null, "yes") === "model");

// ---------------------------------------------------------------------------
// 2. Density band
// ---------------------------------------------------------------------------
check("density weights total 100", Object.values(DENSITY_WEIGHTS).reduce((a, b) => a + b, 0) === 100);

const high = densityBand({ nutrients: 0.95, temperature: 0.95, light: 0.95, water: 1 });
check("high inputs give a dense band", high?.band === "dense", `${high?.score100}/100`);
const mid = densityBand({ nutrients: 0.5, temperature: 0.5, light: 0.5, water: 1 });
check("mid inputs give a moderate band", mid?.band === "moderate", `${mid?.score100}/100`);
const low = densityBand({ nutrients: 0.1, temperature: 0.1, light: 0.1, water: 0.55 });
check("low inputs give a sparse band", low?.band === "sparse", `${low?.score100}/100`);
const missing = densityBand({ nutrients: null, temperature: 0.9, light: 0.9, water: 1 });
check(
  "a missing input is dropped, not filled",
  missing != null && missing.availableWeight === DENSITY_WEIGHTS.temperature + DENSITY_WEIGHTS.light + DENSITY_WEIGHTS.water,
  `${missing?.availableWeight}/100 weight`,
);
check("no input means no band", densityBand({ nutrients: null, temperature: null, light: null, water: null }) === null);
const poorWater = densityBand({ nutrients: 1, temperature: 1, light: 1, water: 0.55 });
check("a poor water type caps the band at moderate", poorWater?.band === "moderate", poorWater?.band);

const args = {
  waterType: "freshwater",
  temperatureC: 21,
  temperatureSub: 1,
  temperatureState: "measured",
  parWm2: 180,
  parUmol: 823,
  parSource: "NASA POWER ALLSKY_SFC_PAR_TOT (CERES SYN1deg, modelled)",
  parState: "modelled",
  dischargeM3s: 240,
  precipMm: 12,
  nearbyRecords: 120,
  habitatScore10: 8.2,
  dry: false,
  ranked: [
    { targetKey: "chlorella", name: "Chlorella", score10: 7.4 },
    { targetKey: "scenedesmus", name: "Scenedesmus", score10: 6.1 },
  ],
};
const readout = densityReadout(args);
check("readout names the four inputs", readout.factors.map((f) => f.key).join(",") === "nutrients,temperature,light,water");
const lightFactor = readout.factors.find((f) => f.key === "light");
check("light is PAR in W/m²", /W\/m² PAR/.test(lightFactor?.value ?? ""), lightFactor?.value);
check("light is labelled modelled", lightFactor?.state === "modelled", lightFactor?.state);
check("no factor uses the UV index", readout.factors.every((f) => !/uv/i.test(`${f.value} ${f.source}`)));
const noPar = densityReadout({ ...args, parWm2: null, parUmol: null, parState: "missing" });
check("missing PAR drops the light weight", noPar.availableWeight === 75, `${noPar.availableWeight}/100 weight`);
check("missing PAR is named, not filled", noPar.factors.find((f) => f.key === "light")?.state === "missing");
check("readout has a band", readout.band === "dense", `${readout.band} ${readout.score100}/100`);
check("readout says modelled, not measured", /modelled/i.test(readout.note) && /not measured/i.test(readout.note));
check("readout gives no cells-per-mL number", !/cells?[-\s]?per|cell\/mL|cells\/mL/i.test(JSON.stringify(readout)) || /no cells-per-ml/i.test(readout.note));
check("readout names the algal kind", readout.type.label === "green algae", readout.type.label);
check("kind lists the genera behind it", readout.type.genera.join(",") === "Chlorella,Scenedesmus", readout.type.genera.join(","));

const capped = densityReadout({ ...args, habitatScore10: 2.1 });
check("a low habitat score caps the band at sparse", capped.band === "sparse", capped.sentence);

const dry = densityReadout({ ...args, dry: true, habitatScore10: null, ranked: [] });
check("a dry point has no band", dry.band === null && /dry/i.test(dry.sentence));
check("a dry point claims no kind", dry.type.label === null);

const cyan = typeFromRankedTaxa([{ targetKey: "arthrospira", name: "Arthrospira (Spirulina)", score10: 8 }]);
check("cyanobacteria map to the right kind", cyan.label === "cyanobacteria", cyan.label);
const none = typeFromRankedTaxa([]);
check("no ranked taxon means no kind claim", none.label === null && /not claimed|no algal kind/i.test(none.note));

// ---------------------------------------------------------------------------
// 3. Other countries
// ---------------------------------------------------------------------------
const origin = {
  lat: -19.4,
  lon: -40.1,
  country: "Brazil",
  region: "Espírito Santo",
  genera: { arthrospira: 372, botryococcus: 251 },
  sources: { GBIF: 661 },
  latestYear: 2024,
  earliestYear: 2019,
  records: 661,
};
const clusters = [
  origin,
  {
    lat: 1,
    lon: 2,
    country: "Australia",
    region: "NSW",
    genera: { arthrospira: 40 },
    sources: { GBIF: 30, OBIS: 10 },
    latestYear: 2022,
    earliestYear: 2008,
    records: 40,
  },
  {
    lat: 3,
    lon: 4,
    country: "Peru",
    region: null,
    genera: { arthrospira: 120 },
    sources: { OBIS: 120 },
    latestYear: null,
    earliestYear: null,
    records: 120,
  },
  {
    lat: 5,
    lon: 6,
    country: "Brazil",
    region: "Pará",
    genera: { arthrospira: 900 },
    sources: { GBIF: 900 },
    latestYear: 2023,
    earliestYear: 2023,
    records: 900,
  },
  {
    lat: 7,
    lon: 8,
    country: "Chile",
    region: null,
    genera: { chlorella: 5 },
    sources: { GBIF: 5 },
    latestYear: 2020,
    earliestYear: 2020,
    records: 5,
  },
];
const other = otherCountryRecords(origin, clusters, 10);
check("the dominant genus is used", other.genus === "arthrospira", other.genus);
check("the origin country is excluded", other.entries.every((e) => e.country !== "Brazil"));
check("the other genus is not listed", other.entries.every((e) => e.records !== 5));
check("entries are sorted by records", other.entries[0]?.country === "Peru" && other.entries[1]?.country === "Australia");
check("the record source is named", other.entries[1]?.source === "GBIF + OBIS", other.entries[1]?.source);
check("a year is shown where the data has one", other.entries[0]?.latestYear === null && other.entries[1]?.latestYear === 2022);
check("total and countries are reported", other.total === 2 && other.countries.join(",") === "Australia,Peru", `${other.total} / ${other.countries.join(",")}`);

const limited = otherCountryRecords(origin, clusters, 1);
check("the display limit keeps the total", limited.entries.length === 1 && limited.total === 2);

const noOther = otherCountryRecords(origin, [origin], 10);
check("no other country gives an empty list", noOther.entries.length === 0 && noOther.total === 0);

const noCountry = otherCountryRecords({ ...origin, country: null }, clusters, 10);
check("a record with no country says so", noCountry.originUnknown === true && noCountry.entries.length === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
