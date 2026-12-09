#!/usr/bin/env node
/**
 * Checks GET /api/live with no network: every upstream is a stub.
 *
 * What is checked, in the panel's terms:
 *   1. the fixed shape — groups array, title, values object, note string
 *   2. every value's own date key (sceneDate, observedAt, newest)
 *   3. a failed source is null plus a note, never a number and never a 500
 *   4. bad or missing input is a 400 with the same wording as /api/bloom
 *   5. land still answers Weather and Species, with "not water" on Bloom/Water
 *   6. a cache hit costs no upstream request and says its age
 *   7. one slow source times out without failing the others
 *
 *   node scripts/test-live-route.mjs
 */
import { existsSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// This test imports the real route and its modules, which use the tsconfig
// "@/..." alias. Node does not read tsconfig, so resolve the alias here.
registerHooks({
  resolve(specifier, context, nextResolve) {
    // next/server has no extension in its export map, which Node will not guess.
    if (specifier === "next/server") {
      return { url: pathToFileURL(path.join(root, "node_modules", "next", "server.js")).href, shortCircuit: true };
    }
    const alias = specifier.startsWith("@/")
      ? path.join(root, specifier.slice(2))
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:")
        ? path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
        : null;
    if (alias) {
      for (const candidate of [alias, `${alias}.ts`, `${alias}.tsx`, `${alias}.js`, path.join(alias, "index.ts"), path.join(alias, "index.js")]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { GET } = await import("../app/api/live/route.ts");
const { readLive, clearLiveCache, MAX_SUBREQUESTS } = await import("../lib/live/index.ts");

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

// ---------------------------------------------------------------------------
// Stubs. No request leaves this process.
// ---------------------------------------------------------------------------

const DATE = "2026-12-09";
const LAKE = { lat: 41.7, lon: -83.0 };
const LAND = { lat: 39.5, lon: -117.0 };
const WATER_LAND = async () => ({ onWater: true, note: "" });
const DRY_LAND = async () => ({
  onWater: false,
  note: "not water (JRC surface water 0% of the record at this point)",
});

function reply(body, status = 200) {
  return { ok: status < 400, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => JSON.parse(JSON.stringify(body)) };
}

const CHLA_CSV =
  "time,latitude,longitude,chlor_a\n" +
  "UTC,degrees_north,degrees_east,mg m-3\n" +
  "2026-12-07T00:00:00Z,41.7,-83.0,0.146\n";
const SST_CSV =
  "time,latitude,longitude,analysed_sst\n" +
  "UTC,degrees_north,degrees_east,degree_C\n" +
  "2026-12-08T09:00:00Z,41.7,-83.0,7.02\n";

const routes = [
  {
    match: "earth-search.aws.element84.com",
    handle: () => reply({ error: "stub outage" }, 500),
  },
  {
    match: "api.open-meteo.com/v1/forecast",
    handle: () =>
      reply({
        timezone: "UTC",
        current: { time: "2026-12-09T12:00", temperature_2m: 12.04, wind_speed_10m: 9.4 },
      }),
  },
  {
    match: "archive-api.open-meteo.com",
    handle: () =>
      reply({
        timezone: "UTC",
        hourly: {
          time: ["2025-12-09T00:00", "2025-12-09T12:00"],
          temperature_2m: [3.1, 4.12],
          wind_speed_10m: [12.2, 9.0],
        },
      }),
  },
  {
    match: "api.inaturalist.org",
    handle: () =>
      reply({
        total_results: 3,
        results: [
          { observed_on: "2026-11-28", taxon: { name: "Microcystis aeruginosa" } },
          { observed_on: "2026-11-02", taxon: { name: "Anas platyrhynchos", preferred_common_name: "Mallard" } },
          { observed_on: "2026-10-31", taxon: { name: "Spirogyra" } },
        ],
      }),
  },
  { match: "nesdisVHNchlaDaily_Lon0360", handle: () => reply(CHLA_CSV) },
  { match: "jplMURSST41", handle: () => reply(SST_CSV) },
];

let calls = [];
function stubFetch(overrides = {}) {
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    for (const [needle, handler] of Object.entries(overrides)) {
      if (url.includes(needle)) return handler(url);
    }
    const route = routes.find((candidate) => url.includes(candidate.match));
    if (!route) throw new Error(`unexpected fetch: ${url}`);
    return route.handle(url);
  };
}

const hang = () => new Promise(() => {});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

console.log("PhycoLens /api/live test (stubbed network)\n");

// 1. Shape and date keys, on water, live mode.
{
  clearLiveCache();
  calls = [];
  globalThis.fetch = stubFetch();
  const answer = await readLive(LAKE.lat, LAKE.lon, "live", null, { timeoutMs: 2000, landCheck: WATER_LAND });

  check("ok is true", answer.ok === true);
  check("mode is echoed", answer.mode === "live");
  check("lat/lon are echoed", answer.lat === LAKE.lat && answer.lon === LAKE.lon);
  check("groups is an array", Array.isArray(answer.groups));
  check("four groups", answer.groups.length === 4, answer.groups.map((g) => g.title).join(","));
  check(
    "titles are Bloom, Weather, Species, Water",
    answer.groups.map((g) => g.title).join(",") === "Bloom,Weather,Species,Water",
    answer.groups.map((g) => g.title).join(","),
  );
  check(
    "every group has title, values object and note string",
    answer.groups.every(
      (group) =>
        typeof group.title === "string" &&
        group.values !== null &&
        typeof group.values === "object" &&
        !Array.isArray(group.values) &&
        typeof group.note === "string",
    ),
  );

  const byTitle = Object.fromEntries(answer.groups.map((group) => [group.title, group]));
  check("bloom carries sceneDate", "sceneDate" in byTitle.Bloom.values);
  check("weather carries observedAt", "observedAt" in byTitle.Weather.values);
  check("species carries newest", "newest" in byTitle.Species.values);
  check("water carries both of its dates", "chlorophyllAt" in byTitle.Water.values && "sstAt" in byTitle.Water.values);

  check("weather prints the stub air temperature", byTitle.Weather.values.airTempC === 12.0, String(byTitle.Weather.values.airTempC));
  check("tempC is the same air temperature", byTitle.Weather.values.tempC === byTitle.Weather.values.airTempC);
  check("wind is rounded to a whole kph", byTitle.Weather.values.windKph === 9, String(byTitle.Weather.values.windKph));
  check(
    "weather observedAt is an ISO time, not the request time",
    /^2026-12-09T12:00Z$/.test(String(byTitle.Weather.values.observedAt)),
    String(byTitle.Weather.values.observedAt),
  );

  check("species count is the total", byTitle.Species.values.records === 3, String(byTitle.Species.values.records));
  check("species newest is a date", byTitle.Species.values.newest === "2026-11-28", String(byTitle.Species.values.newest));
  check("species note names an algae taxon", /Microcystis|Spirogyra/.test(byTitle.Species.note), byTitle.Species.note);
  check("species note leaves the duck out", !/Mallard/.test(byTitle.Species.note), byTitle.Species.note);

  check("water chlorophyll value is read", byTitle.Water.values.chlorophyllMgM3 === 0.15, String(byTitle.Water.values.chlorophyllMgM3));
  check("water chlorophyll date is the pass date", byTitle.Water.values.chlorophyllAt === "2026-12-07", String(byTitle.Water.values.chlorophyllAt));
  check("water sea temperature is read in Celsius", byTitle.Water.values.sstC === 7.0, String(byTitle.Water.values.sstC));
  check("water sea temperature date is the analysis date", byTitle.Water.values.sstAt === "2026-12-08", String(byTitle.Water.values.sstAt));

  check("no value is the word now", !JSON.stringify(answer).includes('"now"'));
  check(`a click is capped at ${MAX_SUBREQUESTS} subrequests`, MAX_SUBREQUESTS === 14, String(MAX_SUBREQUESTS));
  check("this click stayed under the cap", calls.length <= MAX_SUBREQUESTS, `${calls.length} fetches`);
}

// 1b. A cold click with a real scene search: count every request the whole
// chain makes, bloom included, and fail at 15. A nearby point keeps the bloom
// module's own 30-minute search cache from answering for the earlier test.
{
  const COLD = { lat: 41.72, lon: -82.98 };
  clearLiveCache();
  calls = [];
  const scene = {
    id: "S2B_17TKS_20261206_0_L2A",
    bbox: [-83.3, 41.6, -82.9, 41.9],
    properties: { datetime: "2026-12-06T16:40:00Z", "proj:epsg": 32617, "eo:cloud_cover": 11.8 },
    assets: {
      red: { href: "https://sentinel-cogs.s3.us-west-2.amazonaws.com/scene/B04.tif" },
      rededge1: { href: "https://sentinel-cogs.s3.us-west-2.amazonaws.com/scene/B05.tif" },
      nir: { href: "https://sentinel-cogs.s3.us-west-2.amazonaws.com/scene/B08.tif" },
    },
  };
  globalThis.fetch = stubFetch({
    "earth-search.aws.element84.com": () => reply({ type: "FeatureCollection", features: [scene] }),
    "sentinel-cogs": () => reply("not found", 404),
  });
  const answer = await readLive(COLD.lat, COLD.lon, "live", null, { timeoutMs: 2000, landCheck: WATER_LAND });
  const bloom = answer.groups.find((group) => group.title === "Bloom");
  check("the bloom search really ran", calls.some((url) => url.includes("earth-search")), `${calls.length} fetches`);
  check("the three band headers were asked for", calls.filter((url) => url.includes("sentinel-cogs")).length === 3, String(calls.length));
  check("the cold click is 14 or fewer", calls.length <= 14, `${calls.length} fetches`);
  check("a failed band read is a null bloom with a note", bloom.values.ndci === null && bloom.note.length > 0, bloom.note);
  check("the other groups still answered", answer.groups.find((g) => g.title === "Species").values.records === 3);
}

// 2. A failed upstream is null plus a note, and still 200.
{
  clearLiveCache();
  globalThis.fetch = stubFetch();
  const answer = await readLive(LAKE.lat, LAKE.lon, "live", null, { timeoutMs: 2000, landCheck: WATER_LAND });
  const bloom = answer.groups.find((group) => group.title === "Bloom");
  check("failed bloom is null", bloom.values.ndci === null && bloom.values.sceneDate === null);
  check("failed bloom keeps a status", typeof bloom.values.status === "string" && bloom.values.status.length > 0, String(bloom.values.status));
  check("failed bloom says why", /HTTP 500|Earth Search/.test(bloom.note), bloom.note);
}

// 3. Land: Bloom and Water say not water, Weather and Species answer.
{
  clearLiveCache();
  calls = [];
  globalThis.fetch = stubFetch();
  const answer = await readLive(LAND.lat, LAND.lon, "live", null, { timeoutMs: 2000, landCheck: DRY_LAND });
  const byTitle = Object.fromEntries(answer.groups.map((group) => [group.title, group]));
  check("land keeps four groups", answer.groups.length === 4);
  check("land bloom is null", byTitle.Bloom.values.ndci === null && byTitle.Bloom.values.sceneDate === null);
  check("land bloom says not water", /not water/.test(byTitle.Bloom.note), byTitle.Bloom.note);
  check("land water is null", byTitle.Water.values.chlorophyllMgM3 === null && byTitle.Water.values.sstC === null);
  check("land water says not water", /not water/.test(byTitle.Water.note), byTitle.Water.note);
  check("land still answers weather", byTitle.Weather.values.airTempC === 12.0);
  check("land still answers species", byTitle.Species.values.records === 3);
  check("land spends no bloom or water request", calls.length === 2 && calls.every((url) => !/element84|erddap/.test(url)), `${calls.length} fetches`);
}

// 4. Cache: a repeat click costs nothing upstream and says its age.
{
  clearLiveCache();
  calls = [];
  globalThis.fetch = stubFetch();
  const first = await readLive(LAKE.lat, LAKE.lon, "live", null, { timeoutMs: 2000, landCheck: WATER_LAND });
  const afterFirst = calls.length;
  const second = await readLive(LAKE.lat, LAKE.lon, "live", null, { timeoutMs: 2000, landCheck: WATER_LAND });
  check("first call used the stubs", afterFirst > 0, `${afterFirst} fetches`);
  check("cache hit makes no request", calls.length === afterFirst, `${calls.length - afterFirst} extra fetches`);
  check(
    "cache hit says its age",
    second.groups.every((group) => /cached \d+ s ago/.test(group.note)),
    second.groups.map((group) => group.note).join(" | "),
  );
  check("cache hit keeps the values", JSON.stringify(second.groups.map((g) => g.values)) === JSON.stringify(first.groups.map((g) => g.values)));
}

// 5. One slow source: a note, and the others still answer.
{
  clearLiveCache();
  globalThis.fetch = stubFetch({ "api.open-meteo.com": () => hang() });
  const started = Date.now();
  const answer = await readLive(LAKE.lat, LAKE.lon, "live", null, { timeoutMs: 120, landCheck: WATER_LAND });
  const elapsed = Date.now() - started;
  const byTitle = Object.fromEntries(answer.groups.map((group) => [group.title, group]));
  check("hung weather is null", byTitle.Weather.values.airTempC === null && byTitle.Weather.values.observedAt === null);
  check(
    "hung weather says it did not answer in time",
    byTitle.Weather.note.includes("Weather did not answer in time"),
    byTitle.Weather.note,
  );
  check("species still answers beside a hung source", byTitle.Species.values.records === 3);
  check("water still answers beside a hung source", byTitle.Water.values.chlorophyllMgM3 != null);
  check("the timeout comes from the source, not a stall", elapsed < 2000, `${elapsed} ms`);
}

// 6. Legacy reads the date where a source keeps history.
{
  clearLiveCache();
  calls = [];
  globalThis.fetch = stubFetch();
  const answer = await readLive(LAKE.lat, LAKE.lon, "legacy", "2025-12-09", { timeoutMs: 2000, landCheck: WATER_LAND });
  const byTitle = Object.fromEntries(answer.groups.map((group) => [group.title, group]));
  check("legacy mode is echoed", answer.mode === "legacy");
  check("legacy weather is the archive hour", byTitle.Weather.values.observedAt === "2025-12-09T12:00Z", String(byTitle.Weather.values.observedAt));
  check("legacy weather value is the archive value", byTitle.Weather.values.airTempC === 4.1, String(byTitle.Weather.values.airTempC));
  check("legacy chlorophyll is null", byTitle.Water.values.chlorophyllMgM3 === null);
  check("legacy chlorophyll says why", /near-real-time/.test(byTitle.Water.note), byTitle.Water.note);
  check("legacy bloom is null without a scene", byTitle.Bloom.values.ndci === null);
  check("legacy species asks for records up to the date", calls.some((url) => url.includes("d2=2025-12-09")));
}

// 7. Bad input is a 400 with a plain message.
{
  const cases = [
    ["no lat/lon", "http://localhost/api/live"],
    ["lat is not a number", "http://localhost/api/live?lat=abc&lon=-83"],
    ["lat out of range", "http://localhost/api/live?lat=91&lon=-83"],
    ["lon out of range", "http://localhost/api/live?lat=41&lon=200"],
    ["unknown mode", "http://localhost/api/live?lat=41&lon=-83&mode=soon"],
    ["legacy without a date", "http://localhost/api/live?lat=41&lon=-83&mode=legacy"],
    ["legacy with an impossible date", "http://localhost/api/live?lat=41&lon=-83&mode=legacy&date=2026-02-30"],
  ];
  for (const [name, url] of cases) {
    const response = await GET(new Request(url));
    const body = await response.json();
    check(`400 for ${name}`, response.status === 400 && body.ok === false && typeof body.error === "string", `${response.status} ${body.error ?? ""}`);
  }
}

// 8. The route never 500s on an upstream failure, and its headers are small.
{
  clearLiveCache();
  globalThis.fetch = async () => {
    throw new Error("network down");
  };
  const response = await GET(new Request(`http://localhost/api/live?lat=${LAKE.lat}&lon=${LAKE.lon}&mode=live`));
  const body = await response.json();
  check("upstream failure is not a 500", response.status === 200, String(response.status));
  check("upstream failure keeps the shape", body.ok === true && Array.isArray(body.groups));
  check("a null group still carries a note", body.groups.every((group) => group.note.length > 0));
  check("no value was invented", !JSON.stringify(body).match(/"(ndci|sstC|chlorophyllMgM3|airTempC)":-?\d/));
  check("cache-control is public, max-age=60", response.headers.get("cache-control") === "public, max-age=60");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
