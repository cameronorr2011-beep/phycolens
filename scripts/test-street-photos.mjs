#!/usr/bin/env node
/**
 * Tests the street-photo providers in two parts:
 *
 *  1. Offline checks with a stubbed fetch: distance limits, provider order,
 *     a wrong-kind Mapillary key, a rejected token and provider failures.
 *  2. Live probes from this machine for three points, with provider answers,
 *     photo counts within 500 m and response times. The live part reports; it
 *     does not fail the test when a public API is slow or down.
 *
 * Run: npm run test
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = mkdtempSync(path.join(tmpdir(), "phycolens-photos-"));

execFileSync(
  process.execPath,
  [
    path.join(root, "node_modules", "typescript", "bin", "tsc"),
    "lib/photos/index.ts",
    "--outDir",
    buildDir,
    "--module",
    "commonjs",
    "--moduleResolution",
    "node",
    "--target",
    "es2022",
    "--lib",
    "es2022,dom",
    "--esModuleInterop",
    "--skipLibCheck",
    "--strict",
  ],
  { cwd: root, stdio: "inherit" },
);

const require = createRequire(import.meta.url);
const { findStreetPhoto } = require(path.join(buildDir, "photos", "index.js"));

let failures = 0;
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const KV_PHOTO = "https://cdn.kartaview.org/pr:sharp/photo";
const KV_TILE = "api.kartaview.org/2.0/sequence/tiles";
const MAPILLARY = "graph.mapillary.com/images";

function stubFetch(routes) {
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const route = routes.find((candidate) => url.includes(candidate.match));
    if (!route) throw new Error(`unexpected fetch: ${url}`);
    if (route.throws) throw new Error(route.throws);
    const body = typeof route.body === "function" ? route.body(url) : route.body;
    return { ok: (route.status ?? 200) < 400, status: route.status ?? 200, json: async () => body };
  };
}

const kvRow = (id, lat, lng, extra = {}) => ({
  id,
  lat,
  lng,
  shotDate: "2018-02-25 20:24:32.000",
  dateAdded: "2018-02-27 06:56:29",
  imageProcUrl: `${KV_PHOTO}/${id}.jpg`,
  user: null,
  ...extra,
});
const kv = (rows) => ({ result: { data: rows } });
const noCoverage = { match: KV_TILE, body: { lines: [] } };
const coverage = { match: KV_TILE, body: { lines: [{ track: [] }] } };
const LA = { lat: 34.05, lon: -118.24 };
const METRES_PER_DEG_LAT = 111_320;

async function offlineTests() {
  console.log("Offline provider checks (stubbed fetch)");

  // 1. Nearest KartaView photo wins, and the provider order stops there.
  {
    const rows = [
      kvRow("far", LA.lat + 400 / METRES_PER_DEG_LAT, LA.lon),
      kvRow("near", LA.lat + 120 / METRES_PER_DEG_LAT, LA.lon),
    ];
    const result = await findStreetPhoto(LA.lat, LA.lon, {
      radiusM: 500,
      deps: { env: {}, fetchImpl: stubFetch([{ match: "api.kartaview.org/2.0/photo", body: kv(rows) }]) },
    });
    const attempt = result.attempts[0];
    check("KartaView returns the nearest photo", result.photo?.provider === "kartaview" && result.photo.distanceM === 120);
    check("KartaView counts both photos within 500 m", attempt.photos === 2, `photos=${attempt.photos}`);
    check("Lookup stops at the first hit", result.attempts.length === 1);
    check("Photo keeps its capture date", result.photo?.capturedAt === "2018-02-25T20:24:32.000Z", String(result.photo?.capturedAt));
    check("No author is invented", result.photo?.author === null);
    check("Licence is marked as the site default", result.photo?.licenceGiven === false);
  }

  // 2. A photo outside 500 m is rejected, and the coverage tile is used.
  {
    const rows = [kvRow("too-far", LA.lat + 600 / METRES_PER_DEG_LAT, LA.lon)];
    const result = await findStreetPhoto(LA.lat, LA.lon, {
      radiusM: 500,
      deps: {
        env: {},
        fetchImpl: stubFetch([
          { match: "api.kartaview.org/2.0/photo", body: kv(rows) },
          { match: KV_TILE, body: coverage.body },
        ]),
      },
    });
    check("Photo 600 m away is not returned", result.photo === null);
    check("KartaView counts zero photos", result.attempts[0].photos === 0);
    check("Distance searched is in the answer", result.attempts[0].detail.includes("500 m"));
    check("KartaView has no photo status", result.attempts[0].status === "no-photo");
    check("No keys means Mapillary and Google are skipped", result.attempts.slice(1).every((a) => a.status === "skipped"));
  }

  // 3. A client secret is not a client token.
  {
    const result = await findStreetPhoto(LA.lat, LA.lon, {
      radiusM: 500,
      deps: {
        env: { MAPILLARY_TOKEN: "9f8e7d6c5b4a39281706f5e4d3c2b1a0" },
        fetchImpl: stubFetch([
          { match: "api.kartaview.org/2.0/photo", body: kv([]) },
          noCoverage,
        ]),
      },
    });
    const mapillary = result.attempts.find((attempt) => attempt.provider === "mapillary");
    check("A client secret is skipped", mapillary.status === "skipped");
    check("Skip note says client token", /client token/.test(mapillary.detail));
    check("Nothing is invented without a photo", result.photo === null);
  }

  // 4. A working client token and a close Mapillary photo.
  {
    const result = await findStreetPhoto(LA.lat, LA.lon, {
      radiusM: 500,
      deps: {
        env: { MAPILLARY_TOKEN: "MLY|1234567890|abcdefABCDEF" },
        fetchImpl: stubFetch([
          { match: "api.kartaview.org/2.0/photo", body: kv([]) },
          noCoverage,
          {
            match: MAPILLARY,
            body: {
              data: [
                {
                  id: "1",
                  captured_at: Date.UTC(2021, 4, 6),
                  thumb_1024_url: "https://scontent.mapillary.com/photo.jpg",
                  computed_geometry: { coordinates: [LA.lon, LA.lat + 80 / METRES_PER_DEG_LAT] },
                  creator: { username: "surveyor" },
                },
              ],
            },
          },
        ]),
      },
    });
    check("Mapillary answers when KartaView is empty", result.photo?.provider === "mapillary");
    check("Mapillary distance is recomputed", result.photo?.distanceM === 80, String(result.photo?.distanceM));
    check("Mapillary author is kept", result.photo?.author === "surveyor");
    check("Mapillary date is kept", result.photo?.capturedAt === "2021-05-06T00:00:00.000Z", String(result.photo?.capturedAt));
  }

  // 5. A rejected token is a failure, not coverage and not a photo.
  {
    const result = await findStreetPhoto(LA.lat, LA.lon, {
      radiusM: 500,
      deps: {
        env: { MAPILLARY_TOKEN: "MLY|1234567890|abcdefABCDEF" },
        fetchImpl: stubFetch([
          { match: "api.kartaview.org/2.0/photo", body: kv([]) },
          noCoverage,
          { match: MAPILLARY, status: 401, body: { error: { message: "Invalid token" } } },
        ]),
      },
    });
    const mapillary = result.attempts.find((attempt) => attempt.provider === "mapillary");
    check("A rejected token is reported as failed", mapillary.status === "failed");
    check("Failure names the HTTP status", /401/.test(mapillary.detail));
    check("A failed provider gives no photo", result.photo === null);
  }

  // 6. A provider that cannot be reached is a failure, not "no coverage".
  {
    const result = await findStreetPhoto(LA.lat, LA.lon, {
      radiusM: 500,
      deps: {
        env: {},
        fetchImpl: stubFetch([{ match: "api.kartaview.org/2.0/photo", throws: "network down" }]),
      },
    });
    const kartaview = result.attempts[0];
    check("A network error is a failure", kartaview.status === "failed");
    check("Failure detail is kept", /network down/.test(kartaview.detail));
    check("No photo on failure", result.photo === null);
  }
}

const POINTS = [
  { name: "Los Angeles", lat: 34.05, lon: -118.24 },
  { name: "Gulf of Mexico coast", lat: 29.3, lon: -94.8 },
  { name: "Nevada (landlocked)", lat: 39.5, lon: -117.0 },
];

async function liveProbes() {
  console.log("\nLive probes within 500 m (real requests)");
  const env = { ...process.env };
  for (const point of POINTS) {
    const started = performance.now();
    let result;
    try {
      result = await findStreetPhoto(point.lat, point.lon, { radiusM: 500, deps: { env } });
    } catch (error) {
      console.log(`\n${point.name} (${point.lat}, ${point.lon}) — lookup failed: ${error.message}`);
      continue;
    }
    const totalMs = Math.round(performance.now() - started);
    console.log(`\n${point.name} (${point.lat}, ${point.lon}) — total ${totalMs} ms`);
    for (const attempt of result.attempts) {
      console.log(
        `  ${attempt.providerLabel}: ${attempt.status}, ${attempt.photos} photo(s) within ${attempt.radiusM} m, ` +
          `nearest ${attempt.nearestM ?? "none"} m, ${attempt.durationMs} ms`,
      );
      console.log(`    ${attempt.detail}`);
    }
    if (result.photo) {
      console.log(
        `  chosen: ${result.photo.providerLabel} at ${result.photo.distanceM} m, ` +
          `${result.photo.capturedAt ?? "date not given"}, ${result.photo.author ?? "author not given"}, ${result.photo.licence}`,
      );
      console.log(`  image: ${result.photo.imageUrl.slice(0, 100)}${result.photo.imageUrl.length > 100 ? "…" : ""}`);
      try {
        const image = await fetch(result.photo.imageUrl, { signal: AbortSignal.timeout(15_000) });
        const bytes = (await image.arrayBuffer()).byteLength;
        console.log(
          `  image check: HTTP ${image.status}, ${image.headers.get("content-type") ?? "no content-type"}, ${bytes} bytes`,
        );
      } catch (error) {
        console.log(`  image check failed: ${error.message}`);
      }
    } else {
      console.log("  chosen: none — the panel says so with the distance searched.");
    }
  }
}

try {
  await offlineTests();
  await liveProbes();
} finally {
  rmSync(buildDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} offline check(s) failed.`);
  process.exit(1);
}
console.log("\nAll offline checks passed.");
