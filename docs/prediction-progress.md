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
- [x] `scripts/build-prediction-traits.mjs` — `prebuild` runs it, so the build
  generates `data/prediction-traits.json` from `data/species/*.json`.
- [x] `components/PredictPanel.tsx`
- [x] `components/usePredictionClick.tsx` and the `MapApp.tsx` wiring.

## Cost of one click, in subrequests

A Worker has a hard cap of about 50 subrequests per request, so each click has a
fixed plan and nothing in it hunts for a missing tile.

| Step | Fetches |
| --- | --- |
| JRC point read (occurrence tile, seasonality tile) | 2 |
| Nominatim reverse polygon | 1 |
| Open-Meteo environment (marine, then archive) | 1 to 3 |
| JRC 10 km scan | 0 to 4 on a first click, 0 after, from cache |
| Terrain | 0 on a dry click, 1 on water |

- The point read is one release (`maptiles`), one zoom (10), one tile per layer.
  A missing tile is reported as "no data at this zoom" and costs one fetch. It
  never walks up and down the zoom ladder.
- The 10 km scan uses the same release and zoom, so it asks for the same tiles
  the point read just fetched.
- Tiles are cached in the isolate and in the Workers Cache API for 7 days. One
  zoom-10 tile covers about 28 km, so a second click in the same area costs no
  tile subrequests at all: repeat clicks are effectively free.
- The water check runs before environment and terrain in `engine.ts`. The panel
  order is unchanged; only the fetch order moved.
- A dry click produces no score, so its terrain read is skipped.

## Why one Chad point fails: the tile is not in the bucket

Measured on 2026-12-09 with `curl -sI` from the build machine, for the zoom-10
tile that contains 16.3622, 16.0000 (Chad):

| URL | Status | Body |
| --- | --- | --- |
| `storage.googleapis.com/global-surface-water/maptiles/occurrence/10/557/464.png` | 404 | `NoSuchKey` |
| `global-surface-water.storage.googleapis.com/maptiles/occurrence/10/557/464.png` | 404 | `NoSuchKey` |
| `storage.googleapis.com/global-surface-water/maptiles/occurrence/10/557/463.png` | 404 | `NoSuchKey` |
| `storage.googleapis.com/global-surface-water/maptiles/seasonality/10/557/464.png` | 404 | `NoSuchKey` |

So this is not a rate limit, a network error or the subrequest cap. The bucket
has no zoom-10 tile there at all, on either hostname. A missing tile in a static
global mosaic means "no water at this zoom", which is an honest dry-land answer,
and the scan should read it as one rather than as a failed lookup. The panel
message for that case is the open item; the tile fetch itself is not at fault.

## Rules this branch keeps

- A click is always one of: on water, near water with a distance and a jump
  link, or no water within 10 km after the JRC point check, the OSM polygon
  check and the 10 km JRC scan. A failed check never becomes a finding.
- A missing input is named with its weight and lowers the score.
- A dry click gets no score and no taxa.
- `lib/sentinel2-bloom.ts` stays off this branch: it needs `geotiff` and
  `proj4`, which this branch's lockfile does not have.
