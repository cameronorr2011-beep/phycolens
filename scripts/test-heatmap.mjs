import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync, statSync } from "node:fs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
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

const { fieldGrid } = await import("../lib/live/field.ts");
const { clearFieldCache, readField } = await import("../lib/live/field-server.ts");
const { HEATMAP_RAMPS, rampColor, relativeLuminance, heatmapFeatures } = await import("../lib/heatmap.ts");
const { temperatureSuitability } = await import("../lib/predict/temperature.ts");
const { WEIGHTS } = await import("../lib/predict/engine.ts");
const { DENSITY_WEIGHTS } = await import("../lib/predict/density.ts");

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name} — ${detail}`);
  }
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function pointsFrom(url) {
  const q = new URL(url).searchParams;
  return q.get("latitude").split(",").map((lat, index) => ({
    lat: Number(lat),
    lon: Number(q.get("longitude").split(",")[index]),
  }));
}

const bbox = [-83.6, 41.3, -82.4, 42.1];
const grid = fieldGrid(bbox, 8, 1280);

console.log("PhycoLens heatmap test\n");
clearFieldCache();

// --- ramps -----------------------------------------------------------------
for (const layer of Object.keys(HEATMAP_RAMPS)) {
  const ramp = HEATMAP_RAMPS[layer];
  let last = -1;
  let monotonic = true;
  for (let index = 0; index <= 20; index += 1) {
    const value = ramp.domain[0] + ((ramp.domain[1] - ramp.domain[0]) * index) / 20;
    const luminance = relativeLuminance(rampColor(layer, value));
    if (luminance + 0.002 < last) monotonic = false;
    last = Math.max(last, luminance);
  }
  check(`${layer} ramp is monotonic in luminance`, monotonic);
  check(`${layer} ramp has a unit and a source`, Boolean(ramp.unit) && Boolean(ramp.source));
}

// --- phone vs desktop ------------------------------------------------------
const phone = fieldGrid(bbox, 8, 390);
const desktop = fieldGrid(bbox, 8, 1280);
check("phone has fewer cells than desktop", phone.points.length < desktop.points.length, `${phone.points.length} vs ${desktop.points.length}`);
check("phone cells are larger", phone.cellDeg > desktop.cellDeg, `${phone.cellDeg} vs ${desktop.cellDeg}`);
check("the grid states its cell size", grid.cellDeg > 0 && grid.cellLatDeg > 0 && grid.cellLonDeg > 0);

// --- SST heatmap -----------------------------------------------------------
let sstCalls = 0;
const sst = await readField(
  "sst",
  bbox,
  8,
  async (url) => {
    sstCalls += 1;
    return jsonResponse(
      pointsFrom(String(url)).map((point, index) => ({
        latitude: point.lat,
        longitude: point.lon,
        current: {
          time: "2026-12-10T12:00",
          sea_surface_temperature: index === 0 ? null : 18.2,
        },
      })),
    );
  },
  1280,
);
check("SST is a heatmap", sst.kind === "heatmap" && sst.unit === "°C", `${sst.kind} ${sst.unit}`);
check("SST keeps its timestamp", sst.updatedAt === "2026-12-10T12:00Z", String(sst.updatedAt));
check("SST has a fetch timestamp", /^\d{4}-\d{2}-\d{2}T/.test(sst.fetchedAt), sst.fetchedAt);
check("SST states its cell size", sst.cellDeg > 0, String(sst.cellDeg));
check("a missing SST cell is not in the answer", sst.points.length === grid.points.length - 1, `${sst.points.length}/${grid.points.length}`);
check("a missing SST cell is not painted", heatmapFeatures(sst).length === sst.points.length, `${heatmapFeatures(sst).length}/${sst.points.length}`);
const synthetic = {
  ...sst,
  points: [...sst.points, { lat: 0, lon: 0, value: Number.NaN, direction: null, time: null }],
};
check("a non-finite value is not painted", heatmapFeatures(synthetic).length === sst.points.length, `${heatmapFeatures(synthetic).length}/${sst.points.length}`);

const sstAgain = await readField("sst", bbox, 8, async () => {
  sstCalls += 1;
  return jsonResponse([]);
}, 1280);
check("SST uses one request per view", sstCalls === 1, String(sstCalls));
check("SST repeat view is cached", sstAgain.cached === sstAgain.points.length && sstAgain.points.length === sst.points.length, `${sstAgain.cached}/${sstAgain.points.length}`);

// --- chlorophyll heatmap ---------------------------------------------------
let chlCalls = 0;
const chlRows = grid.points
  .slice(0, -1)
  .map((point) => `2026-12-09T00:00:00Z,${point.lat},${point.lon},1.25`)
  .join("\n");
const chl = await readField(
  "chlorophyll",
  bbox,
  8,
  async () => {
    chlCalls += 1;
    return new Response(`time,latitude,longitude,chlor_a\n${chlRows}\n`, {
      status: 200,
      headers: { "content-type": "text/csv" },
    });
  },
  1280,
);
check("chlorophyll is a heatmap", chl.kind === "heatmap" && chl.unit === "mg/m³", `${chl.kind} ${chl.unit}`);
check("chlorophyll keeps the satellite pass time", chl.updatedAt === "2026-12-09T00:00:00Z", String(chl.updatedAt));
check("chlorophyll has a fetch timestamp", /^\d{4}-\d{2}-\d{2}T/.test(chl.fetchedAt), chl.fetchedAt);
check("chlorophyll states its cell size", chl.cellDeg > 0, String(chl.cellDeg));
check("a missing chlorophyll cell is not in the answer", chl.points.length === grid.points.length - 1, `${chl.points.length}/${grid.points.length}`);
check("a missing chlorophyll cell is not painted", heatmapFeatures(chl).length === chl.points.length, `${heatmapFeatures(chl).length}/${chl.points.length}`);
check("chlorophyll keeps its value", chl.points[0]?.value === 1.25, String(chl.points[0]?.value));
await readField("chlorophyll", bbox, 8, async () => {
  chlCalls += 1;
  return new Response("", { status: 500 });
}, 1280);
check("chlorophyll uses one request per view", chlCalls === 1, String(chlCalls));

// --- suitability heatmap ---------------------------------------------------
let suitCalls = 0;
const suit = await readField(
  "suitability",
  bbox,
  8,
  async (url) => {
    suitCalls += 1;
    const text = String(url);
    const points = pointsFrom(text);
    if (text.includes("flood-api")) {
      return jsonResponse(points.map((point) => ({ latitude: point.lat, longitude: point.lon, daily: { river_discharge: [40, 45] } })));
    }
    if (text.includes("marine-api")) {
      return jsonResponse(
        points.map((point) => ({
          latitude: point.lat,
          longitude: point.lon,
          current: { time: "2026-12-10T12:00", sea_surface_temperature: 18.5 },
        })),
      );
    }
    return jsonResponse(
      points.map((point) => ({
        latitude: point.lat,
        longitude: point.lon,
        current: { time: "2026-12-10T12:00", temperature_2m: 20, shortwave_radiation: 200, precipitation: 2 },
      })),
    );
  },
  1280,
);
check("suitability is a heatmap", suit.kind === "heatmap" && suit.unit === "0–10", `${suit.kind} ${suit.unit}`);
check("suitability keeps its timestamp", suit.updatedAt === "2026-12-10T12:00Z", String(suit.updatedAt));
check("suitability has a fetch timestamp", /^\d{4}-\d{2}-\d{2}T/.test(suit.fetchedAt), suit.fetchedAt);
check("suitability states its cell size", suit.cellDeg > 0, String(suit.cellDeg));
check("suitability returns cells", suit.points.length > 0, String(suit.points.length));
check("suitability values stay in 0–10", suit.points.every((point) => point.value >= 0 && point.value <= 10), "out of range");
check("suitability cells are painted", heatmapFeatures(suit).length === suit.points.length, `${heatmapFeatures(suit).length}/${suit.points.length}`);
check("suitability uses three batched requests", suitCalls === 3, String(suitCalls));
await readField("suitability", bbox, 8, async () => {
  suitCalls += 1;
  return jsonResponse([]);
}, 1280);
check("suitability repeat view is cached", suitCalls === 3, String(suitCalls));

// --- the score is unchanged ------------------------------------------------
check("headline weights unchanged", WEIGHTS.map((entry) => entry.weight).join(",") === "22,18,18,12,8,22", WEIGHTS.map((entry) => entry.weight).join(","));
check(
  "density weights unchanged",
  DENSITY_WEIGHTS.nutrients === 35 && DENSITY_WEIGHTS.temperature === 25 && DENSITY_WEIGHTS.light === 25 && DENSITY_WEIGHTS.water === 15,
  JSON.stringify(DENSITY_WEIGHTS),
);
check("temperature curve unchanged at 20 °C", Math.abs(temperatureSuitability(20) - 1) < 1e-9, String(temperatureSuitability(20)));
check("temperature curve unchanged at −10 °C", Math.abs(temperatureSuitability(-10) - 0.475) < 1e-9, String(temperatureSuitability(-10)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
