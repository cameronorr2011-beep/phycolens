#!/usr/bin/env node
/**
 * BUILD THE WORLD NICHE GRID from the NOAA World Ocean Atlas 2018.
 *
 * What this does, and nothing else:
 *   1. Downloads two published, keyless WOA18 files: the annual-mean
 *      sea-surface salinity and the annual-mean sea-surface temperature, both
 *      1° decadally averaged (decav81B0, years 1955–2017).
 *   2. Reads ONLY the surface layer (depth 0) of each file.
 *   3. Averages each block of 5 × 5 one-degree cells into one 5° cell. A cell
 *      is kept only when both fields have at least MIN_VALID_ONE_DEG valid
 *      values, so partial blocks near a coast cannot become a number invented
 *      from one pixel.
 *   4. Stores the block's 25-cell water mask (south to north, west to east) and
 *      its water fraction, so a reader can count a square for its water part
 *      only instead of treating a mostly-land block as full ocean.
 *   5. Writes data/niche-grid.json with the values, the mask, the cell count and
 *      the exact source URLs. No score is written here.
 *
 *   node scripts/build-niche-grid.mjs [--force]
 *
 * The file format is the WOA18 "ascii" product: fixed-width 8-character
 * fields, ten per line, longitude varying fastest, then latitude (south to
 * north), then depth. Land and ice are -99.9999. The unit test
 * (scripts/test-niche.mjs) re-reads the committed grid, not the downloads.
 *
 * The 5° cell is coarse on purpose: it is a world-range view, not a sample
 * site. The map and the panel both say so.
 */
import { createWriteStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const CACHE = path.join(ROOT, ".cache", "woa18");
const OUT = path.join(ROOT, "data", "niche-grid.json");

const SOURCE = {
  product: "NOAA World Ocean Atlas 2018 (WOA18), 1°, decadally averaged 1955–2017",
  statistic: "annual mean, surface layer (depth 0 m)",
  salinity: {
    field: "s_an",
    url: "https://www.ncei.noaa.gov/data/oceans/woa/WOA18/DATA/salinity/ascii/decav81B0/1.00/woa18_decav81B0_s00an01.dat.gz",
    file: "woa18_decav81B0_s00an01.dat.gz",
  },
  temperature: {
    field: "t_an",
    url: "https://www.ncei.noaa.gov/data/oceans/woa/WOA18/DATA/temperature/ascii/decav81B0/1.00/woa18_decav81B0_t00an01.dat.gz",
    file: "woa18_decav81B0_t00an01.dat.gz",
  },
  publisher: "NOAA National Centers for Environmental Information (NCEI)",
  citation: "Locarnini et al. (2019) World Ocean Atlas 2018, Volume 1: Temperature; Zweng et al. (2019) Volume 2: Salinity. NOAA Atlas NESDIS 81/82.",
};

const GRID_DEG = 1;
const CELL_DEG = 5;
const BLOCK_CELLS = CELL_DEG * CELL_DEG;
const MISSING = -99.9999;
const MIN_VALID_ONE_DEG = 3;
const NLAT = 180;
const NLON = 360;

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function ensureDownloaded(entry, force) {
  await mkdir(CACHE, { recursive: true });
  const target = path.join(CACHE, entry.file);
  if (!force && (await exists(target))) return target;
  process.stdout.write(`downloading ${entry.url}\n`);
  const response = await fetch(entry.url);
  if (!response.ok || !response.body) throw new Error(`WOA18 download failed: HTTP ${response.status} for ${entry.url}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(target));
  return target;
}

/** Decode the surface layer of a WOA18 ascii file into a lat-major Float32Array. */
function readSurface(fileText) {
  const lines = fileText.split("\n");
  const values = new Float32Array(NLAT * NLON);
  let index = 0;
  for (let line = 0; line < lines.length && index < values.length; line += 1) {
    const row = lines[line];
    if (row.length < 8) continue;
    for (let k = 0; k < 10 && index < values.length; k += 1) {
      const raw = Number(row.slice(k * 8, k * 8 + 8));
      values[index] = Number.isFinite(raw) && Math.abs(raw - MISSING) > 0.001 ? raw : Number.NaN;
      index += 1;
    }
  }
  if (index < values.length) throw new Error(`WOA18 file ended early: ${index} of ${values.length} surface values`);
  return values;
}

/** Aggregate 1° cells into 5° cells. Cell centres are -87.5 … 87.5 and -177.5 … 177.5. */
function aggregate(salinity, temperature) {
  const cells = [];
  let assessed = 0;
  for (let latCell = 0; latCell < 180 / CELL_DEG; latCell += 1) {
    for (let lonCell = 0; lonCell < 360 / CELL_DEG; lonCell += 1) {
      let salSum = 0;
      let salN = 0;
      let tempSum = 0;
      let tempN = 0;
      let waterCells = 0;
      // One character per 1° cell, south to north then west to east.
      const waterMask = [];
      for (let dy = 0; dy < CELL_DEG; dy += 1) {
        const latIndex = latCell * CELL_DEG + dy;
        for (let dx = 0; dx < CELL_DEG; dx += 1) {
          const lonIndex = lonCell * CELL_DEG + dx;
          const offset = latIndex * NLON + lonIndex;
          const sal = salinity[offset];
          const temp = temperature[offset];
          if (Number.isFinite(sal)) {
            salSum += sal;
            salN += 1;
          }
          if (Number.isFinite(temp)) {
            tempSum += temp;
            tempN += 1;
          }
          // A 1° cell is water only when both fields have a value there. Land
          // and ice are missing in both files, so one test covers both.
          const water = Number.isFinite(sal) && Number.isFinite(temp);
          waterMask.push(water ? "1" : "0");
          if (water) waterCells += 1;
        }
      }
      if (salN < MIN_VALID_ONE_DEG || tempN < MIN_VALID_ONE_DEG) continue;
      assessed += 1;
      const lat = -90 + latCell * CELL_DEG + CELL_DEG / 2;
      // The WOA18 grid runs 0.5°E to 359.5°E, so a block centre is shifted by
      // half a degree and wrapped into [-180, 180).
      const rawLon = lonCell * CELL_DEG + CELL_DEG / 2;
      const lon = rawLon >= 180 ? rawLon - 360 : rawLon;
      cells.push({
        lat,
        lon,
        sstC: Math.round((tempSum / tempN) * 100) / 100,
        salinityPsu: Math.round((salSum / salN) * 100) / 100,
        oneDegreeValues: Math.min(salN, tempN),
        waterMask: waterMask.join(""),
        waterCells,
        waterFraction: Math.round((waterCells / BLOCK_CELLS) * 1000) / 1000,
      });
    }
  }
  return { cells, assessed };
}

async function main() {
  const force = process.argv.includes("--force");
  const salFile = await ensureDownloaded(SOURCE.salinity, force);
  const tempFile = await ensureDownloaded(SOURCE.temperature, force);

  const [salGz, tempGz] = await Promise.all([readFile(salFile), readFile(tempFile)]);
  const salText = gunzipSync(salGz).toString("latin1");
  const tempText = gunzipSync(tempGz).toString("latin1");

  const salinity = readSurface(salText);
  const temperature = readSurface(tempText);
  const { cells, assessed } = aggregate(salinity, temperature);

  const payload = {
    generatedAt: new Date().toISOString(),
    source: SOURCE,
    resolutionDeg: CELL_DEG,
    oneDegreeResolutionDeg: GRID_DEG,
    aggregation: `Mean of the valid 1° surface values in each ${CELL_DEG}° × ${CELL_DEG}° block; a cell is kept only when both fields have at least ${MIN_VALID_ONE_DEG} valid 1° values. Each cell also stores its ${BLOCK_CELLS}-cell water mask and water fraction from the same files. Land, ice and missing water are not filled.`,
    cells,
    counts: { cells: cells.length, assessed, oneDegreeCellsWithBoth: assessed },
    limits: [
      "Annual mean sea-surface climatology, not today's water. It says where conditions usually fit, not what is happening now.",
      "5° cells (about 550 km at the equator): a cell can span a shelf, a front and deep ocean.",
      "Only salinity and sea-surface temperature are gridded. PAR and the nutrient proxy are not in this layer.",
      "No pH, nitrate or phosphate field exists in this build, so none is drawn.",
    ],
  };

  await writeFile(OUT, `${JSON.stringify(payload, null, 1)}\n`);
  const size = (await stat(OUT)).size;
  console.log(`wrote ${path.relative(ROOT, OUT)}: ${cells.length} cells, ${(size / 1024).toFixed(1)} KB`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
