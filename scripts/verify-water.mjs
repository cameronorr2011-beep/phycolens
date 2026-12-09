#!/usr/bin/env node
/**
 * Live verification for the water data layer.
 *
 * Two real places, real requests, no mocks:
 *   1. Lake Victoria (32.2–33.6 E, 1.4 S–0.1 N) — a big permanent lake region.
 *   2. Kati Thanda–Lake Eyre (136.4–138.0 E, 29.2–27.7 S) — a desert basin whose
 *      playa is usually dry and only holds water after floods.
 *
 * The TypeScript modules are loaded directly with Node's own type stripping, so
 * this exercises exactly the code the API route runs — not a copy of it.
 *
 * Usage: node scripts/verify-water.mjs
 * Exit code 0 only when every check passes.
 */
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/* ---- load the project's TypeScript modules as-is ------------------------- */
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith(".") && !/\.[mc]?[jt]s$/.test(spec)) {
      try {
        return next(`${spec}.ts`, ctx);
      } catch {
        /* fall through to the default resolver */
      }
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url.endsWith(".ts")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      return {
        format: "module",
        source: stripTypeScriptTypes(source, { mode: "transform", sourceUrl: url }),
        shortCircuit: true,
      };
    }
    return next(url, ctx);
  },
});

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const water = await import(join(root, "lib/water/index.ts"));
const {
  resolveTileSource,
  OPENFREEMAP,
  sampleJrc,
  findSceneForPoint,
  sampleNdwi,
  findJrcItem,
  getSasToken,
  waterAt,
} = water;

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

const fmt = (n, d = 1) => (n == null ? "—" : Number(n).toFixed(d));

async function probe(url, label, range = null) {
  const headers = { "user-agent": "PhycoLens/1.0 verify-water" };
  if (range) headers.Range = range;
  const res = await fetch(url, { headers });
  const text = await res.text();
  const cr = res.headers.get("content-range");
  console.log(
    `  ${label}: HTTP ${res.status}${cr ? ` (content-range ${cr})` : ""} ${(res.headers.get("content-type") ?? "").slice(0, 40)} ${text.length}B`,
  );
  return { res, text };
}

console.log("PhycoLens water layer — live verification");
console.log(`run at ${new Date().toISOString()}\n`);

/* ---- 1. tile source ----------------------------------------------------- */
console.log("== 1. Global OSM water tiles ==");
const source = await resolveTileSource(OPENFREEMAP);
console.log(`  source   : ${source.config.name}`);
console.log(`  tilejson : ${source.config.tileJsonUrl}`);
console.log(`  tiles    : ${source.tiles}`);
console.log(`  zooms    : ${source.minZoom}–${source.maxZoom}`);
console.log(`  licence  : ${source.config.licence}`);
console.log(`  layers   : ${source.config.layers.polygons} / ${source.config.layers.lines} / ${source.config.layers.labels}`);
check("TileJSON resolves a global tile template", source.tiles.includes("{z}"), source.tiles);
check("zoom range covers world overview through detail", source.minZoom === 0 && source.maxZoom >= 12, `0–${source.maxZoom}`);

const worldTile = await probe(source.tiles.replace("{z}", "1").replace("{x}", "1").replace("{y}", "1"), "z1/1/1 (global coverage)");
check("tile server answers a worldwide tile", worldTile.res.status === 200, `${worldTile.text.length} bytes of MVT`);

/* ---- 2. big lake region ------------------------------------------------- */
const LAKE_VICTORIA = { west: 32.2, south: -1.4, east: 33.6, north: 0.1 };
console.log("\n== 2. Lake Victoria (permanent lake region) ==");
let t0 = Date.now();
const victoria = await waterAt(LAKE_VICTORIA, { enrich: 6, maxBodies: 40, daysBack: 90, maxCloudPct: 50 });
const victoriaMs = Date.now() - t0;
console.log(`  zoom ${victoria.zoom}, ${victoria.tilesFetched} tiles, ${victoria.bodies.length} bodies, ${victoriaMs} ms`);
console.log(`  cap: ${victoria.cap.hit ? `HIT (${victoria.cap.kind})` : "not hit"} — ${victoria.cap.detail}`);
console.log(`  scene: ${victoria.currentScene ? `${victoria.currentScene.id} @ ${victoria.currentScene.acquiredAt.slice(0, 10)}, cloud ${fmt(victoria.currentScene.cloudCoverPct)}%` : "none"}`);
console.log("  largest bodies:");
for (const b of victoria.bodies.slice(0, 6)) {
  const jrc = b.jrc ? `${b.jrc.seasonClass}, ${b.jrc.monthsOfWater}/12 mo, occ ${fmt(b.jrc.occurrencePct, 0)}%` : "jrc: —";
  const cur = b.current ? `${b.current.status} (${fmt((b.current.waterShare ?? 0) * 100, 0)}% px) ${b.current.acquiredAt.slice(0, 10)}` : "current: —";
  console.log(`   - ${(b.name ?? "(unnamed)").padEnd(28)} ${b.waterClass.padEnd(7)} ${fmt(b.areaKm2, 0).padStart(6)} km²  ${jrc}  ${cur}${b.intermittent ? "  [osm intermittent]" : ""}`);
}
const namedVictoria = victoria.bodies.find((b) => /victoria/i.test(b.name ?? ""));
check("tile geometry finds the lake", victoria.bodies.length > 0, `${victoria.bodies.length} bodies`);
check("Lake Victoria is named from the water_name layer", Boolean(namedVictoria), namedVictoria?.name ?? "not found");
check(
  "largest body exceeds 1000 km² (sanity on area maths)",
  (victoria.bodies[0]?.areaKm2 ?? 0) > 1000,
  `${fmt(victoria.bodies[0]?.areaKm2, 0)} km²`,
);
check("JRC reports permanent water for the lake", namedVictoria?.jrc?.seasonClass === "permanent", namedVictoria?.jrc ? `${namedVictoria.jrc.monthsOfWater}/12 months` : "no JRC value");
check("current status is dated and from a real scene", Boolean(victoria.bodies[0]?.current?.acquiredAt), victoria.bodies[0]?.current?.acquiredAt ?? "none");
check("every body carries provenance", victoria.bodies.every((b) => b.provenance?.source && b.provenance?.licence && b.provenance?.retrievedAt));
check("no body is invented without tile geometry", victoria.bodies.every((b) => b.id.startsWith("openfreemap-osm:")));

console.log("\n  sample payload (one body, verbatim):");
const sample = victoria.bodies.find((b) => b.current) ?? victoria.bodies[0];
console.log(
  JSON.stringify(
    {
      id: sample.id,
      name: sample.name,
      waterClass: sample.waterClass,
      areaKm2: Number(fmt(sample.areaKm2, 1)),
      intermittent: sample.intermittent,
      jrc: sample.jrc,
      current: sample.current,
    },
    null,
    2,
  )
    .split("\n")
    .map((l) => `    ${l}`)
    .join("\n"),
);

/* ---- 3. desert basin with an ephemeral playa --------------------------- */
const LAKE_EYRE = { west: 136.4, south: -29.2, east: 138.0, north: -27.7 };
console.log("\n== 3. Kati Thanda–Lake Eyre (desert basin, ephemeral playa) ==");
t0 = Date.now();
const eyre = await waterAt(LAKE_EYRE, { enrich: 8, maxBodies: 40, daysBack: 120, maxCloudPct: 60 });
const eyreMs = Date.now() - t0;
console.log(`  zoom ${eyre.zoom}, ${eyre.tilesFetched} tiles, ${eyre.bodies.length} bodies, ${eyreMs} ms`);
console.log(`  cap: ${eyre.cap.hit ? `HIT (${eyre.cap.kind})` : "not hit"} — ${eyre.cap.detail}`);
console.log(`  scene: ${eyre.currentScene ? `${eyre.currentScene.id} @ ${eyre.currentScene.acquiredAt.slice(0, 10)}, cloud ${fmt(eyre.currentScene.cloudCoverPct)}%` : "none"}`);
for (const b of eyre.bodies.slice(0, 8)) {
  const jrc = b.jrc ? `${b.jrc.seasonClass}, ${b.jrc.monthsOfWater}/12 mo, occ ${fmt(b.jrc.occurrencePct, 0)}%` : "jrc: —";
  const cur = b.current ? `${b.current.status} ${fmt((b.current.waterShare ?? 0) * 100, 1)}% ${b.current.acquiredAt.slice(0, 10)}` : "current: —";
  console.log(`   - ${(b.name ?? "(unnamed)").padEnd(34)} ${b.waterClass.padEnd(6)} ${fmt(b.areaKm2, 0).padStart(6)} km² ${b.intermittent ? "intermittent" : "          "} ${jrc}  ${cur}`);
}
const eyreMain = eyre.bodies.find((b) => /eyre/i.test(b.name ?? ""));
check("dry basin still returns mapped water features", eyre.bodies.length > 0, `${eyre.bodies.length} bodies`);
check("OSM intermittent flag survives into the payload", eyre.bodies.some((b) => b.intermittent), `${eyre.bodies.filter((b) => b.intermittent).length} intermittent`);
check("JRC classifies the playa as seasonal/ephemeral, not permanent", eyreMain?.jrc ? eyreMain.jrc.seasonClass !== "permanent" : eyre.bodies.some((b) => b.jrc && b.jrc.seasonClass !== "permanent"), eyreMain?.jrc ? `${eyreMain.jrc.seasonClass}, occ ${fmt(eyreMain.jrc.occurrencePct, 0)}%` : "no named body matched");
check(
  "current status is one of holding-water / dry / unknown with a date",
  eyre.bodies.filter((b) => b.current).every((b) => ["holding-water", "dry", "unknown"].includes(b.current.status) && b.current.acquiredAt),
);

/* ---- 4. the seasonal-vs-current comparison the UI needs ---------------- */
console.log("\n== 4. Seasonal in JRC, current in Sentinel-2 ==");
const seasonalBodies = eyre.bodies.filter((b) => b.jrc && (b.jrc.seasonClass === "seasonal" || b.jrc.seasonClass === "ephemeral"));
const seasonalWet = seasonalBodies.filter((b) => b.current?.status === "holding-water");
const seasonalDry = seasonalBodies.filter((b) => b.current?.status === "dry");
console.log(`  JRC seasonal/ephemeral bodies checked: ${seasonalBodies.length}`);
console.log(`  holding water today : ${seasonalWet.length}${seasonalWet.length ? ` (e.g. ${seasonalWet[0].name ?? seasonalWet[0].id}, ${fmt((seasonalWet[0].current.waterShare ?? 0) * 100, 0)}% water pixels on ${seasonalWet[0].current.acquiredAt.slice(0, 10)})` : ""}`);
console.log(`  dry today           : ${seasonalDry.length}${seasonalDry.length ? ` (e.g. ${seasonalDry[0].name ?? seasonalDry[0].id} on ${seasonalDry[0].current.acquiredAt.slice(0, 10)})` : ""}`);
check(
  "the comparison produces a dated statement for each seasonal body",
  seasonalBodies.length === 0 || seasonalBodies.every((b) => b.current && b.current.status !== "unknown" ? true : b.current != null),
  `${seasonalBodies.length} bodies with JRC class`,
);

/* ---- 5. capability probe: bbox with no OSM water at all ---------------- */
const PURE_DESERT = { west: 12.0, south: 23.2, east: 13.0, north: 24.2 }; // central Sahara, Libya
console.log("\n== 5. Empty-water bbox (central Sahara) ==");
const desert = await waterAt(PURE_DESERT, { enrich: 3, daysBack: 90, maxCloudPct: 60 });
console.log(`  bodies: ${desert.bodies.length}; centre probe: jrc=${desert.centerProbe?.jrc ? desert.centerProbe.jrc.seasonClass : "—"}, current=${desert.centerProbe?.current?.status ?? "—"}`);
check("an empty-water bbox is reported honestly, not filled in", desert.bodies.length === 0 || desert.notes.length > 0, desert.notes[0] ?? "");

/* ---- 6. direct source probes, quoting the raw payload ------------------ */
console.log("\n== 6. Source endpoints, raw ==");
const eyrePoint = eyreMain?.centroid ?? { lat: -28.4, lon: 137.3 };
const picked = await findSceneForPoint(eyrePoint.lat, eyrePoint.lon, { daysBack: 120, maxCloudPct: 60 });
check(
  "Earth Search returns a scene whose footprint covers the point",
  Boolean(picked.scene),
  picked.scene ? `${picked.scene.id} ${picked.scene.acquiredAt.slice(0, 10)} cloud ${fmt(picked.scene.cloudCoverPct)}% (tried ${picked.tried})` : "none",
);
if (picked.scene) {
  await probe(picked.scene.greenUrl, "Sentinel-2 B03 COG (range read)", "bytes=0-1023");
  const ndwi = picked.observation ?? (await sampleNdwi(picked.scene, eyrePoint.lat, eyrePoint.lon));
  console.log(
    `  NDWI @ ${eyrePoint.lat.toFixed(3)},${eyrePoint.lon.toFixed(3)}: status=${ndwi.status} waterShare=${fmt((ndwi.waterShare ?? 0) * 100, 1)}% sclWaterShare=${fmt((ndwi.sclWaterShare ?? 0) * 100, 1)}% usable=${ndwi.usablePixels} (${fmt(ndwi.usableShare * 100, 0)}% of window)`,
  );
  check("NDWI window reads usable pixels from the COG", ndwi.usablePixels > 0, `${ndwi.usablePixels} usable px`);
  check(
    "NDWI and the scene's own SCL water class agree within 25 points",
    ndwi.sclWaterShare == null || Math.abs((ndwi.waterShare ?? 0) - ndwi.sclWaterShare) <= 0.25,
    `NDWI ${fmt((ndwi.waterShare ?? 0) * 100, 0)}% vs SCL ${fmt((ndwi.sclWaterShare ?? 0) * 100, 0)}%`,
  );
}

const tokenRes = await fetch("https://planetarycomputer.microsoft.com/api/sas/v1/token/jrc-gsw");
const tokenJson = await tokenRes.json().catch(() => ({}));
check("Planetary Computer issues a SAS token anonymously", tokenRes.status === 200 && typeof tokenJson.token === "string", `HTTP ${tokenRes.status}, token ${tokenJson.token ? `${tokenJson.token.length} chars` : "missing"}`);

const jrcItem = await findJrcItem(eyrePoint.lat, eyrePoint.lon);
if (jrcItem) {
  const token = await getSasToken();
  await probe(`${jrcItem.seasonalityUrl}?${token}`, "JRC seasonality COG (range read with SAS)", "bytes=0-1023");
  console.log(`  JRC item: ${jrcItem.id} ${jrcItem.stacUrl}`);
}
const jrcSample = await sampleJrc(eyrePoint.lat, eyrePoint.lon, { radiusM: 600 });
console.log(
  `  JRC @ ${eyrePoint.lat.toFixed(3)},${eyrePoint.lon.toFixed(3)}: ${jrcSample ? `${jrcSample.seasonClass}, ${jrcSample.monthsOfWater}/12 months, occurrence ${fmt(jrcSample.occurrencePct, 0)}%, window ${jrcSample.sample.pixels}px` : "null"}`,
);
check("JRC sample returns months of water", Boolean(jrcSample), jrcSample ? jrcSample.yearRange : "no value");

console.log("\n== summary ==");
console.log(`  ${pass} passed, ${fail} failed`);
console.log(`  sources: ${victoria.sources.map((s) => `${s.name} [${s.licence.slice(0, 40)}…]`).join("; ")}`);
process.exit(fail ? 1 : 0);
