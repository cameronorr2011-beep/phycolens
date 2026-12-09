#!/usr/bin/env node
/**
 * The dry-click subrequest test, with no network: every upstream is a stub.
 *
 * Moscow 55.7558, 37.6173 is a dry point that used to run the 10 km JRC scan on
 * top of everything else and then starve terrain. This test counts every
 * outbound request the prediction makes, proves terrain is the first one, and
 * fails above 18. A second case makes Nominatim hang and checks that the click
 * still answers inside 6 s, with the failure written into the check.
 *
 *   node scripts/test-predict-russia.mjs
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The engine uses the tsconfig "@/..." alias and extensionless imports. Node
// does not read tsconfig, so both are resolved here.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const alias = specifier.startsWith("@/")
      ? path.join(root, specifier.slice(2))
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:")
        ? path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
        : null;
    if (alias) {
      for (const candidate of [alias, `${alias}.ts`, `${alias}.tsx`, `${alias}.js`, path.join(alias, "index.ts")]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    // data/*.json is imported without an import attribute by the cached prior.
    // Serve it as a module here so Node does not need the attribute.
    if (url.startsWith("file:") && url.endsWith(".json")) {
      const text = readFileSync(fileURLToPath(url), "utf8");
      return { format: "module", source: `export default ${text};`, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { predictPoint } = await import("../lib/predict/engine.ts");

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
// A tiny PNG writer, so the JRC and terrain stubs return real tiles.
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

/** Transparent JRC pixel: not water, at every tile pixel. */
const DRY_TILE = rgbaPng(256, () => [0, 0, 0, 0]);
/** Terrain pixel: 150 m above sea level (128 * 256 + 150 - 32768). */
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

const MOSCOW = { lat: 55.7558, lon: 37.6173 };
const MOSCOW_2 = { lat: 55.7601, lon: 37.6202 };

function stub(overrides = {}) {
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    for (const [needle, handler] of Object.entries(overrides)) {
      if (url.includes(needle)) return handler(url);
    }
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

let calls = [];

console.log("PhycoLens dry-click subrequest test (stubbed network)\n");

// 1. A cold dry click in Moscow: count every request and keep it under 18.
{
  calls = [];
  globalThis.fetch = stub();
  const started = Date.now();
  const answer = await predictPoint(MOSCOW.lat, MOSCOW.lon);
  const elapsed = Date.now() - started;

  check("the click answers", answer.ok === true);
  check("terrain is the first request", calls[0]?.includes("elevation-tiles-prod"), calls[0] ?? "none");
  check("the fetch count stays at 18 or below", calls.length <= 18, `${calls.length} fetches`);

  const terrain = answer.inputs.find((input) => input.key === "terrain");
  check("terrain is present on a dry point", terrain?.state === "measured" && terrain?.value !== null, `${terrain?.state} ${terrain?.value}`);
  check("terrain shows the real elevation", terrain?.value === 150, String(terrain?.value));
  check("the dry click has no score", answer.habitat.score10 === null && answer.habitat.band === "none");
  check("the dry click says why", /dry land|no water/i.test(answer.habitat.sentence), answer.habitat.sentence);

  check("the point water check answered", answer.water.checks.some((c) => c.id === "jrc" && c.status !== "failed"));
  check("the 10 km scan answered", answer.water.checks.some((c) => c.id === "water-near" && c.status === "no-water"));
  check("no check was silently dropped", answer.water.checks.length === 3, `${answer.water.checks.length} checks`);
  check("every check carries a detail", answer.water.checks.every((c) => typeof c.detail === "string" && c.detail.length > 0));

  check("the cold dry click is fast", elapsed < 6000, `${elapsed} ms`);
}

// 2. A slow Nominatim is a soft failure, and the click still answers in 6 s.
{
  calls = [];
  globalThis.fetch = stub({
    "nominatim.openstreetmap.org": () => new Promise(() => {}),
  });
  const started = Date.now();
  const answer = await predictPoint(MOSCOW_2.lat, MOSCOW_2.lon);
  const elapsed = Date.now() - started;

  const osm = answer.water.checks.find((c) => c.id === "osm-reverse");
  check("a slow Nominatim is a failed check, not a throw", osm?.status === "failed", String(osm?.status));
  check("the failure says it timed out in plain words", /did not answer within 3 s/.test(osm?.detail ?? ""), osm?.detail ?? "");
  check("the click still answers inside 6 s", elapsed < 6000, `${elapsed} ms`);
  check("terrain still answered beside a slow Nominatim", answer.inputs.find((i) => i.key === "terrain")?.state === "measured");
  check("the fetch count still stays at 18 or below", calls.length <= 18, `${calls.length} fetches`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
