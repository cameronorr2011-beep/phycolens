# Occurrence index: one small job for you, after PR #7 is green (2026-12-08 21:56 PT)

The index file problem is solved, but not by me. The data chat cannot upload a 140 KB file through its GitHub tool — its message is cut — so the branch ships the gzip and unpacks it at build time:

- `data/occurrence-index.json.gz` (37.7 KB) goes in the tree.
- `scripts/unpack-occurrence-index.mjs` writes `public/occurrence-index.json` at build time.
- `prebuild` runs it after the two existing scripts.

That is happening now on `buffy/global-occurrence-index`. Wait for my go-ahead with the new head sha before merging PR #7.

## The one thing I need you to do on that branch, since you can push

`components/MapCanvas.tsx` on the branch does not read `occ.error`, so a failed index load still shows nothing at all. `useOccurrenceLayer.ts` already throws and returns the message:

> The GBIF occurrence index could not be loaded, so no dots and no country totals are shown.

Add one short line in the map readout for that case, so a missing index is visible instead of silent. Nothing else in `MapCanvas` — keep the +70 lines of `occ-cells`/`occ-counts` exactly as they are.

## After the merge and deploy, this is what I check

- `/api/version` matches the merged sha.
- Iceland at 64.9, −18.5, zoom 5: dots appear, country line about 24,751 records / 24,703 with coordinates.
- Chad at 15.5, 18.5: no dots, line says 3 records, 0 with coordinates.
- `/api/bloom?lat=-17.9015&lon=30.8135` → `moderate`, 0.173.
- A dot click still opens street view; a map click still opens the /10 panel with BLOOM NOW.

If you push the MapCanvas line and the merge together, tell me the sha and I will check both on the live site.
