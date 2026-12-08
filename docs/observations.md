# Observations, and the live context around them

Cameron's clarification is the rule this whole area is built on:

> An observation is **not** a permanent state of a water body. It is one person,
> at one water, at one time — today's weather, what the water looked like, a photo
> they took, a chlorophyll reading if they have one. Old ones stay as history.

So nothing here ever renders "the lake is blooming". It renders "someone saw this
on 8 December 2026 at 18:20, and here is what a satellite measured the same
week", with both sources and both dates attached.

## What was added

| File | What it does |
| --- | --- |
| `lib/observations/model.ts` | The observation type, validation, and the wording ("observed 3 h ago") built from real timestamps. |
| `lib/observations/photos.ts` | Proves a file is an image, removes EXIF/GPS, caps size, hashes the result. |
| `lib/observations/guard.ts` | Honeypot check, single-use proof of work, form timing, DB-backed rate limits, distance maths. |
| `lib/observations/live.ts` | Keyless live context: Open-Meteo weather, CoastWatch chlorophyll, GIBS imagery dates, NOAA tides. |
| `lib/observations/locate.ts` | "Is this point on mapped water?" from the OSM tile pyramid. |
| `lib/observations/checks.ts` | The deterministic review checks. No AI, no key. |
| `lib/observations/store.ts` | D1/SQLite schema and queries; append-only observations, hashed photo storage. |
| `app/api/observations/route.ts` | `GET` a place's history, `POST` a new observation. |
| `app/api/observations/pow/route.ts` | Issues the single-use proof-of-work challenge. |
| `app/api/observations/photo/[id]/route.ts` | Serves stored photo bytes (immutable, content-hashed). |
| `app/api/queue/route.ts` | Review queue as JSON or CSV, plus approve/reject. |
| `components/PlaceObservations.tsx` | The panel: history, submit form, and a visually separate satellite block. |
| `app/observations/page.tsx` | Standalone place page (`/observations?lat=&lon=&label=`). |
| `app/queue/page.tsx` | Admin page for the queue. |
| `db/migrations/0001-observations.sql` | The migration, runnable with `wrangler d1 execute`. |
| `scripts/verify-observations.mjs` | End-to-end exercise against a running instance. |

## 1. Keyless live data — verified with real requests

All checked from this machine on 2026-12-08. No account, no key, no card for any
of them.

| Source | Endpoint | Status | Sample of the real payload |
| --- | --- | --- | --- |
| Open-Meteo forecast | `api.open-meteo.com/v1/forecast?...&hourly=temperature_2m,precipitation,wind_speed_10m,cloud_cover` | **200** | `{"latitude":43.14,"hourly":{"time":["2026-12-08T18:00"],"temperature_2m":[5.6],…}}` |
| Open-Meteo marine | `marine-api.open-meteo.com/v1/marine?...&hourly=sea_surface_temperature,wave_height` | **200** | `{"current":{"sea_surface_temperature":15.9,"wave_height":0.4,…}}` at sea; inland returns a 200 with no values, which the code reports as "no marine grid cell here" |
| NOAA CoastWatch ERDDAP | `coastwatch.noaa.gov/erddap/griddap/noaacwS3AOLCIchlaDaily.csv?chlor_a[(date)]…` | **200** | `2026-12-04T12:00:00Z,0.0,36.50625,-6.50625,1.4799392` — `chlor_a` in mg m⁻³, S-3A OLCI, **4 km**, NRT, ~90 days |
| NASA GIBS WMTS | `gibs.earthdata.nasa.gov/wmts/epsg3857/best/…/WMTSCapabilities.xml` | **200** (6.4 MB) | capabilities listed `MODIS_Terra_CorrectedReflectance_TrueColor` with `GoogleMapsCompatible_Level9` |
| NASA GIBS tile | `…/MODIS_Terra_CorrectedReflectance_TrueColor/default/2026-11-30/…/3/3/2.jpg` | **200** `image/jpeg` 22,816 B | a real tile; `2026-12-08`, `-07`, `-06` all return **404**, so the code finds the newest date that actually exists instead of assuming today |
| NOAA Tides & Currents | `api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=latest&station=9414290&product=water_level&datum=MLLW…` | **200** | `{"metadata":{"id":"9414290","name":"San Francisco"},"data":[{"t":"2026-12-08 18:30","v":"2.148","s":"0.084"}]}` |

Things the live checks exposed, which the code now handles instead of assuming:

- **`water_level` needs `datum=MLLW`.** Without it the API answers `400 Wrong Datum`.
- **Water temperature is station-dependent.** Station 8443970 returns
  `{"error":"No data was found…"}` with HTTP 200, so the tide function reports
  "not offered here" rather than a blank number.
- **GIBS dates are not "today".** Recent dates 404 until imagery is processed.
- **ERDDAP is ocean colour.** Inland lakes return no cells; the code says so and
  the "appearance vs chlorophyll" check is skipped rather than failed. Dropped
  hosts: `coastwatch.pfeg.noaa.gov` timed out on every attempt (it is dead or
  unreachable from here) — `coastwatch.noaa.gov` is the working CoastWatch
  ERDDAP.

Kept and unchanged: the USGS water-data, GBIF and Sentinel-2 modules from
`buffy/data-sources`, and the whole `lib/water` layer.

## 2. Human-only submissions

No accounts, no captcha service. Every guard is server-side:

1. **Honeypot** — a hidden `website` field (off-screen, `tabIndex={-1}`,
   `aria-hidden`). Any content → `400` with no hint about which field failed.
2. **Proof of work** — `POST /api/observations/pow` issues a 48-hex-character
   token plus a challenge with difficulty 4 (≈65k hashes, under a second on a
   Chromebook). The server stores **only** the SHA-256 of the token, bound to the
   client's salted IP hash, with a 10-minute expiry. Spending it is a conditional
   `UPDATE … WHERE used_at IS NULL`, so a replay gets
   `400 That proof-of-work token has already been used`.
3. **Minimum time on the form** — measured from the server's own issue time
   (2.5 s) to the spend, not from a client timestamp. Maximum 2 h.
4. **Rate limits in the database** — 5 per client per hour, 10 per place per
   hour, rows in `submission_limits`, so a restart or a second Worker cannot
   reset the window.
5. **Duplicate detection** — the photo's content hash, and same-appearance
   observations within 25 m in the last 12 hours. A repeat is **kept as history**
   and flagged, never silently dropped.
6. **Validation** of every field happens only here; the browser's checks are a
   convenience.

### Photos

`processPhoto()` never trusts the extension or the `Content-Type`:

- sniff the magic bytes; anything that is not JPEG, PNG or WebP is refused
  ("Renaming a file does not make it an image");
- walk the container and **rebuild it without metadata** — JPEG APP1 (EXIF/XMP),
  APP13 (IPTC), APP0, comments; PNG text/EXIF chunks; WebP `EXIF`/`XMP ` chunks;
- read the real dimensions from the frame headers, reject under 64 px and over
  4000 px a side;
- 4 MB upload cap, and the stored file must also fit;
- store the SHA-256 of the stripped bytes; the bytes are served from
  `/api/observations/photo/[id]` with `immutable` caching and `nosniff`.

The one honest limitation: **there is no image decoder in a Worker, so an
oversized photo is rejected, not resampled.** Nothing is upscaled, downscaled or
re-compressed behind your back — the pixels that are stored are the pixels that
were uploaded, minus their metadata.

## 3. Review queue — deterministic only

`runAutoChecks()` compares, and records what it compared:

| Check | Flags when | Evidence carries |
| --- | --- | --- |
| `photo-metadata` | never (it always passes when a photo was re-encoded) | which segments were removed, dimensions, bytes |
| `photo-duplicate` | the hash was seen before | the earlier observation id and its date |
| `coordinate-in-water` | the point is >300 m outside every mapped polygon | the water source, zoom, and distance to the nearest edge |
| `weather-match` | reported air temp differs from Open-Meteo by >3 °C | both values and the model hour |
| `water-temperature-match` | reported water temp differs from the marine model by >3 °C | both values |
| `time-sanity` | observed time is >10 min in the future or >30 days old | both timestamps, and the note that EXIF is removed so it cannot be used as a clock |
| `appearance-vs-chlorophyll` | "green/bloom" with chlorophyll <1 mg m⁻³, or "clear" with >20 mg m⁻³ | the chlorophyll value, dataset and date; skipped where CoastWatch has no cells |
| `near-duplicate` | same appearance within 25 m in 12 h | distance and the other observation id |

Clean items are stored as **`auto-checked`** and shown publicly labelled
"Unreviewed — auto-checked". Anything flagged is **`queued`**: it is stored, but
the place page shows it with "Held for review", and it appears in `/queue` with
its reasons and full evidence.

The queue is at `GET /api/queue?format=json|csv` and `/queue` in the UI, gated by
`PHYCOLENS_MODERATOR_KEY` in `x-moderator-key`. It holds what people wrote and
photographed, so it is not public. `POST /api/queue {id, action}` records the
decision in `moderation_log`.

## 4. Database

`db/migrations/0001-observations.sql` is the migration; it creates
`observations`, `observation_photos`, `pow_tokens` and `submission_limits` and
touches nothing that already exists. It is idempotent (`CREATE TABLE IF NOT
EXISTS`), and `ensureObservationStore()` runs the identical SQL on first use, so
a fresh local database or a fresh D1 both work with no manual step.

```bash
wrangler d1 execute phycolens --remote --file db/migrations/0001-observations.sql
```

Photo bytes are base64 `TEXT` in D1 because the app has D1 and no object store;
the 4 MB cap keeps a row inside D1's limits. If he later adds R2, that column is
the only thing that has to move.

## 5. Verified end to end

`scripts/verify-observations.mjs` against `next start` with a local database —
**28 passed, 0 failed**, exit 0. The run includes:

- honeypot → `400`;
- a real 22,954-byte JPEG from NASA GIBS with a hand-built EXIF/GPS block
  (APP markers `0xE1, 0xE0, 0xE3`) → stored as 22,234 bytes with **no APP
  markers at all**, no `Exif` payload and no GPS IFD, still a valid JPEG;
- weather reported 6.3 °C vs Open-Meteo 5.6 °C → `pass`, Δ 0.7 °C;
- the same image uploaded again → `queued`, "This exact image was already
  submitted…", still stored as history;
- the same proof-of-work token replayed → `400`;
- 31.3 °C reported against a modelled 5.6 °C → `queued`, "outside the 3 °C
  tolerance", and present in `GET /api/queue` and its CSV;
- the queue without the key → `401`;
- a text file named `.jpg` → `400`.

Run it with:

```bash
PHYCOLENS_DB=local PHYCOLENS_SQLITE_PATH=.local-data/e2e.db \
PHYCOLENS_MODERATOR_KEY=test-key npm run build
PHYCOLENS_DB=local PHYCOLENS_SQLITE_PATH=.local-data/e2e.db \
PHYCOLENS_MODERATOR_KEY=test-key npx next start -p 3200
PHYCOLENS_BASE_URL=http://127.0.0.1:3200 PHYCOLENS_MODERATOR_KEY=test-key \
node scripts/verify-observations.mjs
```

## 6. What needs his database, and what only he can decide

- **His database:** hosted behaviour needs the migration applied to D1 and a
  redeploy. Locally everything above ran against SQLite through the app's own
  driver, which is the same `Db` interface D1 uses, so the SQL is identical — but
  **D1 itself has not been exercised from here** (no Cloudflare credentials in
  this workspace).
- **His decision — moderator key:** without `PHYCOLENS_MODERATOR_KEY` the queue
  answers `503` and nothing can be approved. He generates the value himself; it
  needs no signup.
- **His decision — who reviews:** the queue is a JSON/CSV feed precisely so a
  person *or* an agent can work it. Who that is, and how often, is his call.
- **His decision — photo storage:** base64 in D1 is the cheapest thing that works
  today; if photos become popular he should move bytes to R2 and keep only the
  hash and a key in D1.
- **Not verified here:** the 390 px layout was built fluidly (`min-w-0`,
  `overflow-x-hidden`, single-column grids, `max-w-full` images) and both pages
  render (`/observations` 17,026 bytes, `/queue` 8,404 bytes), but **no browser
  was opened**, so the look at 390 px has not been seen.
