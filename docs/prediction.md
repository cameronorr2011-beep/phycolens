# Prediction panel: habitat score and BLOOM NOW

Two routes answer two different questions for one click:

1. **`/api/predict` — habitat score**: could microalgae grow here? Six weighted
   inputs, 10-point scale, published weights. Missing inputs lower the score.
2. **`/api/bloom` — BLOOM NOW**: is there a bloom signal at this water body now?
   Sentinel-2 NDCI, last 20 days, with a four-week trend.

The panel calls `/api/predict` first and then `/api/bloom`, so the score appears
without waiting for the imagery. They are separate Worker invocations because
this deployment allows **18 subrequests per invocation** and the habitat checks
already spend most of them on a cold click. Combining the two would exceed the
cap on real lakes.

Every NDCI threshold below is a **draft** and must be reviewed by a human
against local chlorophyll and toxin records before anyone acts on it.

## Sentinel-2 bands used

Only three L2A bands are fetched, as small windows with HTTP range requests on
the public `sentinel-cogs` bucket (no key, no whole-scene download):

| Band | Name | Wavelength | Native resolution | Role |
| --- | --- | --- | --- | --- |
| B04 | Red | 665 nm | 10 m | NDCI reference band; NDVI reference band |
| B05 | Red edge 1 | 705 nm | 20 m | NDCI signal band |
| B08 | NIR | 842 nm | 10 m | NDVI, to drop vegetation and mixed shoreline pixels |

Band facts: ESA Sentinel-2 MSI band list and L2A product documentation,
<https://sentinel.esa.int/web/sentinel/user-guides/sentinel-2-msi/resolutions/spatial> and
<https://documentation.dataspace.copernicus.eu/Data/SentinelMissions/Sentinel2.html>.

## Band maths

```
NDCI = (B05 − B04) / (B05 + B04)
NDVI = (B08 − B04) / (B08 + B04)
```

NDCI is the Normalized Difference Chlorophyll Index from Mishra & Mishra (2012):
*(Normalized difference chlorophyll index: a novel model for remote estimation
of chlorophyll-a concentration in turbid productive waters)*, Remote Sensing of
Environment 117, 394–406, doi:10.1016/j.rse.2011.10.016. B05 replaces the
authors' 708 nm channel and B04 replaces 665 nm. The index is a proxy for
chlorophyll-a; it is not a concentration measurement.

NDVI (Rouse et al. 1974) is used only as a **land filter**: a water pixel with
NDVI above `0.4` is counted as vegetation or shoreline and excluded from the
NDCI median. That cut point is also a draft.

Reflectance: Earth Search marks
`earthsearch:boa_offset_applied = true`, so reflectance is `DN × 0.0001`.
When that flag is false the reader subtracts the L2A offset (`DN × 0.0001 − 0.1`).
Nodata (DN 0) is excluded. A ratio is formed only when the denominator is at
least `0.01` reflectance.

## Water pixels

The mask is **JRC Global Surface Water** occurrence (Pekel et al. 2016, *High-
resolution mapping of global surface water and its long-term changes*, Nature
540, 418–422, doi:10.1038/nature20584), read from the same rendered zoom-10 PNG
tiles as the click's water check. A 20 m sample pixel counts as water when the
JRC tile pixel at that location has occurrence ≥ **50%** (draft). Counting is
per sampled pixel, not per water body; the panel prints
`water pixels / valid pixels`.

JRC is a 1984–2021 climatology, so a new pond, a very small pond, or a reservoir
that filled after 2021 can be missed. The block says this.

## Scene selection

One Earth Search STAC query covers 65 days
(<https://earth-search.aws.element84.com/v1>). It asks for
`sentinel-2-l2a`, the clicked point's bounding box, `eo:cloud_cover < 30`, and
sorts newest first.

- **Now**: the newest deduplicated scene that contains the point, has scene
  cloud below 30%, and is at most **20 days** old. If its window has no water
  pixels, the next newest candidate is tried (at most two).
- **Trend**: the newest clear scene **20–30 days before** the chosen scene's
  date, read over the same 3 km window with the same mask.
- **Empty state**: when no scene qualifies, the panel says
  "No clear scene in 20 days — last clear scene N days ago". No value is
  substituted.

Cloud cover is the **scene-level** percentage in the STAC record. It is not a
measurement over the 3 km window, and the panel says so.

The scene is read over a **3 km × 3 km** request centred on the click, sampled
at **20 m**. To keep a band down to one COG tile (and the route under the
subrequest cap), that request is clipped to the tile that holds its centre; the
window is then at least about 1 km on each side, and the panel prints the width
actually read. The median NDCI of the water pixels is reported, not the mean, so
a small bright patch cannot lift the whole window.

## Thresholds — DRAFT, HUMAN REVIEW REQUIRED

| Band | NDCI (median over water pixels) | Meaning in the panel |
| --- | --- | --- |
| none | `< 0.05` | no bloom signal |
| low | `0.05 – 0.15` | low |
| moderate | `0.15 – 0.30` | moderate |
| high | `≥ 0.30` | high |

These cut points are **drafts**. They borrow the general NDCI guidance that
values below zero indicate little chlorophyll, roughly 0–0.2 is low biomass and
above 0.2–0.3 is a strong signal: USACE ERDC, *A holistic approach for the
detection and monitoring of water quality utilizing geospatial technologies*
(2022), and Boddula (2017), *NDCI mapping to chlorophyll-a* (low < 0, medium
0–0.4, high 0.4–1). They are not calibrated for this app, this sensor mix or any
single lake. A human must review them before operational use.

Trend direction uses another draft cut point: **|ΔNDCI| ≥ 0.02** counts as
rising or falling; anything smaller is flat. The trend compares two different
acquisitions, not the same pixels, and the panel says so.

## Safety line

Every BLOOM NOW block prints: *"No bloom signal does not mean the water is safe.
NDCI is an optical proxy, not a toxin measurement."* No NDCI value, band or
trend is evidence that water is safe for drinking, swimming, pets or livestock.

## Cache and subrequest cost per click

A click makes three calls, each in its own Worker invocation: `/api/predict` for
the habitat score, `/api/bloom` for the current band, then `/api/bloom` again
with `&trend=<scene date>&ndci=<current NDCI>` for the four-week trend. The
deployment's cap is 18 subrequests per invocation, and two scene reads plus the
search in one invocation passed it on cold clicks, so the trend has its own
invocation. The panel shows the score, then the current band, then the trend.

| Step | Requests | Cache |
| --- | --- | --- |
| STAC scene search | 1 | Memory, 30 min per 0.01° cell |
| COG header per band | 1 per band (3 per scene) | Memory, 1 h per band URL |
| COG tile ranges | 1 per band after the window is fitted to one tile | Memory, 1 h per scene band + window |
| JRC occurrence mask | 0–2 tiles | Shared with the water check: memory + Cache API |
| Scene statistics | 0 | Memory + Cache API, 30 min per scene and 0.01° cell |

Typical cold click: **7–10** subrequests for the current band and **7–10** for
the trend, in two invocations. Cached band tiles make a repeat click on the
same scene and point cost almost nothing. The trend is best effort: if its read
fails, the panel still shows the current band and says the trend was not read.
The panel does not call either route when the water check is not on water, so a
dry click costs nothing here.

`/api/predict` stays at roughly **8–12** subrequests for the habitat score. The
bloom look-up has a 25 s overall budget and a 12 s timeout per fetch. A timeout
is reported as `incomplete`, never as "no bloom".

## Honesty rules

- A missing scene, a failed fetch and a dry window are three different answers
  and get three different messages.
- Nodata, land, vegetation and non-water pixels are excluded and counted, never
  treated as NDCI 0.
- The scene date, scene age in days, cloud percentage, water pixel count and the
  draft thresholds are returned with every answer.
- A separate route means a bloom failure cannot take the habitat score down with
  it, and a slow bloom read cannot delay the score.
- BLOOM NOW does not change the habitat score. The score's clarity input stays
  missing (12 points), so earlier scores remain comparable.
