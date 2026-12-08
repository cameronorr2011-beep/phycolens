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
- [x] `lib/predict/waternear.ts`
- [x] `lib/predict/water.ts`
- [x] `lib/predict/traits.ts`
- [x] `lib/predict/engine.ts`
- [x] `scripts/build-prediction-traits.mjs`

## Left

- [ ] `data/prediction-traits.json` — 30 KB of generated traits. Must land before
  the branch builds, because `traits.ts` imports it.
- [ ] `components/PredictPanel.tsx`
- [ ] `components/MapApp.tsx` (the click wiring)

## Verified

- `npx tsc --noEmit` and `npm run build` pass on the local tree that matches the
  committed files plus the three left above.
- Endpoint responses, production build, real points: Great Lakes on water
  5.4/10; London land 200 m from the Thames near water 200 m, score 4.1/10;
  Sahara no water within 10 km, no score.
