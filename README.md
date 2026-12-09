# PhycoLens

A 3D globe of microalgae habitats built to answer one question: **where are interesting microalgae strains likely, and why does the evidence say so?**

Live: **https://phycolens-oqzu1s-preview.freebuff.site**

Built for Cameron Orr / Orr Biologicals. The science is explicit: every score shows its weights, every input shows its source, and anything model-inferred is labelled on the score itself.

---

## What is actually in here

| Layer | Count | Where it comes from |
| --- | --- | --- |
| Data-derived sites | 266 | 6,292 of 7,078 harvested GBIF + OBIS records for ten target genera, clustered at 55 km (the rest sit in the 300 km evidence index rather than inside a mapped cluster) |
| Editorial sites | 7 | Hand-written extreme habitats, each with a cited paper or institutional page |
| Community sites | 0 at seed | Added in-app, versioned and moderated |
| Live conditions | per point | Open-Meteo forecast, marine and flood APIs (keyless) |
| Base map | global | Esri World Imagery tiles + AWS Terrain Tiles (keyless) |
| Occurrence dots | global | 0.5° GBIF cells for 43 target taxa, built from GBIF occurrence search with coordinates only |

Record counts on a site are the number of real harvested records inside that cluster. Nothing is synthesised, and a cluster centre is labelled as a cluster centre, not a sampling station.

### Target genera

Arthrospira/Spirulina, Chlorella, Nannochloropsis, Dunaliella, Haematococcus, Porphyridium, Tetraselmis, Tisochrysis/Isochrysis, Botryococcus, Scenedesmus, Microcystis, Dolichospermum, Aphanizomenon, Planktothrix, Raphidiopsis, Oscillatoria, Nodularia, Alexandrium, Karenia, Pseudo-nitzschia, Dinophysis, Phaeocystis, Prymnesium, Heterosigma, Gymnodinium, Tripos, Chlamydomonas, Chlorococcum, Selenastrum, Ankistrodesmus, Nannochloris, Phaeodactylum, Thalassiosira, Chaetoceros, Skeletonema, Pavlova, Dictyosphaerium, Cryptomonas, Rhodomonas, Galdieria, Picochlorum, Synechocystis, Prochlorococcus.

GBIF taxon keys are resolved by probing candidate keys and keeping the one that actually carries records — plain name matching returns homonyms and empty synonym taxa (for example, `Haematococcus` also exists as a bacterial synonym, and `Chlorella` matched a plant genus with zero occurrences). OBIS is queried with `scientificname`, not `taxonname`, and results are re-filtered by genus because the endpoint matches loosely.

### Regenerating the data

```bash
npm run fetch:data            # scripts/fetch-occurrences.mjs — GBIF + OBIS → data/*.json
node scripts/build-sites.mjs  # clusters → data/sites.json + data/occurrence-clusters.json
npm run build:occurrences     # world-wide GBIF index → public/occurrence-index.json (cache in data/gbif-cache)
```

The world index queries GBIF per taxon and per country, caches the trimmed responses, and writes 0.5° cells plus country totals. See [`docs/occurrence-index.md`](docs/occurrence-index.md) for filters, caps and the honesty rule.

The app bundles `data/sites.json` and `data/occurrence-clusters.json`; the 3.5 MB raw harvest stays in the repo as provenance and is deliberately not shipped to the Worker.

---

## The /10 rating

Two lanes, published weights, deterministic arithmetic:

- **Location suitability (55)** — salinity fit 12, temperature regime 12, light 9, nutrient context 8, photosynthetic season 8, accessibility 6.
- **Strain potential (45)** — occurrence evidence 18, extremophile ecology 10, target-genus fit 9, sampling gap 8.

`score = 5.5 × location + 4.5 × strain`, so a perfect point scores 10. Every part prints its raw input, its 0–1 subscore, its contribution and an evidence class: **measured**, **inferred**, **proxy** or **missing**.

Candidate genera come from niche membership × local record count, with a reason for each (e.g. "salinity 40 PSU inside its 5–150 PSU range", "17 Arthrospira records in the nearest cluster"). Genus niche ranges are literature priors used as plausibility filters, with references listed on `/methodology` and in `lib/genera.ts`.

No LLM key is needed, and none of the arithmetic depends on one. If `OPENAI_API_KEY` is set and a request explicitly asks for `narrative=1`, a short prose summary is appended; it never changes the score.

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

## First person

Press **Stand here**, drag the pin, press **Stand here** again. The camera drops to that coordinate in a tilted aerial view (`pitch 76`, `zoom 12.6`, terrain exaggeration 1 so the eye stays above the mesh), with a horizon and drag-to-look. Walk with the on-screen controls or W/S, strafe with A/D, turn with Q/E, exit with Escape or the button. The HUD shows live conditions at the standing point, elevation from the terrain tile, bearing and coordinates.

This is **terrain-based**, not a photograph. Photographic ground-level imagery needs a keyed provider (some paid; Mapillary offers a free developer token) and is left as a clean hook in `lib/ground-imagery.ts` — the interface, the server-route shape and the provider options (Street View, Mapillary, KartaView) are documented there. None of them cover most of these habitats anyway.

---

## Community editing and moderation

- **Add site** places a new site anywhere on the globe; it starts `unreviewed`, with model confidence capped at 30.
- **Edit site** on any site (seeded or community) writes a new revision with editor name, summary and timestamp.
- **History & diffs** shows field-level changes (`−` old / `+` new) between revisions and can restore any revision. Reverting appends a new revision rather than deleting history.
- **Ratings** are deduplicated per site by a salted SHA-256 fingerprint of the client (no raw IP is stored), so one person = one rating.
- **Moderation** lives at `/moderation`. The queue and action log are public; hiding a site, hiding a revision and approving a community site require `PHYCOLENS_MODERATOR_KEY`. The key is checked server-side and never sent to the browser.
- **Without the key the app still works.** Public edits save immediately and are marked **pending review** on the site panel and in the queue; the review buttons are disabled with an explanation. No reader ever gets a 503. With the key present, review actions behave exactly as before, and an edit submitted through the API with the key clears its own pending flag.
- Enable review actions with Sites → Secrets → `PHYCOLENS_MODERATOR_KEY` (self-generated, free), then redeploy. Every variable the app reads is documented in [`docs/keys.md`](docs/keys.md).

---

## Architecture

- Next.js 16.4.5 App Router + TypeScript + Tailwind CSS 4
- MapLibre GL JS 5 (globe projection, terrain, raster imagery, custom layers)
- Cloudflare Workers via `@opennextjs/cloudflare`, D1 for persistence
- Local development fallback: SQLite through `node:sqlite` (auto-detected when no Cloudflare context exists)
- Schema and seed are created lazily and idempotently on first request (`lib/db.ts`), so a fresh D1 database is usable immediately.

Tables: `sites` (current payload + indexed columns), `revisions` (full snapshots, unique per site/rev), `ratings`, `moderation_log`, `meta`.

API routes: `/api/sites` (GET/POST), `/api/sites/[slug]` (GET/PATCH), `/api/sites/[slug]/history`, `/api/sites/[slug]/revert`, `/api/sites/[slug]/rate`, `/api/assess`, `/api/environment`, `/api/moderation`, and `/api/dem/[z]/[x]/[y]` — a cache-friendly proxy for the AWS terrarium elevation tiles, which are served without a CORS header and therefore cannot be read by MapLibre directly.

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

**Real, measured or directly aggregated:** GBIF/OBIS record counts, coordinate clusters, dataset counts, year ranges, OBIS salinity/temperature observations, Open-Meteo conditions, terrain elevation, day length (astronomical).

**Editorial:** the seven extreme-habitat entries. Each has a citation for the habitat chemistry and a note about how its coordinates and salinity were derived. Lake Natron, Great Salt Lake's north arm, Guerrero Negro, Mushroom Spring, McMurdo meltwater ponds, Lake Vanda and the Dead Sea seeps.

**Model-inferred:** the /10 rating, its subscores, candidate genus ranking, extremophile-ecology prior, sampling-gap term, confidence scores, accessibility heuristic, nutrient proxy, and the risk rules (rules are deterministic but are general engineering guidance, not a site inspection).

---

## What needs a paid key, and what is not built

Needs a key, and not wired:
- Photographic ground-level imagery — hook only, see `lib/ground-imagery.ts`. Mapillary offers a free developer token; Street View and KartaView do not.
- High-resolution commercial satellite imagery (Maxar and friends) — the base layer uses Esri World Imagery's public tile service under its attribution terms.
- Any LLM narrative — optional, off by default, and paid (there is no free API tier for the models it targets).

Known limitations:
- The harvester takes up to 300 records per taxon per source, not the full archive. Clusters show where records exist, not a complete census.
- Nutrients and accessibility are proxies, as stated on the score.
- Season length is astronomical day length only; ice cover, stratification and turbidity are not modelled.
- The first-person camera is a terrain-following pitch/zoom approximation, not a true eyepoint with collision or occlusion. The keyless DEM is capped at tile zoom 10 (about 150 m per pixel) and is proxied through this app, so relief is smooth and the first few seconds of a drop-in can show rectangular gaps while elevation tiles stream; a settle-on-idle repaint helps them fill, but it is not a guarantee.
- The finder snaps a typed coordinate to a documented site if one is within 3 km; beyond that it uses only nearby occurrence evidence and live conditions.
- Rate limiting is in-memory per Worker isolate, so it is best-effort, not distributed.
- No accounts: editor identity is self-declared, with moderation and revision history as the accountability layer.
- Not built yet: photo upload (URLs only), email notifications on edits, watchlists, a per-genus species-level key, and offline map caching.

---

## Credits

Occurrence data © GBIF contributors and OBIS, under each dataset's licence. Weather and marine data from Open-Meteo (CC BY 4.0). Imagery © Esri, Maxar, Earthstar Geographics. Elevation from AWS Terrain Tiles (Mapzen/NASA/USGS). Built with MapLibre GL JS.
