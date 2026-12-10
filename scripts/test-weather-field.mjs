import { existsSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

function pointsFrom(url) {
  const q = new URL(url).searchParams;
  return q.get("latitude").split(",").map((lat, index) => ({
    lat: Number(lat),
    lon: Number(q.get("longitude").split(",")[index]),
  }));
}

function forecastAnswer(url) {
  return new Response(
    JSON.stringify(
      pointsFrom(url).map((point, index) => ({
        latitude: point.lat,
        longitude: point.lon,
        current: {
          time: "2026-12-10T05:15",
          temperature_2m: 4.3 + index * 0.1,
          wind_speed_10m: 12 + index,
          wind_direction_10m: 220,
        },
      })),
    ),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function marineAnswer(url) {
  return new Response(
    JSON.stringify(
      pointsFrom(url).map((point) => ({
        latitude: point.lat,
        longitude: point.lon,
        current: {
          time: "2026-12-10T05:15",
          ocean_current_velocity: null,
          ocean_current_direction: null,
        },
      })),
    ),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

console.log("PhycoLens weather field test\n");
clearFieldCache();

const world = fieldGrid([-180, -85, 180, 85], 1);
check("world view is a sparse 8 by 6 grid", world.cols === 8 && world.rows === 6 && world.points.length === 48, `${world.cols}x${world.rows} ${world.points.length}`);
const close = fieldGrid([-83.6, 41.3, -82.4, 42.1], 8);
check("a closer view uses more points", close.cols === 10 && close.rows === 8 && close.points.length === 80, `${close.cols}x${close.rows} ${close.points.length}`);

let calls = 0;
const wind = await readField("wind", [-83.6, 41.3, -82.4, 42.1], 6, async (url) => {
  calls += 1;
  return forecastAnswer(String(url));
});
check("wind uses one batched request", calls === 1, String(calls));
check("wind fills the 9 by 7 grid", wind.points.length === 63, String(wind.points.length));
check("wind keeps its forecast hour", wind.updatedAt === "2026-12-10T05:15Z", String(wind.updatedAt));
check("wind points to where the wind goes", wind.points[0]?.direction === 40, String(wind.points[0]?.direction));

const windAgain = await readField("wind", [-83.6, 41.3, -82.4, 42.1], 6, async (url) => {
  calls += 1;
  return forecastAnswer(String(url));
});
check("a repeat view makes no second request", calls === 1, String(calls));
check("a repeat view is served from cache", windAgain.cached === 63 && windAgain.points.length === 63, `${windAgain.cached}/${windAgain.points.length}`);

let marineCalls = 0;
const empty = await readField("currents", [-83.6, 41.3, -82.4, 42.1], 6, async (url) => {
  marineCalls += 1;
  return marineAnswer(String(url));
});
check("land currents make one request", marineCalls === 1, String(marineCalls));
check("land currents draw nothing", empty.points.length === 0, String(empty.points.length));
check("land currents say why", /No ocean current data/.test(empty.note), empty.note);
await readField("currents", [-83.6, 41.3, -82.4, 42.1], 6, async (url) => {
  marineCalls += 1;
  return marineAnswer(String(url));
});
check("a null point is cached too", marineCalls === 1, String(marineCalls));

let failedCalls = 0;
const failed = await readField("temperature", [-70, 40, -69, 41], 6, async () => {
  failedCalls += 1;
  throw new Error("no answer");
});
check("a failed field is not drawn", failed.points.length === 0, String(failed.points.length));
check("a failed field says so", /did not answer/.test(failed.note), failed.note);
check("a failure is not cached", failedCalls === 1, String(failedCalls));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
