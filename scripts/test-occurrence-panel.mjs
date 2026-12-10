#!/usr/bin/env node
/**
 * Occurrence dot panel tests. No network and no browser: the panel content is
 * built by the same pure function the panel renders.
 *
 *   1. Every algae fact is present and in order: records, genus, species,
 *      collected date, place, bloom probability and habitat suitability.
 *   2. A null street-imagery result and an error result give the same facts.
 *   3. The failure line is one short plain sentence, and never above the facts.
 *   4. A slow photo does not block the facts, and a photo that works adds no
 *      failure line.
 *   5. Missing optional inputs print a plain value, never "undefined" or a code.
 *
 *   node --import ./scripts/lib/ts-load.mjs scripts/test-occurrence-panel.mjs
 */
const { buildDotPanel, STREET_NONE_TEXT } = await import("../lib/occurrence-panel.ts");

let pass = 0;
let fail = 0;
function check(name, condition, detail = "") {
  if (condition) {
    pass += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const cell = { n: 81, t: "Chlorella", c: "Ukraine" };
const base = {
  cell,
  lat: 49.7981,
  lon: 30.3117,
  collectedDate: "2024-05-03T00:00:00Z",
  dateLoading: false,
  probabilityPct: 29.4,
  probabilityLoading: false,
  suitability10: 2.14,
  suitabilityLoading: false,
  species: ["Chaetoceros", "Pavlova", "Phaeodactylum"],
};

const value = (content, key) => content.lines.find((line) => line.key === key)?.value ?? null;
const FACTS = ["records", "genus", "species", "collected", "place", "probability", "suitability"];

console.log("Occurrence dot panel test (no network)\n");

// 1. Every fact is present, in order, with a plain value.
{
  const content = buildDotPanel({ ...base, street: { status: "none" } });
  check("seven facts are built", content.lines.length === 7, `${content.lines.length}`);
  check("facts keep their fixed order", content.lines.map((line) => line.key).join(",") === FACTS.join(","));
  check("record count is shown", value(content, "records") === "81 records", value(content, "records") ?? "none");
  check("main genus is shown", value(content, "genus") === "Chlorella", value(content, "genus") ?? "none");
  check(
    "likely species are shown",
    value(content, "species") === "Chaetoceros, Pavlova, Phaeodactylum",
    value(content, "species") ?? "none",
  );
  check("collected date is shown", value(content, "collected") === "2024-05-03", value(content, "collected") ?? "none");
  check(
    "place is shown with the country",
    value(content, "place") === "Ukraine · 49.7981, 30.3117",
    value(content, "place") ?? "none",
  );
  check("bloom probability is shown", value(content, "probability") === "29%", value(content, "probability") ?? "none");
  check("habitat suitability is shown", value(content, "suitability") === "2.1 / 10", value(content, "suitability") ?? "none");
}

// 2. Street imagery cannot change the algae facts.
{
  const none = buildDotPanel({ ...base, street: { status: "none" } });
  const error = buildDotPanel({ ...base, street: { status: "error" } });
  const loading = buildDotPanel({ ...base, street: { status: "loading" } });
  const ready = buildDotPanel({ ...base, street: { status: "ready", providerLabel: "KartaView", distanceM: 9 } });
  check(
    "a null street result leaves every fact unchanged",
    JSON.stringify(none.lines) === JSON.stringify(loading.lines),
  );
  check(
    "an error street result leaves every fact unchanged",
    JSON.stringify(none.lines) === JSON.stringify(error.lines),
  );
  check(
    "a ready photo leaves every fact unchanged",
    JSON.stringify(none.lines) === JSON.stringify(ready.lines),
  );
  check("the facts carry no street wording", none.lines.every((line) => !/street/i.test(`${line.label} ${line.value}`)));
}

// 3. The failure line is short, plain and last.
{
  const content = buildDotPanel({ ...base, street: { status: "none" } });
  check("no photo gives one plain line", content.streetText === "No street-level photo here.", content.streetText ?? "null");
  check("the plain line is the shared constant", STREET_NONE_TEXT === "No street-level photo here.");
  check("the failure line is not a fact line", content.lines.every((line) => line.value !== STREET_NONE_TEXT));
  check("the failure line has no error code", !/HTTP|Error|undefined|null|\b5\d\d\b/.test(content.streetText ?? ""));
  check("an error gives the same one line", buildDotPanel({ ...base, street: { status: "error" } }).streetText === STREET_NONE_TEXT);
}

// 4. Slow and working photos.
{
  const slow = buildDotPanel({ ...base, street: { status: "loading" } });
  check("a slow photo adds no line yet", slow.streetText === null);
  const ready = buildDotPanel({ ...base, street: { status: "ready", providerLabel: "KartaView", distanceM: 9 } });
  check("a working photo adds no failure line", ready.streetText === null);
}

// 5. Missing inputs stay honest and plain.
{
  const empty = buildDotPanel({
    ...base,
    collectedDate: null,
    dateLoading: false,
    probabilityPct: null,
    probabilityLoading: false,
    suitability10: null,
    suitabilityLoading: false,
    species: [],
    street: { status: "error" },
  });
  check("a missing date says so", value(empty, "collected") === "date not given", value(empty, "collected") ?? "none");
  check("a missing probability says so", value(empty, "probability") === "not available", value(empty, "probability") ?? "none");
  check("a missing score says so", value(empty, "suitability") === "not available", value(empty, "suitability") ?? "none");
  check("a missing species list says so", value(empty, "species") === "not available", value(empty, "species") ?? "none");
  check(
    "no value is blank or an internal word",
    empty.lines.every((line) => line.value !== "" && !/undefined|null|NaN/.test(line.value)),
  );

  const loading = buildDotPanel({
    ...base,
    collectedDate: null,
    dateLoading: true,
    probabilityPct: null,
    probabilityLoading: true,
    suitability10: null,
    suitabilityLoading: true,
    species: [],
    street: { status: "loading" },
  });
  check("a slow date reads as loading, not as absent", value(loading, "collected") === "reading…");
  check("a slow score reads as loading", value(loading, "suitability") === "reading…");

  const unnamed = buildDotPanel({
    ...base,
    cell: { n: 1, t: "", c: null },
    street: { status: "none" },
  });
  check("one record uses the singular word", value(unnamed, "records") === "1 record", value(unnamed, "records") ?? "none");
  check("an unnamed genus still has a value", value(unnamed, "genus") === "not named");
  check("a place with no country keeps the coordinates", value(unnamed, "place") === "49.7981, 30.3117");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
