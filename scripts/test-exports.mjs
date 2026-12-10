#!/usr/bin/env node
/**
 * Export route tests. No network: the four route handlers are called directly,
 * and the assessment/history upstreams are stubs shaped like the real ones.
 *
 *   1. Occurrences: CSV and GeoJSON, provenance, lon-first order, empty filter.
 *   2. Niche: CSV and GeoJSON, provenance, water fraction, lon-first order.
 *   3. Assessment: JSON and one-row CSV for a dry point (a valid empty index).
 *   4. History: CSV, the five-reading cap being refused above eight months,
 *      and an empty series that is still a valid file.
 *
 *   node --import ./scripts/lib/ts-load.mjs scripts/test-exports.mjs
 */
import { deflateSync } from "node:zlib";

const { GET: exportOccurrences } = await import("../app/api/export/occurrences/route.ts");
const { GET: exportNiche } = await import("../app/api/export/niche/route.ts");
const { GET: exportAssessment } = await import("../app/api/export/assessment/route.ts");
const { GET: exportHistory } = await import("../app/api/export/history/route.ts");
const { occurrenceExport } = await import("../lib/occurrence-export.ts");
const { nicheLayer, nicheSpeciesByQuery } = await import("../lib/niche.ts");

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

function get(path) {
  return new Request(`http://localhost${path}`);
}

async function read(response) {
  return {
    status: response.status,
    type: response.headers.get("content-type") ?? "",
    disposition: response.headers.get("content-disposition") ?? "",
    text: await response.text(),
  };
}

function splitCsv(text) {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return {
    comments: lines.filter((line) => line.startsWith("#")),
    data: lines.filter((line) => !line.startsWith("#")),
  };
}

function provenanceOk(comments) {
  const joined = comments.join("\n");
  return (
    comments.length >= 4 &&
    comments.every((line) => line.startsWith("#")) &&
    /Source:/.test(joined) &&
    /Source pulled:/.test(joined) &&
    /Cleaning:/.test(joined) &&
    /not a probability/i.test(joined)
  );
}

// ---------------------------------------------------------------------------
// A tiny PNG writer for the engine's JRC and terrain stubs.
// ---------------------------------------------------------------------------
const CRC = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function rgbaPng(size, pixel) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const at = y * stride + 1 + x * 4;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
      raw[at + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([header, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const DRY_TILE = rgbaPng(256, () => [0, 0, 0, 0]);
const TERRAIN_TILE = rgbaPng(256, () => [128, 150, 0, 255]);

function png(buffer) {
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => buffer,
    text: async () => "",
    json: async () => ({}),
    headers: { get: () => "image/png" },
  };
}

function json(body, status = 200) {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => new ArrayBuffer(0),
    headers: { get: () => "application/json" },
  };
}

function engineStub() {
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("elevation-tiles-prod")) return png(TERRAIN_TILE);
    if (url.includes("global-surface-water")) return png(DRY_TILE);
    if (url.includes("nominatim.openstreetmap.org")) return json({});
    if (url.includes("marine-api.open-meteo.com") || url.includes("flood-api.open-meteo.com")) return json({});
    if (url.includes("api.open-meteo.com")) {
      return json({
        timezone: "UTC",
        current: { time: "2026-12-09T12:00", temperature_2m: -4.2, wind_speed_10m: 8 },
        hourly: { time: ["2026-12-09T12:00"], temperature_2m: [-4.2] },
        daily: {},
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

console.log("PhycoLens export route test (no network)\n");

// ---------------------------------------------------------------------------
// 1. Occurrence records
// ---------------------------------------------------------------------------
{
  const harvest = occurrenceExport();
  const csv = await read(await exportOccurrences(get("/api/export/occurrences?format=csv")));
  const parts = splitCsv(csv.text);
  check("occurrences CSV answers 200", csv.status === 200, String(csv.status));
  check("occurrences CSV is text/csv", csv.type.startsWith("text/csv"), csv.type);
  check("occurrences CSV is an attachment", /attachment; filename=".+\.csv"/.test(csv.disposition), csv.disposition);
  check("occurrences CSV has the # provenance block", provenanceOk(parts.comments), `${parts.comments.length} lines`);
  check(
    "occurrences CSV header is the documented one",
    parts.data[0] === "lat,lon,records,taxon,country,cell_deg",
    parts.data[0] ?? "none",
  );
  check("occurrences CSV has every map cell", parts.data.length - 1 === harvest.cells, `${parts.data.length - 1} of ${harvest.cells}`);
  check("occurrences source has the map's record total", harvest.records > 100000, `${harvest.records} cells' records`);
  check("occurrences CSV has no personal field", !/Valentin Mazzieri|recordedBy/.test(csv.text));
  check("occurrences CSV says the index is not a probability", /not a probability/i.test(parts.comments.join("\n")));

  const geo = await read(await exportOccurrences(get("/api/export/occurrences?format=geojson")));
  const body = JSON.parse(geo.text);
  check("occurrences GeoJSON answers 200", geo.status === 200, String(geo.status));
  check("occurrences GeoJSON is application/geo+json", geo.type.startsWith("application/geo+json"), geo.type);
  check("occurrences GeoJSON is a FeatureCollection", body.type === "FeatureCollection");
  check("occurrences GeoJSON has provenance properties", body.properties?.caveat && /not a probability/i.test(body.properties.caveat));
  check("occurrences GeoJSON row count matches", body.features.length === harvest.cells, `${body.features.length}`);
  const [lon, lat] = body.features[0].geometry.coordinates;
  const expected = harvest.rows[0];
  const expectedLon = Math.round(expected.lon * 1e5) / 1e5;
  const expectedLat = Math.round(expected.lat * 1e5) / 1e5;
  check("occurrences first feature is lon, lat", lon === expectedLon && lat === expectedLat, `${lon}, ${lat}`);
  check("occurrences coordinates are in range", Math.abs(lon) <= 180 && Math.abs(lat) <= 90, `${lon}, ${lat}`);

  const emptyCsv = await read(await exportOccurrences(get("/api/export/occurrences?format=csv&taxon=not_a_real_taxon")));
  const emptyParts = splitCsv(emptyCsv.text);
  check("empty occurrence selection is 200", emptyCsv.status === 200, String(emptyCsv.status));
  check("empty occurrence CSV keeps provenance and header", provenanceOk(emptyParts.comments) && emptyParts.data.length === 1, `${emptyParts.data.length} data lines`);
  const emptyGeo = JSON.parse(
    (await read(await exportOccurrences(get("/api/export/occurrences?format=geojson&taxon=not_a_real_taxon")))).text,
  );
  check("empty occurrence GeoJSON is a valid empty collection", emptyGeo.type === "FeatureCollection" && emptyGeo.features.length === 0);

  const bad = await exportOccurrences(get("/api/export/occurrences?format=xml"));
  check("occurrences bad format is 400", bad.status === 400, String(bad.status));
}

// ---------------------------------------------------------------------------
// 2. Species niche layer
// ---------------------------------------------------------------------------
{
  const species = nicheSpeciesByQuery("Tisochrysis lutea");
  const layer = nicheLayer(species);
  const query = encodeURIComponent(species.id);
  const csv = await read(await exportNiche(get(`/api/export/niche?species=${query}&format=csv`)));
  const parts = splitCsv(csv.text);
  check("niche CSV answers 200", csv.status === 200, String(csv.status));
  check("niche CSV is text/csv", csv.type.startsWith("text/csv"), csv.type);
  check("niche CSV has the # provenance block", provenanceOk(parts.comments), `${parts.comments.length} lines`);
  check("niche CSV header is the documented one", parts.data[0] === "species,lat,lon,fit,band,limiting,water_fraction", parts.data[0] ?? "none");
  check("niche CSV has every cell", parts.data.length - 1 === layer.length, `${parts.data.length - 1} of ${layer.length}`);

  const geo = await read(await exportNiche(get(`/api/export/niche?species=${query}&format=geojson`)));
  const body = JSON.parse(geo.text);
  check("niche GeoJSON answers 200", geo.status === 200, String(geo.status));
  check("niche GeoJSON is application/geo+json", geo.type.startsWith("application/geo+json"), geo.type);
  check("niche GeoJSON has provenance properties", body.properties?.caveat && /not a probability/i.test(body.properties.caveat));
  check("niche GeoJSON has every cell", body.features.length === layer.length, `${body.features.length}`);
  const [lon, lat] = body.features[0].geometry.coordinates;
  const expectedLon = Math.round(layer[0].lon * 1e3) / 1e3;
  const expectedLat = Math.round(layer[0].lat * 1e3) / 1e3;
  check("niche first feature is lon, lat", lon === expectedLon && lat === expectedLat, `${lon}, ${lat}`);
  check("niche first feature carries fit and water fraction", typeof body.features[0].properties.fit === "number" && typeof body.features[0].properties.waterFraction === "number");

  const bad = await exportNiche(get(`/api/export/niche?species=${query}&format=excel`));
  check("niche bad format is 400", bad.status === 400, String(bad.status));
  const unknown = await exportNiche(get("/api/export/niche?species=not_a_species&format=csv"));
  check("niche unknown species is 404", unknown.status === 404, String(unknown.status));
}

// ---------------------------------------------------------------------------
// 3. Point assessment. A dry Moscow point is a real answer with an empty index.
// ---------------------------------------------------------------------------
{
  globalThis.fetch = engineStub();
  const json = await read(await exportAssessment(get("/api/export/assessment?lat=55.7558&lon=37.6173&format=json")));
  const body = JSON.parse(json.text);
  check("assessment JSON answers 200", json.status === 200, String(json.status));
  check("assessment JSON is application/json", json.type.startsWith("application/json"), json.type);
  check("assessment JSON has provenance", Boolean(body.provenance?.source) && /not a probability/i.test(body.provenance.caveat));
  check("assessment JSON carries the full reading", body.assessment?.ok === true && Boolean(body.assessment.habitat) && Boolean(body.assessment.water));
  check("assessment JSON is a valid empty index on land", body.assessment.habitat.score10 === null && body.assessment.habitat.band === "none");
  check("assessment JSON keeps the point", body.assessment.point.lat === 55.7558 && body.assessment.point.lon === 37.6173);
  check("assessment JSON is an attachment", /attachment; filename=".+\.json"/.test(json.disposition), json.disposition);

  const csv = await read(await exportAssessment(get("/api/export/assessment?lat=55.7558&lon=37.6173&format=csv")));
  const parts = splitCsv(csv.text);
  check("assessment CSV answers 200", csv.status === 200, String(csv.status));
  check("assessment CSV is text/csv", csv.type.startsWith("text/csv"), csv.type);
  check("assessment CSV has the # provenance block", provenanceOk(parts.comments), `${parts.comments.length} lines`);
  check("assessment CSV header starts with lat,lon", parts.data[0]?.startsWith("lat,lon,checked_at,index_10"), parts.data[0] ?? "none");
  check("assessment CSV has exactly one row", parts.data.length === 2, `${parts.data.length - 1} rows`);
  check("assessment CSV keeps the dry reading", parts.data[1]?.startsWith("55.7558,37.6173,") && /,none,/.test(parts.data[1] ?? ""));

  const badFormat = await exportAssessment(get("/api/export/assessment?lat=55.7558&lon=37.6173&format=xml"));
  check("assessment bad format is 400", badFormat.status === 400, String(badFormat.status));
  const badPoint = await exportAssessment(get("/api/export/assessment?lat=91&lon=0&format=json"));
  check("assessment bad latitude is 400", badPoint.status === 400, String(badPoint.status));
}

// ---------------------------------------------------------------------------
// 4. Bloom history. The month route is stubbed; the export is the panel's series.
// ---------------------------------------------------------------------------
{
  const stubHistory = (status) => async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/bloom/history")) {
      const month = new URL(url).searchParams.get("month");
      const measured = status === "measured";
      return new Response(
        JSON.stringify({
          ok: true,
          status,
          date: measured ? `${month}-12` : null,
          ndci: measured ? 0.071 : null,
          cloudPct: measured ? 8 : null,
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  globalThis.fetch = stubHistory("measured");
  const csv = await read(await exportHistory(get("/api/export/history?lat=55.7558&lon=37.6173&format=csv")));
  const parts = splitCsv(csv.text);
  check("history CSV answers 200", csv.status === 200, String(csv.status));
  check("history CSV is text/csv", csv.type.startsWith("text/csv"), csv.type);
  check("history CSV has the # provenance block", provenanceOk(parts.comments), `${parts.comments.length} lines`);
  check("history CSV header is month,date,ndci", parts.data[0] === "month,date,ndci", parts.data[0] ?? "none");
  check("history CSV has the five clear readings", parts.data.length - 1 === 5, `${parts.data.length - 1} rows`);
  check("history CSV rounds NDCI to three places", /,0\.071$/.test(parts.data[1] ?? ""), parts.data[1] ?? "none");

  const badFormat = await exportHistory(get("/api/export/history?lat=55.7558&lon=37.6173&format=geojson"));
  check("history bad format is 400", badFormat.status === 400, String(badFormat.status));
  const tooMany = await read(await exportHistory(get("/api/export/history?lat=55.7558&lon=37.6173&months=9")));
  check("history asks for too many months and says so", tooMany.status === 400 && /at most 8/.test(tooMany.text), `${tooMany.status}`);

  globalThis.fetch = stubHistory("no-water-pixels");
  const empty = await read(await exportHistory(get("/api/export/history?lat=55.7558&lon=37.6173&format=csv")));
  const emptyParts = splitCsv(empty.text);
  check("empty history is still 200", empty.status === 200, String(empty.status));
  check("empty history keeps provenance and header", provenanceOk(emptyParts.comments) && emptyParts.data.length === 1, `${emptyParts.data.length} data lines`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
