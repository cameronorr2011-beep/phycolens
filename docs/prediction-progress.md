# Prediction work

## `buffy/click-panel-v2` — the click panel

Branch based on `buffy/integration` (`ef8956d`). It needs no merge: the species
profiles, the water layer, street view and submissions are already there, and
this branch only adds the click panel.

### On the branch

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

### Cost of one click, in subrequests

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

### Why one Chad point fails: the tile is not in the bucket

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

### Rules this branch keeps

- A click is always one of: on water, near water with a distance and a jump
  link, or no water within 10 km after the JRC point check, the OSM polygon
  check and the 10 km JRC scan. A failed check never becomes a finding.
- A missing input is named with its weight and lowers the score.
- A dry click gets no score and no taxa.
- `lib/sentinel2-bloom.ts` stays off this branch: it needs `geotiff` and
  `proj4`, which this branch's lockfile does not have.

## `buffy/bloom-now` — BLOOM NOW source and docs

Branch cut from `main` at `d473386` on 2026-12-09. It publishes the BLOOM NOW
code and docs that run on the live tree but were not in the repository.

### Files on this branch

| Path | What it does |
| --- | --- |
| `lib/predict/bloomnow.ts` | Picks the newest clear Sentinel-2 L2A scene, reads B04/B05/B08 over a window fitted to one COG tile, counts JRC water pixels, returns the median NDCI, and reads the four-week trend in its own call. |
| `app/api/bloom/route.ts` | `GET /api/bloom?lat=&lon=` for the current band; `GET /api/bloom?lat=&lon=&trend=<date>&ndci=<value>` for the trend. An incomplete read is `no-store`. |
| `docs/prediction.md` | Band maths with cited sources, the draft thresholds, the safety line and the subrequest cost of one click. |
| `docs/prediction-progress.md` | This note. |

### Measured on the live tree, 2026-12-09

Five clicks at 390 px, plus one API check on a 3 km patch:

| Point | Band | NDCI | Scene | Water pixels | Trend |
| --- | --- | --- | --- | --- | --- |
| Lake Chivero, −17.9015, 30.8135 | moderate | 0.172 | 2026-12-03 | 10,641 | not shown |
| Lake Erie at Maumee, 41.7214, −83.4047 | none | −0.240 | 2026-11-24 | 22,499 | not shown |
| Lake Mendota, 43.1145, −89.4255 | none | −0.018 | 2026-12-08 | 10,579 | falling −0.054 vs 2026-11-15 |
| Walled Lake, Michigan, 42.5422, −83.4812 | none | −0.070 | 2026-11-24 | 892 | falling −0.053 vs 2026-10-28 |
| Open Atlantic, 32.3194, −65.0000 | none | 0.028 | 2026-12-05 | 22,500 | not shown |
| Lake Chivero patch, −17.90, 30.80 | high | 0.430 | 2026-12-03 | 16,227 | rising +0.188 vs 2026-11-13 |

The click at −17.9015, 30.8135 and the API check at −17.90, 30.80 read windows
about 1.4 km apart, so they can land in different bands. Both are correct for
their own window.

Every threshold in `docs/prediction.md` is a draft for human review. A "none"
band is not a safe-water result.

### What this branch cannot do yet

The four files do not build on `main`. `npm run typecheck` stops with four
errors, and `npm run build` stops with the first of them:

```
lib/predict/bloomnow.ts(37,10): error TS2305: Module '"./jrc"' has no exported member 'readJrcOccurrenceMask'.
lib/predict/bloomnow.ts(47,8): error TS2307: Cannot find module './bloom-view' or its corresponding type declarations.
lib/predict/bloomnow.ts(48,15): error TS2305: Module '"./types"' has no exported member 'BloomBand'.
lib/predict/bloomnow.ts(48,26): error TS2305: Module '"./types"' has no exported member 'BloomNowSection'.
```

`readJrcWater` exists on `main`; the mask reader that BLOOM NOW shares with the
click water check does not. Three supporting pieces are still only on the live
tree:

- `lib/predict/bloom-view.ts` — thresholds, safety line, draft note, and the
  empty and incomplete builders.
- the `BloomBand` and `BloomNowSection` types in `lib/predict/types.ts`.
- `readJrcOccurrenceMask` in `lib/predict/jrc.ts`.

The panel block in `components/PredictPanel.tsx` and the three-call fetch in
`components/usePredictionClick.tsx` are also not on `main`. `AGENT-CONSENSUS.md`
says that `bloomnow.ts` and the route are the only gap; that is not correct.

This branch is source and docs only. It is not deployed, and it does not replace
the live tree until the supporting pieces land with it.
