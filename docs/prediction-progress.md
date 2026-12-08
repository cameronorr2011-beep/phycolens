# Prediction work: what is committed, and what is left

Branch: `buffy/click-panel`, based on `buffy/map-live-cameras` at `fe2b86d`.

This file is the checklist for moving the click prediction work onto the branch.
The commit API here needs every file's full text in the request, so the files go
up in small batches, smallest first, one commit per batch. Update this file in
every batch.

## Committed

- [x] `docs/prediction.md` — the model, the weights, the checks, the gaps
- [x] `app/api/predict/route.ts` — the endpoint
- [x] `app/api/taxon/route.ts` — name resolution and genus listing
- [x] `lib/predict/prior.ts` — cached occurrence prior
- [x] `lib/predict/resolve.ts` — GBIF name resolution and labels
- [x] `lib/predict/terrain.ts` — elevation and slope from the DEM tile

## Left

- [ ] `lib/predict/types.ts`
- [ ] `lib/predict/traits.ts`
- [ ] `scripts/build-prediction-traits.mjs`
- [ ] `lib/predict/jrc.ts`
- [ ] `lib/predict/waternear.ts` (static water search that replaces Overpass)
- [ ] `lib/predict/water.ts`
- [ ] `lib/predict/sentinel2.ts` (server-side NDCI)
- [ ] `lib/predict/engine.ts`
- [ ] `components/PredictPanel.tsx`
- [ ] `data/prediction-traits.json`
- [ ] `components/MapApp.tsx`

## Notes

- `lib/predict/types.ts` must go up before `engine.ts` and `PredictPanel.tsx`, and
  `jrc.ts` must go up before `terrain.ts` compiles (it imports `decodePng`). The
  branch builds again once the batch that contains `jrc.ts` lands.
- Overpass is being removed: it is blocked from the build machine, so it cannot
  answer "is there water nearby". `lib/predict/waternear.ts` replaces it with a
  static search over the JRC raster plus keyless OSM water data.
- The 45 species profiles live on `buffy/integration`. Traits are generated from
  them by `scripts/build-prediction-traits.mjs` and shipped as
  `data/prediction-traits.json`.
- The sparse occurrence prior is known and is a separate piece; the panel keeps
  saying that it is a gap.
