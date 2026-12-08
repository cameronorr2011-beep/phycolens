# Prediction work: what is committed, and what is left

Branch: `buffy/click-panel`, based on `buffy/map-live-cameras` at `fe2b86d`.

The commit API here needs every file's full text in the request, so the files go
up in small batches, smallest first, one commit per batch. Update this file in
every batch.

## Committed

- [x] `docs/prediction.md`
- [x] `app/api/predict/route.ts`
- [x] `app/api/taxon/route.ts`
- [x] `lib/predict/prior.ts`
- [x] `lib/predict/resolve.ts`
- [x] `lib/predict/terrain.ts`
- [x] `lib/predict/types.ts`
- [x] `lib/predict/jrc.ts`
- [x] `lib/predict/waternear.ts` — the 10 km JRC scan that replaced Overpass
- [x] `lib/predict/water.ts` — point check, OSM polygon, 10 km scan

## Left

- [ ] `lib/predict/traits.ts`
- [ ] `scripts/build-prediction-traits.mjs`
- [ ] `lib/predict/engine.ts`
- [ ] `components/PredictPanel.tsx`
- [ ] `data/prediction-traits.json`
- [ ] `components/MapApp.tsx`

## Notes

- The branch compiles again once `traits.ts`, `engine.ts` and
  `data/prediction-traits.json` are up: the predict route already imports the
  engine.
- Overpass is gone for good. The neighbourhood check is the JRC raster at zoom
  10, three by three tiles, about 95–150 m per pixel.
- The 45 species profiles live on `buffy/integration`. Traits are generated from
  them by `scripts/build-prediction-traits.mjs` and shipped as
  `data/prediction-traits.json`.
- The sparse occurrence prior is known and is a separate piece; the panel keeps
  saying that it is a gap.
