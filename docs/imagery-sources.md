# Imagery sources — what the map draws, and what needs a key

Verified live on **2026-12-08**. Every status and header below is from a real
request made that day; sample responses are saved in
[`docs/imagery-samples/`](imagery-samples/) with hashes and re-fetch commands in
its README.

The rule for this repo: **no imagery key, token or account anywhere.** If a
source ever needs one, it is listed at the bottom as unavailable rather than
quietly wired up.

---

## 1. Every imagery call in the app

| Where | Exact URL | Served by | Key? | What it is |
|---|---|---|---|---|
| `components/MapCanvas.tsx` (`IMAGERY_TILES`) | `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}` | Esri ArcGIS Online tile cache | **None** (200 without any token) | The base/background basemap. Appearance only — no date, no per-scene metadata. |
| `components/MapCanvas.tsx` (`DEM_TILES`) | `/api/dem/{z}/{x}/{y}` → AWS Terrain Tiles (Mapzen) | this app proxies the public S3 tiles | None | Terrain / elevation, not optical imagery. |
| `lib/observations/live.ts` | `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/{date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg` | NASA GIBS (WMTS REST) | **None** | Keyless daily true-colour tile, used to prove which dates GIBS actually serves for an observation. 250 m, not used as a map layer. |
| `lib/sentinel2.ts` (search) | `POST https://earth-search.aws.element84.com/v1/search` | Element 84 Earth Search (AWS Open Data) | **None** | Sentinel-2 L2A scene discovery for NDWI/NDCI (`/api/sentinel`). |
| `lib/sentinel2.ts` + `lib/cog.ts` (pixels) | `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/…/{B02,B03,B04,B08,SCL}.tif` | AWS Open Data `sentinel-cogs` bucket | **None** | HTTP range reads of the public COGs. |
| **new** `lib/imagery.ts` (search) | `POST https://earth-search.aws.element84.com/v1/search` | Element 84 Earth Search | **None** | Finds the newest Sentinel-2 scene whose pixels are clear **over the searched box**. |
| **new** `lib/imagery.ts` (item) | `GET https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/{id}` | Element 84 Earth Search | **None** | Resolves one item by id; the client can never supply a URL to fetch. |
| **new** `lib/imagery.ts` (pixels) | `…/TCI.tif` and `…/SCL.tif` in the same bucket | AWS Open Data `sentinel-cogs` | **None** | True-colour asset (3-band, 8-bit, COG) and the scene classification band used for the clear-sky check. |
| **new** `app/api/sentinel/imagery[/png]` | `/api/sentinel/imagery?bbox=…`, `/api/sentinel/imagery/png?bbox=…&item=…` | this app | — | The dated, keyless Sentinel-2 layer the map draws. |

### Live evidence (2026-12-08)

| Request | Status | Headers of note | Saved sample |
|---|---|---|---|
| Esri tile `…/tile/12/1508/1033` | **200** | `content-type: image/jpeg`, `content-length: 15764`, `cache-control: max-age=86400`, `access-control-allow-origin: *` | `http-headers.txt` (headers) + SHA-256 in the samples README |
| GIBS `MODIS_Terra_CorrectedReflectance_TrueColor` 2026-12-01 z3/y3/x2 | **200** | `content-type: image/jpeg`, `22261 B` | `http-headers.txt` (headers) + SHA-256 in the samples README |
| GIBS same tile for 2026-12-03 … 2026-12-08 | **404** | `text/html`, 196 B | — (this is why the code probes backwards for the newest available date instead of asking for "today") |
| Earth Search `POST /v1/search` (Mendota box) | **200** | `content-type: application/geo+json`, `42617 B`, `context.matched` present | `earth-search-query-mendota.json` (trimmed) |
| Earth Search `GET /v1/collections/sentinel-2-l2a/items/S2B_15TYH_20261128_0_L2A` | **200** | `content-type: application/geo+json`, `20932 B`, `access-control-allow-origin: *` | `earth-search-item-S2B_15TYH_20261128_0_L2A.json` (trimmed) |
| `sentinel-cogs` `TCI.tif` with `Range: bytes=0-1023` | **206** | `content-range: bytes 0-1023/337949610`, `accept-ranges: bytes`, `content-type: image/tiff; application=geotiff; profile=cloud-optimized` | `sentinel-cogs-TCI-first-256-bytes.txt` (real TIFF header bytes) |
| Local `/api/sentinel/imagery?bbox=-89.42,43.07,-89.38,43.10` | **200** | `cache-control: public, max-age=30, s-maxage=60, stale-while-revalidate=300` (scene 10.4 days old → stale) | `api-imagery-mendota.json` |
| Local `/api/sentinel/imagery/png?…&item=S2B_15TYH_20261128_0_L2A` | **200** | `content-type: image/png`, `512×512`, `x-imagery-date: 2026-11-28`, `x-imagery-valid-pct: 100`, `x-imagery-source-res-m: 10`, `cache-control: public, max-age=86400, s-maxage=604800` | `sentinel2-truecolour-mendota-2026-11-28-thumb96.png` (96 px preview of the 512 px crop, 289,433 B / SHA-256 in the samples README) |
| Local same PNG, second call | **200** | `x-imagery-cache: hit`, 0.007 s vs 0.72 s cold | — |
| Local `/api/sentinel/imagery?bbox=-0.05,-0.05,0.05,0.05` (equatorial Atlantic) | **200** | `status: "no_scene"` — honest empty state | `api-imagery-mendota-no-scene.json` |
| Local `/api/sentinel/imagery?bbox=-60.0,-3.5,-59.9,-3.4&maxCloud=60` (Amazon) | **200** | first candidate `too_cloudy` (20.7 % clear), second used (64.2 % clear) | `api-imagery-amazon-too-cloudy.json` |

---

## 2. How the Sentinel-2 layer works

```
/api/sentinel/imagery?bbox=w,s,e,n[&days=][&maxCloud=][&to=]
  1. Earth Search: newest 8 Sentinel-2 L2A items covering the box, cloud < maxCloud, sorted newest first.
  2. For each of the 3 newest: read SCL over the box (public COG, range requests),
     compute the clear-sky share *inside the box* (SCL classes 2,4,5,6,7,11 vs 1,3,8,9,10).
     Accept the first with >= 60 % clear. Reject "too cloudy" and try the next.
  3. Return status "scene" with the item id, date, scene cloud cover, clear share over the box,
     and the PNG URL. Otherwise status "no_scene" with every candidate and its reason.
/api/sentinel/imagery/png?bbox=…&item=…&size=512
  4. Resolve the item id through Earth Search (never a client-supplied URL).
  5. Read the TCI COG window covering the box's UTM extent (range requests, overview chosen by scale),
     resample to a north-up RGBA crop, encode PNG server-side, cache it.
```

Why the clear-sky check matters: `eo:cloud_cover` on a STAC item is **scene-wide**
(a Sentinel-2 tile is ~110 × 110 km). A scene can report 9 % cloud and still be
socked in over the lake you are looking at. The map therefore refuses a scene
unless the box itself is mostly clear, and the payload always states both numbers.

### What the reader sees

* A badge with the layer, always carrying the acquisition date, e.g.
  `Sentinel-2 true colour · 2026-11-28 · 100% clear here`, plus a
  **not current · 10.4d old** tag when the newest clear scene is older than
  10 days. A stale scene is never presented as current.
* When nothing qualifies: **No cloud-free Sentinel-2 scene here — layer off**.
  No older, cloudier or partially-covering scene is substituted.

### Display stretch

The PNG multiplies the 8-bit TCI values by **1.7** and clips at 255, so a
low-sun late-autumn scene is legible on a dark basemap (mean luma rises from
~32 to ~53 of 255 over Madison). This is a *display* stretch, not calibrated
reflectance, and the factor travels in the JSON (`display.gain`). For
reflectance-derived numbers use `/api/sentinel`, which reads the radiance bands.

---

## 3. Caching (so upstream endpoints are not hammered)

| Layer | Where | TTL |
|---|---|---|
| Scene search per box+params | in-process (`withCache`) | 30 min |
| STAC item by id | in-process | 6 h |
| COG headers (TIFF IFD) | in-process (`lib/cog.ts`) | 1 h |
| Rendered PNG | in-process LRU, 48 MB cap | until evicted |
| `/api/sentinel/imagery` response | headers | fresh scene `max-age=300, s-maxage=3600, swr=86400`; stale scene `max-age=30, s-maxage=60, swr=300` |
| `/api/sentinel/imagery/png` | headers | `max-age=86400, s-maxage=604800` (a given acquisition's pixels never change) |
| Rate limits | `lib/api.ts` | 30 JSON lookups / 120 PNGs per client per 10 min |

A map selection therefore costs **one** STAC search + up to three SCL windows +
one TCI window, then nothing for 30 minutes; the PNG is served from memory after
the first render.

---

## 4. Licences and attribution strings

| Source | Licence | Attribution to show |
|---|---|---|
| Copernicus Sentinel-2 (ESA) via Earth Search / AWS Open Data | Free, full and open under the [Legal notice on the use of Copernicus Sentinel Data and Service Information](https://sentinel.esa.int/documents/247904/690755/Sentinel_Data_Legal_Notice). The STAC collection's `license` field says `proprietary` but links to that same legal notice — it is not a restriction on use. Cite-as DOI `10.5270/S2_-742ikth`. | **"Contains modified Copernicus Sentinel data 2026"** (years of the acquisitions used) |
| Element 84 Earth Search API | Free to use, **no guaranteed service** (Element 84's own words). | "Search and metadata: Element 84 Earth Search (AWS Open Data)" |
| AWS Open Data `sentinel-cogs` bucket | Same Sentinel legal notice; public S3, no requester-pays. | as Sentinel-2 above |
| NASA GIBS | NASA promotes full and open sharing of its Earth science data. | NASA's requested acknowledgment: *"We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS)."* |
| Esri `World_Imagery` basemap | **Not an open licence.** Served publicly, but use is governed by Esri's terms for the World Imagery basemap, not by an open-data grant. | `Imagery © Esri, Maxar, Earthstar Geographics` (already in the UI) |

The app renders the Sentinel-2 attribution in the layer payload
(`attribution`), in the badge tooltip and in the map's source list. The Esri
basemap is appearance-only and is a **known licence debt** for any commercial
launch: it must be swapped for an openly licensed basemap first (OpenStreetMap
raster tiles, VersaTiles, or a self-hosted Protomaps build are all keyless).

---

## 5. Rate limits

| Source | Published limit | What this app does |
|---|---|---|
| Earth Search STAC | None published; free, no SLA. | 1 search per map selection (cached 30 min), 1 item fetch per scene (cached 6 h). |
| `sentinel-cogs` S3 | None published for the open bucket. | 3–9 MB of range reads per rendered crop; PNG cached in memory for a day at the edge. |
| NASA GIBS | No numeric per-client limit published; bulk use (>~1M tiles/day) is asked to coordinate with the GIBS team. | ≤13 tile probes per observation lookup, and only for a dated observation. |
| Copernicus Data Space (STAC/Sentinel Hub) | Quotas apply to accounts: ~2000 req/min for S3/OData/STAC, 300 req/min and 10,000 req/month for Sentinel Hub. | **Not used** — it needs an account, see below. |

---

## 6. What is NOT available keylessly

Do not assume any of these exist in the app later without adding a secret:

* **Copernicus Data Space Ecosystem — Sentinel Hub / OAuth APIs.**
  `sh.dataspace.copernicus.eu` needs an OAuth2 client and bearer token
  (`identity.dataspace.copernicus.eu/.../token`). The CDSE STAC catalogue can be
  *searched* anonymously, but product download and Sentinel Hub processing are
  account-based and quota-limited. This is why the layer goes through Earth
  Search + the public COGs instead.
* **Planet (PlanetScope/SkySat), Maxar, Airbus, Iceye, Umbra.** Commercial,
  contract + key. There is no free tier that serves these pixels.
* **Esri ArcGIS REST services generally.** The public `World_Imagery` tile cache
  answers without a token; other ArcGIS services (image services, Living Atlas
  layers) need an ArcGIS token.
* **Mapbox, MapTiler, Google, Bing, HERE.** All keyed.
* **Sub-10 m optical imagery of any kind.** Sentinel-2 L2A at 10 m is the finest
  resolution that is free and keyless for arbitrary points on Earth.
* **SAR tasking.** Sentinel-1 GRD is on Earth Search (keyless, for existing
  acquisitions), but nothing here reads it, and no free service will task a
  satellite for you.
* **Cloud-free guarantees.** No keyless source promises a clear view; the honest
  answer is sometimes "no scene", which is what the layer shows.

---

## 7. Limits of the Sentinel-2 layer itself

* One scene per box, so the box is capped at **2° × 2°** (a scene is ~1.1°).
  Larger searches are rejected with an explicit message rather than tiled.
* Revisit is ~5 days with Sentinel-2A+B (more at high latitude, less in the
  tropics where cloud dominates); a clear scene can easily be 1–3 weeks old.
  Anything older than 10 days is tagged **not current**.
* 10 m pixels: a 3 km box is 512 px wide at native resolution; zooming further
  just enlarges pixels (the PNG is served once, not re-rendered per zoom).
* The layer is a north-up crop; it is not a rotated UTM tile mosaic.
* Cloud shadow, haze and sun glint remain in the true-colour pixels. They are
  counted as "not clear" only where the SCL band says so; SCL is itself a
  classifier, not ground truth.

---

## 8. Check it yourself

```bash
# 1. scene + freshness for Lake Mendota
curl -s 'https://<host>/api/sentinel/imagery?bbox=-89.42,43.07,-89.38,43.10' | jq '.imagery.status, .imagery.scene, .freshness'

# 2. the rendered crop (512×512 PNG, dated in the headers)
curl -sD - -o /tmp/mendota.png \
  'https://<host>/api/sentinel/imagery/png?bbox=-89.42,43.07,-89.38,43.10&item=S2B_15TYH_20261128_0_L2A&size=512'
file /tmp/mendota.png

# 3. the honest empty state
curl -s 'https://<host>/api/sentinel/imagery?bbox=-0.05,-0.05,0.05,0.05' | jq '.imagery.status, .imagery.message'

# 4. a cloudy box: first candidate rejected, second used
curl -s 'https://<host>/api/sentinel/imagery?bbox=-60.0,-3.5,-59.9,-3.4&maxCloud=60' | jq '.imagery.candidates'
```
