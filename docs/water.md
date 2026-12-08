# The water layer

What the map can say about water, where each number comes from, and what it still
cannot say. Companion to `scripts/verify-water.mjs`, which makes the same
requests live and prints the responses.

The whole layer is **keyless**: no API keys, no accounts, no Google Earth Engine.
Every endpoint below was called from this machine and the status is recorded
next to it.

## What is in here

| File | What it does |
| --- | --- |
| `lib/water/osm-tiles.ts` | Enumerates water polygons/lines in a bbox from global OSM vector tiles. Returns class, OSM `intermittent` flag, area, name, bbox, centroid. |
| `lib/water/jrc.ts` | Reads JRC Global Surface Water seasonality + occurrence COGs: months of water and permanent/seasonal/ephemeral class. |
| `lib/water/sentinel.ts` | Finds the clearest recent Sentinel-2 L2A scene over a bbox and computes an NDWI water mask, masked by the scene's own SCL band. |
| `lib/water/cog.ts` | A dependency-free Cloud-Optimised GeoTIFF window reader (HTTP range requests, DEFLATE, predictor 2, geographic + UTM). |
| `lib/water/bbox.ts` | bbox/tile maths, geodesic area, point-in-ring. |
| `lib/water/index.ts` | `waterAt(bbox)` — the one function the UI calls. |
| `app/api/water/route.ts` | `GET /api/water?bbox=west,south,east,north`. |
| `scripts/verify-water.mjs` | Runs the modules against a real lake region and a real desert playa. |

## 1. Water inventory — OSM vector tiles

**Source:** OpenFreeMap planet build, OpenMapTiles schema.
`https://tiles.openfreemap.org/planet` → TileJSON (verified `HTTP 200`).

Observed TileJSON:

```
tiles:    https://tiles.openfreemap.org/planet/20261122_124456_pt/{z}/{x}/{y}.pbf
minzoom:  0            maxzoom: 14
attribution: OpenFreeMap, © OpenMapTiles, data © OpenStreetMap contributors
water layer fields: brunnel, class, id, intermittent
```

- **Layers used:** `water` (polygons), `waterway` (lines), `water_name` (names).
- **Classes actually observed** in decoded tiles: `lake`, `river`, `pond`,
  plus `ocean` in the schema. A reservoir such as Lake Mead comes back as
  `class=lake` — OpenMapTiles does **not** publish a separate `reservoir` class,
  so we do not invent one. `intermittent` is `0`/`1`.
- **Resolution:** vector, generalised per zoom; z9–z11 is the useful range for
  naming and area, z14 is the deepest available.
- **Date range:** whatever the current planet build is (the TileJSON names the
  build; the verified one is `20261122_124456_pt`). Continuously updated, not a
  snapshot with a release date.
- **Licence:** ODbL 1.0, © OpenStreetMap contributors.
- **Cap:** tile budget (default 16 GETs) and body cap (default 60, max 200).
  When either is hit, `cap.hit` is true and `cap.detail` says what was dropped.
- **Why not Overpass:** the old per-viewport Overpass query is what kept failing
  (timeouts, 429s). Tiles are pre-rendered and cacheable, so enumeration is N
  tile GETs with no query server involved.

**Alternative verified:** VersaTiles (`https://tiles.versatiles.org/tiles/osm-vector/{z}/{x}/{y}`,
Shortbread schema, ODbL). It carries water too, but every polygon is
`kind=water` — no lake/river/pond distinction — so it is a documented fallback,
not the default. Decoded tiles are in `scripts/verify-water.mjs` history and in
the commit message.

## 2. Seasonal and ephemeral water — JRC Global Surface Water

**Source:** Planetary Computer `jrc-gsw` collection, 10°×10° COG tiles,
40000×40000 px, 30 m, EPSG:4326, DEFLATE.

The Azure container is not public on its own (`HTTP 409` without a signature),
but Planetary Computer hands out an **anonymous** SAS token — no login, no key:

```
GET https://planetarycomputer.microsoft.com/api/sas/v1/token/jrc-gsw
→ 200 {"token":"st=...&se=...&sp=rl&..."}          (verified)

GET https://ai4edataeuwest.blob.core.windows.net/jrcglobalwater/seasonality/seasonality_30E_0Nv1_3_2020cog.tif?<token>
   Range: bytes=0-1023
→ 206, content-range bytes 0-1023/11061583         (verified)
```

**Bands:**
- `seasonality` — months of water in the seasonality year, `0` = not water,
  `1–12` = months, `255` = no data.
- `occurrence` — percentage of the 1984–2020 record the pixel was water.

**Class rule** (ours, derived from the bands — it is not a JRC layer):

| Condition | `seasonClass` |
| --- | --- |
| 12 months | `permanent` |
| 1–11 months | `seasonal` |
| 0 months, occurrence > 0 | `ephemeral` |
| 0 months, occurrence = 0 | `none` |

`ephemeral` therefore means "in the 37-year archive but not in the seasonality
year" — that is the honest reading of these two bands, and the docs say so.

- **Resolution:** 30 m. We sample a 300 m box (≈10×10 px) at the body centroid
  and take the **maximum** month count in it.
- **Date range:** 1984-03-01 → 2020-12-31 (from the STAC item's
  `start_datetime`/`end_datetime`; every returned value carries this range).
- **Licence:** produced under the Copernicus Programme, free of charge without
  restriction, attribution `Source: EC JRC/Google` (Pekel et al. 2016).
- **Cap:** one 10° item lookup + two COG windows per body, and only for the
  first `enrich` bodies (default 8).

**Also verified, not used:** the Global Surface Water Explorer PNG pyramid
(`https://storage.googleapis.com/global-surface-water/tiles2021/seasonality/{z}/{x}/{y}.png`,
`HTTP 200` at z1) is public and keyless, but PNG tiles are a colour ramp, not
month values. Reading a number out of a ramp would be a guess, so we read the
COG instead.

**What this does not cover:** the JRC data stops in 2020 (a 2022–2024 v5
product exists on a non-listable bucket; it is not wired up here). Anything
after 2020 comes from source 3, not from JRC.

## 3. Water today — Sentinel-2 L2A via Earth Search

**Source:** Element84 Earth Search STAC, keyless.

```
POST https://earth-search.aws.element84.com/v1/search
{"collections":["sentinel-2-c1-l2a","sentinel-2-l2a"],"bbox":[...],
 "datetime":"<120 days ago>/..","limit":12,
 "sortby":[{"field":"properties.datetime","direction":"desc"}],
 "query":{"eo:cloud_cover":{"lt":40}}}
→ 200 GeoJSON                                                 (verified)
```

Assets are COGs on public S3 (`sentinel-cogs…` / `e84-earth-search-sentinel-data…`),
read with `Range:` requests (`206` verified).

**Method:** for the bbox we collect up to 12 candidate scenes, sample the
**three newest** at the bbox centre, and keep the one whose 800 m window has the
most cloud-free pixels (preferring the newest among equals). Then, per body:

```
NDWI = (B03 − B08) / (B03 + B08)      McFeeters 1996
water  ⇔ NDWI > 0.1  AND  NIR < 0.15
```

Reflectance uses the scene's own BOA offset: Earth Search's legacy collection is
harmonised (`earthsearch:boa_offset_applied: true`, offset already removed) while
Collection-1 assets carry the raw +1000 offset. Subtracting 1000 unconditionally
drives harmonised water negative and flips the NDWI sign, so the flag decides.

**Why two tests, measured live:**

| Place | Date | NDWI | NIR | Truth |
| --- | --- | --- | --- | --- |
| Kati Thanda–Lake Eyre salt pan | 2026-12-07 | 0.05 | 0.39 | dry playa |
| Lake Victoria (turbid) | 2026-11-29 | 0.23 | 0.025 | open water |
| Lake Baikal (clear) | 2026-12-05 | 0.48 | 0.011 | open water |

A threshold of 0 calls the dry pan "100% water"; 0.3 calls the turbid lake dry.
Water absorbs NIR and salt/soil reflect it, so NDWI > 0.1 **and** NIR < 0.15
separates all three, and agrees with the scene's own SCL band.

Pixels whose SCL class is nodata/saturated/shadow/cloud/cirrus/snow
(`0,1,2,3,8,9,10,11`) are excluded from both NDWI and the SCL cross-check.

| Condition | `status` |
| --- | --- |
| usable pixels < 50 or < 20% of window | `unknown` (cloud-dominated) |
| water share ≥ 10% | `holding-water` |
| water share ≤ 2% | `dry` |
| in between | `unknown` (ambiguous, and the reason says so) |

- **Resolution:** 10 m (B03/B08), 20 m (SCL).
- **Date range:** the scene acquisition datetime, echoed in every `current`
  value. It is a scene, not a daily composite — a 5-day revisit per satellite,
  and clouds can mean there is no usable scene for weeks.
- **Licence:** Copernicus Sentinel data, free and open, attribution required.
- **Cap:** 3 scenes sampled for selection, then 3 COG windows per body per
  scene, only for the enriched bodies.

## 4. Provenance and honesty rules

- Every value carries `{source, sourceUrl, licence, dateRange, datasetDate, retrievedAt}`.
  `datasetDate` is what the number describes (scene date, JRC epoch end);
  `retrievedAt` is when we fetched it.
- A missing observation is `null` plus a `note` — never a filled-in guess.
- `intermittent` is OSM's own flag, passed through, not inferred.
- A body with no OSM polygon is never synthesised. If a bbox has no mapped
  water, the API returns an empty `bodies` list, a `centerProbe` (JRC +
  Sentinel-2 at the bbox centre) and a note saying so.
- Areas are computed from the tile geometry that was fetched, so a body that
  extends past the bbox is reported whole (and flagged in `notes`), while a body
  clipped by the tile budget is not.

## 5. Limits — what "every body of water on earth" still needs

- OSM water is only as complete as OSM. Small ponds, tanks, farm dams, Arctic
  thaw ponds and many seasonal wetlands are simply not mapped, and at z9–z11
  the geometry is generalised.
- Vector tiles cannot express "water right now" — that is what Sentinel-2 is
  for, and it is cloud-limited and only 10 m.
- JRC stops at 2020. The pipeline does not fill 2021–2026 seasonal history.
- The API enumerates a bbox at one zoom level, capped by tiles and bodies; it is
  not a planet-scale index.
- No per-water-body persistence: every call re-derives the answer.
