# PhycoLens

A 3D globe of microalgae habitats built to answer one question: **where are interesting microalgae strains likely, and why does the evidence say so?**

## Live

| Where | URL | Source |
| --- | --- | --- |
| Preview | https://phycolens-oqzu1s-preview.freebuff.site | `main` in this repo |
| Production, this account | https://phycolens-oqzu1s.freebuff.site | `main` in this repo |
| Production, second account | https://phycolens-rry7bb.freebuff.site | `main` in this repo; that account must redeploy after a push |

Both accounts build the same `main` branch of `github.com/cameronorr2011-beep/phycolens`. This account's preview and production are on the current `main`; the second account's site (`phycolens-rry7bb`) still runs an older build and only that account can deploy it, so it is stale until it redeploys from `main`. The merged tree is also downloadable as [phl-main-handover.zip](https://phycolens-oqzu1s-preview.freebuff.site/export/phl-main-handover.zip) for a hand deploy.

Built for Cameron Orr / Orr Biologicals. The science is explicit: every score shows its weights, every input shows its source, and anything model-inferred is labelled on the score itself.

---

## What is actually in here

| Layer | Count | Where it comes from |
| --- | --- | --- |
| Data-derived sites | 266 | 6,292 of 6,788 harvested GBIF + OBIS records for ten target genera, clustered at 55 km (the rest sit in the 300 km evidence index rather than inside a mapped cluster) |
| Editorial sites | 7 | Hand-written extreme habitats, each with a cited paper or institutional page |
| Community sites | 0 at seed | Added in-app, versioned and moderated |
| Live conditions | per point | Open-Meteo forecast, marine and flood APIs (keyless) |
| Base map | global | Esri World Imagery tiles + AWS Terrain Tiles (keyless) |
| Occurrence evidence | 476 clusters | The full GBIF + OBIS index (6,788 records), drawable and filterable by primary genus |
| Live cameras | 21 feeds | 9 TfL JamCams + 12 Caltrans CCTV, status checked live; 5 expose HLS |
| Bloom scene | searched area + dates | Sentinel-2 L2A NDCI over a sample box centred on the searched area, within the chosen date range |
| Water area | per click | Enclosing OSM polygon via Nominatim, area from real geometry |

Record counts on a site are the number of real harvested records inside that cluster. Nothing is synthesised, and a cluster centre is labelled as a cluster centre, not a sampling station.

### Map layers merged from the habitat atlas

These sit on top of the existing site, rating and moderation app; the scoring library is unchanged.

- **Globe, terrain and imagery** — the existing MapLibre globe and Esri World Imagery, plus a faint OpenFreeMap water tint for orientation. The tiled water is a static map layer; the water panel asks Nominatim for the real polygon.
- **Place search** — submit-only Nominatim lookup that flies to a point or fits a bounding box. No autocomplete, because Nominatim's policy is one request per second.
- **Water-body area** — click any water in explore mode to get the enclosing OSM object, its tags, centroid and area computed from the real polygon with a spherical-excess formula. Administrative boundaries are refused.
- **Live cameras** — 21 curated fixed public cameras. Pins are coloured and labelled LIVE / SNAPSHOT / UNAVAILABLE / NOT CHECKED from a real server-side check. A live feed gets a larger bright pin, a pulsing halo and its name; snapshots and failures shrink and fade, and the legend says LIVE = updating now, SNAPSHOT = one still. There is a live-only filter and a count of how many are live now. Opening one gives a first-person view of that camera's own frame: HLS where the provider exposes it, otherwise the provider's still, plus an optional keyless KartaView archive photo within the requested radius (200 m in the viewer), with distance recomputed from the photo's coordinates.
- **Bloom evidence** — a Sentinel-2 L2A NDCI scene for the date range you choose, read from a 55 km sample box centred on the area you searched. B04, B05 and the SCL band are read from COGs in the browser; NDCI is rendered on the map and the panel prints the scene id, acquisition date, cloud cover, coverage, the searched area and the sample box actually used. A single Sentinel-2 tile cannot cover a continent, so a large search is sampled around its centre and the panel says so. It is still one scene, not a global bloom layer or a toxin measurement.
- **Occurrence evidence** — the first-class “where algae thrives” layer: all 476 GBIF + OBIS clusters, separate from the 266 sites. Searching a place or clicking a water body draws **every** harvested cluster whose measured footprint touches that area as a green dot, with no top-N cut and no rank threshold. The panel lists that exact set, including an honest zero-result state with the distance to the nearest cluster. With no area selected the same clusters are available coloured by primary genus and filterable by genus. Selecting a cluster shows records, datasets, years, source split and attached salinity/temperature observations. It is explicitly *not* a suitability score or a rare-species claim: absence is a sampling gap, not proof of absence.

### Target genera

Arthrospira/Spirulina, Chlorella, Nannochloropsis, Dunaliella, Haematococcus, Porphyridium, Tetraselmis, Tisochrysis/Isochrysis, Botryococcus, Scenedesmus.

GBIF taxon keys are resolved by probing candidate keys and keeping the one that actually carries records — plain name matching returns homonyms and empty synonym taxa (for example, `Haematococcus` also exists as a bacterial synonym, and `Chlorella` matched a plant genus with zero occurrences). OBIS is queried with `scientificname`, not `taxonname`, and results are re-filtered by genus because the endpoint matches loosely.

### Regenerating the data

```bash
npm run fetch:data      # scripts/fetch-occurrences.mjs — GBIF + OBIS → data/*.json
node scripts/build-sites.mjs   # clusters → data/sites.json + data/occurrence-clusters.json
```

The app bundles `data/sites.json` and `data/occurrence-clusters.json`; the 3.5 MB raw harvest stays in the repo as provenance and is deliberately not shipped to the Worker.

---

## The /10 rating

Two lanes, published weights, deterministic arithmetic:

- **Location suitability (55)** — salinity fit 12, temperature regime 12, light 9, nutrient context 8, photosynthetic season 8, accessibility 6.
- **Strain potential (45)** — occurrence evidence 18, extremophile ecology 10, target-genus fit 9, sampling gap 8.

`score = 5.5 × location + 4.5 × strain`, so a perfect point scores 10. Every part prints its raw input, its 0–1 subscore, its contribution and an evidence class: **measured**, **inferred**, **proxy** or **missing**. The site Overview leads with the `/10` score and the measured salinity, temperature and occurrence inputs behind it; the Score tab holds all ten weighted inputs.

Candidate genera come from niche membership × local record count, with a reason for each (e.g. "salinity 40 PSU inside its 5–150 PSU range", "17 Arthrospira records in the nearest cluster"). Genus niche ranges are literature priors used as plausibility filters, with references listed on `/methodology` and in `lib/genera.ts`.

No LLM key is needed, and none of the arithmetic depends on one. When a Groq key is set (`GROQ_API_KEY` or `GROQ`; this project's saved secret is named `phycolens`, and that name works too), Groq writes the short readout on a clicked point, the plain-words methodology note and the species field notes. It writes words about numbers that are already final: it never computes, edits or replaces a score. The model name lives once, in `config/edit-review.mjs` (`openai/gpt-oss-20b` by default, override with `GROQ_MODEL`), and both the readout writer and the edit reviewer read it there. With no key every surface falls back to its deterministic template text, and the app works unchanged.

### Nutrients and accessibility are proxies — stated as such

There is no keyless global nutrient raster in this build. The nutrient input is modelled river discharge (Open-Meteo Flood API) + today's precipitation + local record density, and is labelled `proxy` on the score. Accessibility is a heuristic from terrain elevation, distance to the nearest recorded site and open-water classification. Neither is presented as a measurement.

---

## Confidence: two halves, combined by a published formula

- **Model confidence (0–100)** — records 35, distinct datasets/citations 20, recency 20, spatial resolution 15, in-situ measurements 10. Editorial entries are capped at 45, community sites at 30.
- **Community confidence (0–100)** — independent raters 60 (`1 − exp(−n/4)`), agreement 40 (`1 − dispersion`). One rater cannot agree with anyone, so a single anonymous rating contributes 21, and zero raters gives 0.
- **Overall** = `0.65 × model + 0.35 × community`.

Worked examples from the running app: Espírito Santo (661 records, 36 datasets) scores **82 model / 0 community / 53 overall**; a new community site with one edit scores **14 model / 0 community**; a single rating lifts community confidence to **21**.

---

## Live environment

Per point, server-side and cached 5 minutes:

- Air temperature, humidity, precipitation, cloud cover, wind speed/direction, UV index, shortwave radiation, pressure
- Sea-surface temperature, wave height and currents where the Marine API has ocean grid coverage (null on land, labelled "inland")
- Sunrise, sunset, daylight duration, UV max, sunshine duration, daily min/max
- 24-hour hourly history sparklines
- River discharge as the inland nutrient proxy

The panel shows both the observation timestamp and the fetch timestamp, refreshes on an interval without a page reload, and has a manual refresh button.

---

## First person: two different views

**Live camera viewer.** Open any camera pin or the camera panel. The viewer shows that fixed camera's own frame — HLS video where the provider exposes it, otherwise the provider's still, polled inside its refresh cycle. It prints the checked state and the evidence behind it, and offers a manual re-check. This is the camera's viewpoint, not a walkable scene, and the overlay says so. In London these are traffic cameras; in California they are highway cameras. None is a water-quality sensor. The optional KartaView photo near the camera is keyless archive imagery, often years old, not a live feed; the route rejects any photo whose recomputed distance is outside the requested radius.

**Click to travel (the headline).** Click any empty point on the globe. The camera flies there, drops to that coordinate at `zoom 15.2` and tilts to `pitch 80`. The globe or flat view you picked is kept: the map does not change its projection for you — street scale, with a horizon. The click prediction panel opens at the same time, so the written readout and the ground view describe the same point. Hold W/S or the arrow keys to walk at a steady pace (a tap still steps once), drag to look (drag turns the head; the HUD stays clickable), strafe with A/D, turn with Q/E, and press **Back to globe** or Escape to leave. The HUD shows the coordinate, terrain elevation, bearing and live conditions at the point, a **Water body at this point** button, and the street-photo offer.

This works anywhere on Earth because it uses the same keyless Esri World Imagery and AWS Terrain Tiles as the globe; it does not wait for a camera to exist nearby. **Stand here** (the pin mode) is still available for placing a point without a click prediction.

**Street photo where it exists.** The HUD checks for a real street-level photo within 500 m and offers it with its date and credit line. KartaView runs first and needs no key. `MAPILLARY_TOKEN` (a client token, not a client secret) and a Street View key (`GOOGLE_STREETVIEW_KEY`, `GOOGLE_MAPS_API_KEY` or `STREETVIEW_API_KEY`) are optional and only run when set. With no photo, no coverage or a failed check the panel says so, names the distance searched, and keeps the tile ground view. Google images are proxied through `/api/streetimagery/photo`, so the key never reaches the browser. None of these sources covers most of these habitats.

---

## Community editing and moderation

- **Add site** places a new site anywhere on the globe; it starts `unreviewed`, with model confidence capped at 30.
- **Edit site** on any site (seeded or community) writes a new revision with editor name, summary and timestamp.
- **History & diffs** shows field-level changes (`−` old / `+` new) between revisions and can restore any revision. Reverting appends a new revision rather than deleting history.
- **Ratings** are deduplicated per site by a salted SHA-256 fingerprint of the client (no raw IP is stored), so one person = one rating.
- **Automatic review** — every new site or edit is read by Groq against seven fixed rules before it is saved. Accept goes live, decline is not saved, hold waits for a person. A missing key, timeout or API error becomes hold, never an error. The rules and the model default live in `config/edit-review.mjs`; see [docs/edit-review.md](docs/edit-review.md). A person with the moderator key always overrides either verdict.
- **Moderation** lives at `/moderation`. The queue, the machine verdicts and the action log are public; hiding a site, hiding a revision and approving a community site require `PHYCOLENS_MODERATOR_KEY`. The key is checked server-side and never sent to the browser.
- **Without the key the app still works.** Public edits save immediately and are marked **pending review** on the site panel and in the queue; the review buttons are disabled with an explanation. No reader ever gets a 503. With the key present, review actions behave exactly as before, and an edit submitted through the API with the key clears its own pending flag.
- Enable review actions with Sites → Secrets → `PHYCOLENS_MODERATOR_KEY` (self-generated, free), then redeploy. Every variable the app reads is documented in [`docs/keys.md`](docs/keys.md).

---

## Architecture

- Next.js 16.4.5 App Router + TypeScript + Tailwind CSS 4
- MapLibre GL JS 5 (globe projection, terrain, raster imagery, custom layers)
- Client-side Sentinel-2 COG reading with `geotiff` + `proj4`; HLS playback with `hls.js`
- Cloudflare Workers via `@opennextjs/cloudflare`, D1 for persistence
- Local development fallback: SQLite through `node:sqlite` (auto-detected when no Cloudflare context exists)
- Schema and seed are created lazily and idempotently on first request (`lib/db.ts`), so a fresh D1 database is usable immediately.

Tables: `sites` (current payload + indexed columns), `revisions` (full snapshots, unique per site/rev), `ratings`, `moderation_log`, `meta`.

API routes: `/api/sites` (GET/POST), `/api/sites/[slug]` (GET/PATCH), `/api/sites/[slug]/history`, `/api/sites/[slug]/revert`, `/api/sites/[slug]/rate`, `/api/assess`, `/api/environment`, `/api/moderation`, `/api/predict` (the click engine), `/api/explain` (Groq or template prose), `/api/streetimagery` and `/api/streetimagery/photo`, and `/api/dem/[z]/[x]/[y]` — a cache-friendly proxy for the AWS terrarium elevation tiles, which are served without a CORS header and therefore cannot be read by MapLibre directly. Map routes: `/api/cameras/live` (two curated feeds per request, so the Workers subrequest limit is respected), `/api/camera/status`, `/api/camera/image` (same-origin still proxy), `/api/streetview` (keyless KartaView), `/api/geocode` (Nominatim) and `/api/water/at` (Nominatim water polygon).

### Run locally

```bash
npm install
npm run dev             # http://localhost:3000
npx tsc --noEmit        # typecheck
node scripts/smoke-test.mjs http://localhost:3000   # 49 checks without a key; 56 with PHYCOLENS_MODERATOR_KEY set
```

With `freebuff.wrangler.jsonc` present, `next dev` uses local D1 through
`initOpenNextCloudflareForDev`. Set `PHYCOLENS_DB=local` to force the SQLite
fallback instead. `PHYCOLENS_SQLITE_PATH` overrides the database file location.

### Deploy

The deployment manifest is generated by the Freebuff Sites Next.js adapter
(`freebuff-sites-build/manifest.json`) and targets one Worker with D1 `DB` plus
the managed incremental cache. `sites_prepare_next` rebuilds it.

---

## What is real vs editorial vs inferred

**Real, measured or directly aggregated:** GBIF/OBIS record counts, coordinate clusters, dataset counts, year ranges, OBIS salinity/temperature observations, Open-Meteo conditions, terrain elevation, day length (astronomical), camera HTTP responses and their timestamps, the Sentinel-2 scene id/date/cloud cover, and the OSM water polygon geometry.

**Editorial:** the seven extreme-habitat entries. Each has a citation for the habitat chemistry and a note about how its coordinates and salinity were derived. Lake Natron, Great Salt Lake's north arm, Guerrero Negro, Mushroom Spring, McMurdo meltwater ponds, Lake Vanda and the Dead Sea seeps.

**Model-inferred:** the /10 rating, its subscores, candidate genus ranking, extremophile-ecology prior, sampling-gap term, confidence scores, accessibility heuristic, nutrient proxy, and the risk rules (rules are deterministic but are general engineering guidance, not a site inspection). **Computed, not measured:** NDCI in the bloom panel is a chlorophyll-a proxy from one scene; it is not a toxin or species measurement, and no bloom event is inferred from it.

---

## What needs a paid key, and what is not built

No key is needed for the merged map layers: TfL JamCams, Caltrans CCTV, KartaView, Nominatim, OpenFreeMap and Sentinel-2 L2A through Element84 Earth Search are all keyless. Remaining gaps:
- Street View and Mapillary are not wired. KartaView is the only photographic street-level source, and its coverage is sparse and archival.
- High-resolution commercial satellite imagery (Maxar and friends) — the base layer uses Esri World Imagery's public tile service under its attribution terms.
- Groq text — optional. The project key is set; without it the app uses template text. Groq has a free tier, and the readout is one short call per click, rate-limited to 60 an hour per client.
- Street View or Mapillary photos — optional. Both need a key; without one the ground view stays terrain-based.

Known limitations:
- The harvester takes up to 300 records per taxon per source, not the full archive. Clusters show where records exist, not a complete census.
- Nutrients and accessibility are proxies, as stated on the score.
- Season length is astronomical day length only; ice cover, stratification and turbidity are not modelled.
- The “Stand here” camera is a terrain-following pitch/zoom approximation, not a true eyepoint with collision or occlusion. The keyless DEM is capped at tile zoom 10 (about 150 m per pixel) and is proxied through this app, so relief is smooth and the first few seconds of a drop-in can show rectangular gaps while elevation tiles stream; a settle-on-idle repaint helps them fill, but it is not a guarantee.
- Live-camera state is point-in-time, not continuous monitoring. A full sweep checks 21 feeds two at a time and can take about a minute; statuses can change after the sweep. Feeds a failed batch never reached are marked NOT CHECKED, not UNAVAILABLE, and are excluded from the checked count. HLS playback is provider-direct and may be blocked by CORS, in which case the viewer falls back to a still and says so. Nothing is recorded.
- The bloom panel is one 256 × 256 NDCI scene, chosen for the searched area and date range and sampled around that area's centre when it is wider than one Sentinel-2 tile (about 0.5°, or 55 km). It is not a global or historical bloom layer, not chlorophyll concentration, not a toxin measurement, and a clear scene is not proof that no bloom exists. If no scene covers the sample box in the chosen dates, the panel says so instead of silently using Lake Erie.
- Water area is the mapped OSM polygon, not a surveyed boundary or watershed. Seasonal water, rivers and small ponds are approximate or missing, and the Esri basemap is an archive mosaic, not a current picture.
- Place search returns OSM places, not validated sites; ambiguous names are common and Nominatim is deliberately not used as an autocomplete.
- The finder snaps a typed coordinate to a documented site if one is within 3 km; beyond that it uses only nearby occurrence evidence and live conditions.
- Rate limiting is in-memory per Worker isolate, so it is best-effort, not distributed.
- No accounts: editor identity is self-declared, with moderation and revision history as the accountability layer.
- Not built yet: photo upload (URLs only), email notifications on edits, watchlists, a per-genus species-level key, and offline map caching.

---

## Credits

Occurrence data © GBIF contributors and OBIS, under each dataset's licence. Weather and marine data from Open-Meteo (CC BY 4.0). Imagery © Esri, Maxar, Earthstar Geographics. Elevation from AWS Terrain Tiles (Mapzen/NASA/USGS). Water and place data © OpenStreetMap contributors via OpenFreeMap and Nominatim (ODbL). Cameras: Transport for London JamCams and Caltrans CCTV, under their published terms. Street-level archive photos © KartaView contributors (CC BY-SA). Sentinel-2 L2A imagery © ESA Copernicus, accessed through Element84 Earth Search. Built with MapLibre GL JS.
