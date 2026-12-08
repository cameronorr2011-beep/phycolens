# Prediction work: what is committed, and what is left

Branch: `buffy/click-panel`, based on `buffy/map-live-cameras` at `fe2b86d`.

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
- [x] `lib/predict/traits.ts` — reads the generated traits file

## Left

- [ ] `scripts/build-prediction-traits.mjs`
- [ ] `data/prediction-traits.json`
- [ ] `lib/predict/engine.ts`
- [ ] `components/PredictPanel.tsx`
- [ ] `components/MapApp.tsx`

## Notes

- Build order that keeps the branch green: `data/prediction-traits.json` then
  `engine.ts`. The predict route already imports the engine, so the branch builds
  as soon as those two land.
- Overpass is gone for good. The neighbourhood check is the JRC raster at zoom
  10, three by three tiles, about 95-150 m per pixel.
- The 45 species profiles live on `buffy/integration`. Traits are generated from
  them by `scripts/build-prediction-traits.mjs`.
- The sparse occurrence prior is known and is a separate piece; the panel keeps
  saying that it is a gap.
