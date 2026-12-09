#!/usr/bin/env node
/**
 * Fail the build when public/occurrence-index.json is missing or too small.
 *
 * The file is written by scripts/unpack-occurrence-index.mjs at prebuild and is
 * gitignored. A build must never ship a site with no occurrence index, and a
 * short file means the dots would be incomplete. This guard runs before next
 * build and says the reason out loud instead of letting the map fail quietly.
 *
 * scripts/verify-occurrence-index.mjs is the separate reporting tool: it prints
 * coverage boxes and country totals for a reader to repeat.
 */
import { existsSync, statSync } from "node:fs";

const OUT = "public/occurrence-index.json";
const MIN_BYTES = 100_000;

if (!existsSync(OUT)) {
  console.error(
    `check-occurrence-index: ${OUT} is missing. Refusing to build: a site with no occurrence index cannot draw the dots. Check the gzip parts and the unpack step.`,
  );
  process.exit(1);
}

const { size } = statSync(OUT);
if (size < MIN_BYTES) {
  console.error(
    `check-occurrence-index: ${OUT} is ${size.toLocaleString()} bytes, below the ${MIN_BYTES.toLocaleString()}-byte minimum. Refusing to build: the file is too small to hold the full index (the 45-taxon file is about 139,863 bytes), so dots would be missing.`,
  );
  process.exit(1);
}

console.log(`check-occurrence-index: ${OUT} is ${size.toLocaleString()} bytes.`);
