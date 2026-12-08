# The click prediction engine

Click any point on the map and the app answers one question: how likely is this
water to support dense microalgae, and which genera would do well here? The
answer is a score out of 10, the inputs behind it with their weights, the GBIF
records behind it, and the date of every reading.

## Order of checks for a click

1. **JRC Global Surface Water at the exact point.** Global and complete, so it
   answers for water that OpenStreetMap never mapped. Read from the keyless
   public tile bucket `storage.googleapis.com/global-surface-water/maptiles/`
   (occurrence and seasonality, zoom 13 down to 8), decoded in the Worker: the
   occurrence layer is an alpha ramp, the seasonality layer is the official
   12-colour palette from `seasonality.qml`. A pixel that matches neither is
   reported as unmatched, never as water.
2. **OSM reverse polygon at the point** (Nominatim, `layer=natural`). Gives the
   mapped water body, its name and its tags.
3. **Overpass within 10 km**, only when steps 1 and 2 found no water at the
   point. One query covers both the 5 km and 10 km bands. Mirrors are tried in
   order, and a ban, an HTML error page or an empty answer is a failed check,
   never "no water found".
4. **"No water found"** is only printed when JRC returned a dry pixel and the
   Overpass 10 km check ran and found nothing. If JRC is dry but Overpass failed,
   the label is *dry here - nearby water unchecked* and no score is made.

## The six inputs and their published weights

| Input | Weight | Source |
| --- | --- | --- |
| Water presence and permanence | 22 | JRC Global Surface Water (Pekel et al. 2016) |
| Salinity regime | 18 | OSM tags (`salt`, `brackish`, `tidal`), the Open-Meteo Marine grid, inland-water inference |
| Water temperature | 18 | Open-Meteo Marine sea-surface temperature, else air temperature as a stated proxy |
| Water clarity (turbidity/chlorophyll) | 12 | Sentinel-2 L2A via Element84 Earth Search - **missing** in this build |
| Terrain and elevation | 8 | AWS Terrarium DEM tile under the point |
| GBIF occurrence prior | 22 | `data/occurrence-clusters.json`, built at build time |

The score is `sum(weight x sub-score) / 100`. A missing input contributes zero
weight, so it lowers the score, and the panel names it with its weight and the
reason it is missing. There is no renormalisation that hides a gap, and no
default value is substituted.

## Taxon ranking

Each profiled genus scores on three axes that sum to 1: prior 0.50, temperature
0.30, water class 0.20. A missing axis contributes zero, so a genus with only an
inferred water class tops out near 2/10. The earlier behaviour let a genus reach
10/10 on one inferred keyword; that was a filler score and is gone.

Traits are derived, not typed in. `scripts/build-prediction-traits.mjs` reads the
45 profiles in `data/species/*.json`, takes the cited statements, and records the
water classes and numeric ranges those sentences actually state, with the
sentence and citation URL. Most profiles are prose, so most temperature ranges
come out null and the engine says "its profile states no temperature range".

## Coverage, stated honestly

There is no list of "every microalgae strain ever": estimates run into the
hundreds of thousands of species and strains, most in no database at all. The app
uses three labels: **profiled** (45 genera with a written, cited profile),
**catalogue-only** (resolves in the GBIF backbone, no profile), and
**unresolvable** (GBIF `species/match` returns no single accepted taxon at 80%
confidence or better). `GET /api/taxon?name=` resolves a typed name;
`GET /api/taxon?q=` lists genus-rank backbone matches. The catalogue is the GBIF
backbone itself, asked on demand.

## What a click costs

A click makes no GBIF call. The prior reads the 476 cached clusters, so ranking
is deterministic. Live calls are JRC (2 tiles), Nominatim (1, rate-limited) and
Open-Meteo (3). On a production build: 0.7-1.2 s for a water point, 0.5 s for a
cached pond, and up to 6.5 s where the Overpass step runs and every mirror fails.

## Known gaps

- Clarity is not sampled: the Sentinel-2 loader runs in the browser, so its 12
  weight is missing on every prediction and the panel says "not sampled".
- Salinity is inferred: no measured salinity is available keylessly at a point.
  Distance-to-coast and bathymetry are not used, and the basis is printed.
- Catchment shape is not scored: HydroSHEDS needs a key.
- The prior is sparse. Around Lake Michigan the index has no record within
  250 km, so genera score from traits alone and top out near 2/10. The panel says
  this is a gap in the index, not an empty lake.
- Overpass refuses this build sandbox's egress IP, so the dry-land path could not
  be exercised end to end here. Production egress is the expected mirror.
- The JRC record ends in 2021: permanence is a climatology, not this week.
