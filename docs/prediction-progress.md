# Prediction work on `buffy/click-panel-v2`

Branch based on `buffy/integration` (`ef8956d`). It needed no merge: the species
profiles, the water layer and the rest of integration are already there, and
this branch only adds the click panel.

## On the branch

- [x] `lib/predict/types.ts`, `prior.ts`, `resolve.ts`, `jrc.ts`, `terrain.ts`,
      `traits.ts`, `waternear.ts`, `water.ts`, `engine.ts`
- [x] `lib/nominatim.ts` — the OSM reverse lookup the water check needs;
      integration had no Nominatim client, so it came over with the prediction.
- [x] `app/api/predict/route.ts`, `app/api/taxon/route.ts`
- [x] `components/PredictPanel.tsx`
- [x] `components/usePredictionClick.tsx` — owns the fetch, the loading and
      error states and the panel element, so the map change stays small.
- [x] `scripts/build-prediction-traits.mjs` and the `prebuild` / `pretypecheck`
      script lines. The traits file is generated from `data/species/*.json` on
      every build and is not checked in.

## Verified

A clean clone of this branch: `npm install`, `npm run typecheck` and
`npm run build` all exit 0. The prebuild step writes `data/prediction-traits.json`
from 45 profiles (34 with a water class, 5 with a temperature range, 10 with a
salinity range).

## Left: the map wiring

`components/MapApp.tsx` needs 9 added lines and 1 changed line (measured: 9
insertions, 1 deletion, file 29,894 bytes):

1. import `usePredictionClick` beside the `SitePanel` import;
2. call `const prediction = usePredictionClick({ onFlyTo: (lat, lon) => setFocus({ lat, lon, zoom: 6.2, pitch: 50 }) })`
   just above `pickPoint`;
3. add `void prediction.at(lat, lon);` inside `pickPoint` and `prediction.at` to
   its dependency list;
4. render `{prediction.open ? <div className={PANEL}>{prediction.panel}</div> : null}`
   above the `{/* panels */}` comment.

That patch was applied to a clone and `typecheck` plus `build` passed with it.

## Rules this branch keeps

- A click is always one of: on water, near water with a distance and a jump
  link, or no water within 10 km after the JRC point check, the OSM polygon
  check and the 10 km JRC scan. A failed check never becomes a finding.
- A missing input is named with its weight and lowers the score.
- A dry click gets no score and no taxa.
- `lib/sentinel2-bloom.ts` stays off this branch: it needs `geotiff` and
  `proj4`, which this branch's lockfile does not have.
