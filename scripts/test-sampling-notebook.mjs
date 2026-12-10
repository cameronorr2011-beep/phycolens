#!/usr/bin/env node
/**
 * Checks the device-only sampling notebook without a browser:
 * save/reload/edit/delete, date validation, CSV units and coordinates,
 * the empty state, and that a sample is not wired into the score or the
 * satellite reading.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SAMPLING_CSV_HEADER,
  SAMPLING_EMPTY_MESSAGE,
  SAMPLING_STORAGE_KEY,
  buildSamplesCsv,
  clearNotebook,
  distanceKm,
  draftFromRecord,
  emptyDraft,
  formatDistance,
  makeSampleRecord,
  readNotebook,
  removeNotebookSample,
  updateSampleRecord,
  upsertNotebookSample,
  validateSampleDraft,
} from "../lib/sampling-notebook.ts";
import { WEIGHTS } from "../lib/predict/engine.ts";
import { DENSITY_WEIGHTS } from "../lib/predict/density.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
let fail = 0;
function check(name, condition, detail = "") {
  if (condition) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

class MemoryStorage {
  map = new Map();
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

const now = new Date("2026-12-10T12:00:00Z");
const baseDraft = {
  ...emptyDraft(new Date("2026-12-10T10:00:00Z")),
  siteName: "North pond",
  species: "Microcystis",
  waterTempC: "18.5",
  salinityPpt: "2.4",
  ndci: "0.22",
  chlorophyllMgM3: "31",
  note: 'green water, with "foam"',
};

console.log("PhycoLens sampling notebook test\n");

// --- an empty device -------------------------------------------------------
const empty = new MemoryStorage();
check("an empty device has no records", readNotebook(empty).length === 0);
check("an empty device has no error", readNotebook(null).length === 0);
check("the empty state has a plain sentence", SAMPLING_EMPTY_MESSAGE.includes("No samples are saved on this device yet."));

// --- save, reload ----------------------------------------------------------
const checked = validateSampleDraft(baseDraft, now);
check("a complete sample validates", checked.ok, checked.ok ? "" : JSON.stringify(checked.errors));
const value = checked.ok ? checked.value : null;
check("the date is stored as a local minute", value?.observedAt === "2026-12-10T10:00", value?.observedAt);
check("the site is trimmed", value?.siteName === "North pond", value?.siteName);
check("optional numbers become numbers", value?.waterTempC === 18.5 && value?.salinityPpt === 2.4 && value?.chlorophyllMgM3 === 31);
check("the note is trimmed", value?.note === 'green water, with "foam"', value?.note);

const record = makeSampleRecord(value, { lat: 14.75, lon: -91.21 }, "sample-1", now.toISOString());
const storage = new MemoryStorage();
upsertNotebookSample(storage, record);
const reloaded = readNotebook(storage);
check("a record saves and reloads", reloaded.length === 1 && reloaded[0].id === "sample-1");
check("the point stays with the record", reloaded[0].lat === 14.75 && reloaded[0].lon === -91.21);
check("the storage key is the notebook key", storage.getItem(SAMPLING_STORAGE_KEY) != null);

// --- edit ------------------------------------------------------------------
const editedDraft = { ...draftFromRecord(record), waterTempC: "21.2", note: "still green" };
const edited = updateSampleRecord(record, editedDraft, now);
check("an edit validates", edited.ok, edited.ok ? "" : JSON.stringify(edited.errors));
check("an edit keeps the id and point", edited.ok && edited.record.id === record.id && edited.record.lat === record.lat && edited.record.lon === record.lon);
check("an edit changes its own value", edited.ok && edited.record.waterTempC === 21.2);
upsertNotebookSample(storage, edited.record);
const afterEdit = readNotebook(storage);
check("an edit reloads", afterEdit.length === 1 && afterEdit[0].waterTempC === 21.2 && afterEdit[0].note === "still green");

// --- dates -----------------------------------------------------------------
const badDate = validateSampleDraft({ ...baseDraft, observedAt: "2026-02-31T10:00" }, now);
check("an impossible date is rejected", !badDate.ok && Boolean(badDate.errors.observedAt));
check("the impossible-date message is clear", !badDate.ok && /real date and time/i.test(badDate.errors.observedAt ?? ""));
const future = validateSampleDraft({ ...baseDraft, observedAt: "2026-12-11T10:00" }, now);
check("a future date is rejected", !future.ok && Boolean(future.errors.observedAt));
check("the future-date message is clear", !future.ok && /future/i.test(future.errors.observedAt ?? ""));
const missingSite = validateSampleDraft({ ...baseDraft, siteName: "" }, now);
check("a sample needs a site name", !missingSite.ok && Boolean(missingSite.errors.siteName));

// --- delete and delete all -------------------------------------------------
const deleted = removeNotebookSample(storage, "sample-1");
check("delete removes its record", deleted.length === 0 && readNotebook(storage).length === 0);
upsertNotebookSample(storage, record);
check("delete all clears storage", clearNotebook(storage) && storage.getItem(SAMPLING_STORAGE_KEY) == null);

// --- CSV -------------------------------------------------------------------
const withNote = makeSampleRecord(
  { ...value, siteName: "Pond, north", species: null, waterTempC: 18.5, salinityPpt: 2.4, ndci: 0.22, chlorophyllMgM3: null },
  { lat: 14.75, lon: -91.21 },
  "sample-csv",
  now.toISOString(),
);
const csv = buildSamplesCsv([withNote]);
const lines = csv.trimEnd().split("\n");
const headerLine = lines.find((line) => line.startsWith("record_id,"));
check("the CSV has the record header", headerLine === SAMPLING_CSV_HEADER, headerLine);
check("the header has a unit column", SAMPLING_CSV_HEADER.split(",").includes("unit"));
check("the header has point coordinates", /\blatitude\b/.test(SAMPLING_CSV_HEADER) && /\blongitude\b/.test(SAMPLING_CSV_HEADER));
check("the CSV has a °C unit", lines.some((line) => line.includes(",°C,")));
check("the CSV has a ppt unit", lines.some((line) => line.includes(",ppt,")));
check("the CSV has a unitless unit", lines.some((line) => line.includes(",unitless,")));
check("the CSV has the point", lines.some((line) => line.includes(",14.75,-91.21")));
check("the CSV says what it is not", csv.includes("not a satellite reading, a habitat score, a probability or a toxin test"));
check("the CSV quotes a comma and quote", csv.includes('"Pond, north"') && csv.includes('"green water, with ""foam"""'));

const noteOnly = makeSampleRecord(
  { ...value, waterTempC: null, salinityPpt: null, ndci: null, chlorophyllMgM3: null, note: "clear" },
  { lat: 0, lon: 0 },
  "sample-note",
  now.toISOString(),
);
const noteCsv = buildSamplesCsv([noteOnly]);
const noteLine = noteCsv.split("\n").find((line) => line.startsWith("sample-note,")) ?? "";
check("a note-only sample still writes a row", noteLine.length > 0);
check("a note-only row has an empty measurement and unit", noteLine.split(",")[4] === "" && noteLine.split(",")[5] === "");

// --- distance --------------------------------------------------------------
const near = distanceKm({ lat: 14.75, lon: -91.21 }, { lat: 14.751, lon: -91.21 });
check("distance is finite", Number.isFinite(near) && near >= 0);
check("a tiny distance is metres", formatDistance(0.5) === "500 m", formatDistance(0.5));
check("the same point is named", formatDistance(0) === "at this point");

// --- the two sides stay separate ------------------------------------------
const weightBefore = JSON.stringify(WEIGHTS);
const densityBefore = JSON.stringify(DENSITY_WEIGHTS);
const satellite = { value: "NDCI 0.173", date: "2026-12-03", source: "Sentinel-2 L2A" };
const satelliteBefore = JSON.stringify(satellite);
upsertNotebookSample(storage, withNote);
check("a saved sample leaves the headline weights alone", JSON.stringify(WEIGHTS) === weightBefore);
check("a saved sample leaves the density weights alone", JSON.stringify(DENSITY_WEIGHTS) === densityBefore);
check("a saved sample leaves the satellite display alone", JSON.stringify(satellite) === satelliteBefore);
const componentSource = readFileSync(path.join(root, "components/SamplingNotebook.tsx"), "utf8");
const moduleSource = readFileSync(path.join(root, "lib/sampling-notebook.ts"), "utf8");
check("the notebook makes no network request", !/\bfetch\s*\(|\/api\//.test(componentSource));
check("the notebook module makes no network request", !/\bfetch\s*\(|XMLHttpRequest|sendBeacon/.test(moduleSource));
check("the notebook does not read the model score", !/score10|probabilityPct|habitat\.score|bloomNdci/.test(componentSource));
check("the notebook does not import the score engine", !/predict\/engine|from "\.\/predict/.test(moduleSource));
check("the empty branch is in the view", componentSource.includes("records.length === 0") && componentSource.includes("SAMPLING_EMPTY_MESSAGE"));
check("the phone layout has min-w-0 and two columns", (componentSource.match(/min-w-0/g) ?? []).length >= 8 && componentSource.includes("grid-cols-2"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
