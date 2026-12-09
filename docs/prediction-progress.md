# Prediction work on `buffy/click-panel-v2`

Branch based on `buffy/integration` (`ef8956d`). It needs no merge: the species
profiles, the water layer, street view and submissions are already there, and
this branch only adds the click panel.

## On the branch

- [x] `lib/predict/types.ts`
- [x] `lib/predict/prior.ts`
- [x] `lib/predict/resolve.ts`
- [x] `lib/predict/jrc.ts`
- [x] `lib/predict/terrain.ts`
- [x] `lib/predict/traits.ts`
- [x] `lib/predict/waternear.ts`
- [x] `lib/predict/water.ts`
- [x] `lib/predict/engine.ts`
- [x] `app/api/predict/route.ts`
- [x] `app/api/taxon/route.ts`

## Left

- [ ] `scripts/build-prediction-traits.mjs` — `prebuild` runs it, so the build
  generates `data/prediction-traits.json` from `data/species/*.json`. It must
  land in the same commit as the `prebuild` script line in `package.json`.
- [ ] `components/PredictPanel.tsx`
- [ ] `components/MapApp.tsx` — the click wiring. This is the only file large
  enough to be refused by the commit call; a `usePredictionClick` hook is the
  fallback so the map change stays small.

## Rules this branch keeps

- A click is always one of: on water, near water with a distance and a jump
  link, or no water within 10 km after the JRC point check, the OSM polygon
  check and the 10 km JRC scan. A failed check never becomes a finding.
- A missing input is named with its weight and lowers the score.
- A dry click gets no score and no taxa.
- `lib/sentinel2-bloom.ts` stays off this branch: it needs `geotiff` and
  `proj4`, which this branch's lockfile does not have.
