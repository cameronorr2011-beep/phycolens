#!/usr/bin/env node
/**
 * Unit tests for place search. No network call is made.
 *
 *   1. What a query is: a bare US ZIP or a free-text place.
 *   2. How a Nominatim result becomes a hit: address zoom, area zoom, and the
 *      sentence that says "this is a centre, not a measurement at one point".
 *   3. A ZIP centre from Zippopotam, and a body with no place.
 *
 *   node scripts/test-place-search.mjs
 */
import {
  centreNoteFor,
  hitFromNominatim,
  hitFromZip,
  isUsZip,
  normaliseQuery,
  spanKmOfBbox,
  zoomForSpanKm,
} from "../lib/place-search-core.ts";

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

console.log("PhycoLens place search test\n");

// ---------------------------------------------------------------------------
// 1. Query shape
// ---------------------------------------------------------------------------
check("extra spaces are collapsed", normaliseQuery("  Los   Angeles, CA ") === "Los Angeles, CA");
check("90210 is a US ZIP", isUsZip("90210") === true);
check("a padded ZIP is still a ZIP", isUsZip(" 90210 ") === true);
check("9021 is not a ZIP", isUsZip("9021") === false);
check("a ZIP+4 is not a bare ZIP", isUsZip("90210-1234") === false);
check("a UK postcode is not a US ZIP", isUsZip("SW1A 1AA") === false);
check("a street address is not a ZIP", isUsZip("1 Ferry Building, San Francisco") === false);

// ---------------------------------------------------------------------------
// 2. Nominatim results
// ---------------------------------------------------------------------------
// The real bounding box Nominatim returns for Los Angeles.
const laSpan = spanKmOfBbox([33.659541, 34.337306, -118.6681767, -118.1552983]);
check("an LA-sized box is about 75 km", laSpan != null && laSpan > 70 && laSpan < 80, `${Math.round(laSpan)} km`);
check("no box means no span", spanKmOfBbox(null) === null);
check("a point lands at address zoom", zoomForSpanKm(null) === 16);
check("a 1 km place lands close", zoomForSpanKm(1) === 14.5);
check("a 75 km city lands at 9", zoomForSpanKm(75) === 9);
check("a country-sized box lands at 5", zoomForSpanKm(1200) === 5);

const la = hitFromNominatim({
  name: "Los Angeles",
  displayName: "Los Angeles, Los Angeles County, California, United States",
  lat: 34.0536923,
  lon: -118.2427676,
  type: "administrative",
  bbox: [33.659541, 34.337306, -118.6681767, -118.1552983],
});
check("LA is a place, not an address", la?.kind === "place", la?.kind);
check("LA keeps its coordinates", la?.lat === 34.0536923 && la?.lon === -118.2427676);
check("LA flies to the city zoom", la?.zoom === 9, String(la?.zoom));
check(
  "LA says it is the centre of an area",
  /centre of that area/.test(la?.centreNote ?? "") && /not a measurement at one point/.test(la?.centreNote ?? ""),
  la?.centreNote,
);
check("LA counts as a wide area", la?.spanKm != null && la.spanKm > 70);
check(
  "the box is carried in map order west, south, east, north",
  la?.bbox?.[0] === -118.6681767 && la?.bbox?.[1] === 33.659541 && la?.bbox?.[2] === -118.1552983 && la?.bbox?.[3] === 34.337306,
  JSON.stringify(la?.bbox),
);

const ferry = hitFromNominatim({
  name: "Ferry Building",
  displayName: "Ferry Building, 1, Ferry Building, San Francisco, California, United States",
  lat: 37.795541,
  lon: -122.393514,
  type: "house",
  bbox: null,
});
check("an address is an address", ferry?.kind === "address", ferry?.kind);
check("an address flies close", ferry?.zoom === 16.5, String(ferry?.zoom));
check("an address makes no area claim", ferry?.centreNote === null, String(ferry?.centreNote));

const lake = hitFromNominatim({
  name: "Lake Tahoe",
  displayName: "Lake Tahoe, California, United States",
  lat: 39.0968,
  lon: -120.032351,
  type: "water",
  bbox: [38.8, 39.25, -120.15, -119.9],
});
check("a lake is a place", lake?.kind === "place", lake?.kind);
check("a lake says it is a centre", /centre of that area/.test(lake?.centreNote ?? ""), lake?.centreNote);

check("bad coordinates make no hit", hitFromNominatim({ displayName: "nowhere", lat: Number.NaN, lon: 0, bbox: null }) === null);
check("an out-of-range latitude makes no hit", hitFromNominatim({ displayName: "nowhere", lat: 120, lon: 0, bbox: null }) === null);
check("a nameless result falls back to its display name", hitFromNominatim({ displayName: "Somewhere, Earth", lat: 1, lon: 2, bbox: null })?.label === "Somewhere");

// ---------------------------------------------------------------------------
// 3. ZIP centres
// ---------------------------------------------------------------------------
// The real body Zippopotam.us returns for 90210.
const zip = hitFromZip("90210", {
  "post code": "90210",
  places: [
    {
      "place name": "Beverly Hills",
      longitude: "-118.4065",
      latitude: "34.0901",
      state: "California",
      "state abbreviation": "CA",
    },
  ],
});
check("the ZIP centre is used", zip?.lat === 34.0901 && zip?.lon === -118.4065);
check("the ZIP names its town", zip?.label === "ZIP 90210 (Beverly Hills, California)", zip?.label);
check("a ZIP is a zip, not an address", zip?.kind === "zip", zip?.kind);
check("a ZIP flies to the ZIP zoom", zip?.zoom === 12, String(zip?.zoom));
check(
  "a ZIP says the score is for its centre",
  /covers an area/.test(zip?.centreNote ?? "") && /not a measurement at one point/.test(zip?.centreNote ?? ""),
  zip?.centreNote,
);
check("a ZIP comes from Zippopotam", zip?.source === "zippopotam", zip?.source);
check("a ZIP has no box", zip?.bbox === null);
check("a body with no places makes no hit", hitFromZip("99999", { "post code": "99999", places: [] }) === null);
check("a body with bad numbers makes no hit", hitFromZip("90210", { places: [{ latitude: "x", longitude: "y" }] }) === null);

check("a small area makes no centre note", centreNoteFor("place", "Small Park", 0.4) === null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
