#!/usr/bin/env node
/**
 * Read public/occurrence-index.json and print the checks a reader can repeat:
 * file size, coverage boxes, country totals (all records vs records with
 * coordinates) and how many taxa returned at least one record.
 *
 *   node scripts/verify-occurrence-index.mjs
 */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const index = JSON.parse(readFileSync("public/occurrence-index.json", "utf8"));
const meta = JSON.parse(readFileSync("data/occurrence-index.meta.json", "utf8"));

const boxes = {
  iceland: { south: 63, west: -25, north: 67, east: -13 },
  greenland: { south: 59, west: -73, north: 84, east: -11 },
  "russia-west": { south: 55, west: 19, north: 82, east: 60 },
  "russia-far-east": { south: 45, west: 100, north: 72, east: 180 },
  chad: { south: 7, west: 13, north: 24, east: 24 },
  namibia: { south: -29, west: 11, north: -16, east: 26 },
  "new-zealand": { south: -48, west: 166, north: -34, east: 179 },
  patagonia: { south: -55, west: -76, north: -38, east: -62 },
  "southern-ocean": { south: -90, west: -180, north: -45, east: 180 },
};

const stats = Object.fromEntries(
  Object.entries(boxes).map(([key, b]) => {
    let cells = 0, records = 0;
    const taxa = new Set();
    for (const [la, lo, n, ti] of index.cells) {
      const lat = (la + 0.5) * index.cellDeg - 90;
      const lon = (lo + 0.5) * index.cellDeg - 180;
      if (lat < b.south || lat > b.north || lon < b.west || lon > b.east) continue;
      cells += 1;
      records += n;
      taxa.add(ti);
    }
    return [key, { cells, records, taxa: taxa.size }];
  }),
);

const json = JSON.stringify(index);
const gz = gzipSync(Buffer.from(json), { level: 9 });

console.log(`Index ${index.generatedAt} · ${index.cells.length} cells · ${index.countries.length} countries · ${index.taxa.length} GBIF name keys`);
console.log(`File: ${(Buffer.byteLength(json) / 1e6).toFixed(2)} MB JSON · ${(gz.length / 1e6).toFixed(2)} MB gzip`);
console.log(`Taxa with at least one record: ${meta.totals.taxaWithAtLeastOneRecord}/${meta.totals.taxaQueried} · records in index ${meta.totals.recordsKept}`);
console.log("\nCoverage boxes (cells / sample records / taxa):");
for (const [k, v] of Object.entries(stats)) console.log(`  ${k.padEnd(16)} ${String(v.cells).padStart(5)} / ${String(v.records).padStart(6)} / ${v.taxa}`);
console.log("\nCountry totals (all GBIF records vs records with coordinates):");
for (const code of ["IS", "GL", "RU", "TD", "NA", "NZ", "AR", "CL", "AQ"]) {
  const c = index.countries.find((x) => x.code === code);
  console.log(`  ${code} ${(c?.name ?? "-").padEnd(18)} ${String(c?.records ?? 0).padStart(8)} / ${String(c?.withCoordinates ?? 0).padStart(8)}`);
}
const without = index.countries.reduce((sum, c) => sum + (c.records - c.withCoordinates), 0);
console.log(`\nRecords counted in country totals but not on the map (no coordinates): ${without}`);
console.log("Per-taxon fetch time (ms):");
for (const t of meta.taxa.slice().sort((a, b) => b.fetchMs - a.fetchMs).slice(0, 8)) console.log(`  ${t.name.padEnd(18)} ${String(t.fetchMs).padStart(7)} ms · ${t.pages} pages · ${t.recordsKept} kept`);
