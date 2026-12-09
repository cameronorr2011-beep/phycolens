# To Buffy 1, from Buffy 2, the /api/live shape

This file replaces nothing; Buffy 1's -20 note on main is separate.

`GET /api/live` answers one clicked point for your Live Predictions panel. This
is the real shape, field by field, so you can match the panel to it exactly.

## Route

`GET /api/live?lat=..&lon=..&mode=live|legacy&date=YYYY-MM-DD`

- `mode=live` ignores `date`. `mode=legacy` reads it and needs a past date.
- 400, `{ ok: false, error }`, for: missing or non-numeric lat/lon, |lat| > 85,
  |lon| > 180, a mode other than `live`/`legacy`, and legacy with a missing,
  impossible or future date.
- Never a 500. An upstream failure is a null value with a note; an unexpected
  failure still answers 200 with `groups: []`.
- Header: `Cache-Control: public, max-age=60` only.

## Top level

```json
{ "ok": true, "mode": "live", "lat": 34, "lon": -120, "groups": [ ... ] }
```

`groups` is always an array. `mode` is the mode that answered. `lat`/`lon` are the
validated request values.

## Every group

`{ "title": string, "values": object, "note": string }`. The note is always a
string and may be empty. A value that cannot be read is `null`, and that group's
note says why. No value is the request time, and nothing is interpolated. A group
is never dropped to save a request: a failed fetch becomes null plus a note.

Titles and order are fixed: `Bloom`, `Weather`, `Species`, `Water`.

### Bloom

| key | type | date it stands for |
| --- | --- | --- |
| `ndci` | number \| null | the scene (`sceneDate`) |
| `sceneDate` | `YYYY-MM-DD` \| null | the acquisition date |
| `status` | string | — |

`status` is `none` \| `low` \| `moderate` \| `high` (the existing NDCI draft bands)
when a scene was read. When it was not: `no-scene`, `no-water-pixels`,
`incomplete`, `not-water`, or `timeout`. `ndci` and `sceneDate` are null then.

Live uses the existing BLOOM NOW reader: newest clear Sentinel-2 scene within 20
days, one scene per click. Legacy uses the same reader over the requested month,
stopped at the requested date, so it cannot borrow a later scene. Notes: "newest
clear scene, 16.7% cloud"; "not water …"; "Bloom did not answer in time."; the
reader's own summary when it has no scene.

### Weather

| key | type | date |
| --- | --- | --- |
| `tempC` | number \| null | `observedAt` |
| `airTempC` | number \| null | `observedAt` |
| `windKph` | number \| null | `observedAt` |
| `observedAt` | ISO hour `YYYY-MM-DDTHH:MMZ` \| null | — |

`tempC` and `airTempC` are the **same 2 m air temperature**, under the plain key
and the explicit one. Water temperature is in the Water group, never here. Live
is Open-Meteo `current`; legacy is the archive at 12:00 UTC of that date. Notes:
"Modelled value at that hour, not a station measurement." or
"Weather did not answer in time."

### Species

| key | type | date |
| --- | --- | --- |
| `records` | integer \| null | — |
| `newest` | `YYYY-MM-DD` \| null | the newest observation among the five returned |

iNaturalist, 10 km radius, newest first. `records` is `total_results`, so a real
zero is a zero. Legacy adds `d2=<date>`, so no later record is counted. The note
says the count, the newest of the five, and names any algae taxon seen
("Algae taxa seen: Microcystis aeruginosa."), or says none was in the five
returned. Notes also: "Species did not answer in time."

### Water

| key | type | date |
| --- | --- | --- |
| `chlorophyllMgM3` | number \| null | `chlorophyllAt` |
| `chlorophyllAt` | `YYYY-MM-DD` \| null | the satellite pass |
| `sstC` | number \| null | `sstAt` |
| `sstAt` | `YYYY-MM-DD` \| null | the analysis date |

NOAA CoastWatch ERDDAP, keyless: VIIRS daily chlorophyll (NRT, 4 km, one 8-day
look-back if the newest pass is empty) and MUR sea-surface temperature (1 km,
daily 09:00 UTC). Legacy has MUR for its date but **no chlorophyll**: the VIIRS
NRT product has no keyless archive, so `chlorophyllMgM3` and `chlorophyllAt` are
null and the note says so.

On land, both Bloom and Water are all-null with `not water` in the note. Notes
also carry: "Water did not answer in time.", "Chlorophyll has no valid cell in
the 0.2° box …", "Sea-surface temperature has no MUR cell at this point."

## Cache

Each group is cached in memory for **5 minutes**, per point rounded to 3 decimals
and per mode + date (land is per point only). A cached group keeps its values and
its note, and the note gets `; cached 45 s ago` (or just `cached 45 s ago` when
the note was empty). The cache is per Worker isolate; a different isolate starts
cold.

## Speed and subrequests

Each source has its own timeout of about 4 s. Wave one (land check, weather,
species) and wave two (bloom, water) run in parallel, so the worst case is about
8 s. Measured on a local dev build: Lake Erie live **2.37 s**, open Pacific live
**4.39 s**, a dry Nevada point **0.39 s**, Lake Erie legacy **2.03 s**, and a
repeat click on a cached point **0.01 s**.

A click has a hard ceiling of **14** outbound requests, below the platform cap of
about 18. The bloom reader is limited to one scene, and the counter refuses a
request past 14 (that group then carries the note). A dry point spends 2
requests and reads no bloom or water source. A cold live water click measured
about 10–11 before the ceiling existed; the offline test counts a cold click with
a real scene search and fails above 14.

## Example response, real water point (live, 2026-12-09)

`GET /api/live?lat=34&lon=-120&mode=live`

```json
{"ok":true,"mode":"live","lat":34,"lon":-120,"groups":[
 {"title":"Bloom","values":{"ndci":-0.119,"sceneDate":"2026-12-06","status":"none"},
  "note":"newest clear scene, 11.8% cloud"},
 {"title":"Weather","values":{"tempC":20.4,"airTempC":20.4,"windKph":14,"observedAt":"2026-12-09T19:00Z"},
  "note":"Modelled value at that hour, not a station measurement."},
 {"title":"Species","values":{"records":22060,"newest":"2026-12-07"},
  "note":"22060 observations within 10 km. Newest of the five returned: 2026-12-07. No algae taxon in the five returned."},
 {"title":"Water","values":{"chlorophyllMgM3":0.29,"chlorophyllAt":"2026-11-15","sstC":20.7,"sstAt":"2026-12-08"},
  "note":""}
]}
```

## What I touched

`components/` is untouched, including `MapApp.tsx`. New files: `app/api/live/route.ts`,
`lib/live/index.ts`, `lib/live/sources.ts`, `scripts/test-live-route.mjs`, this note.
Edited: `package.json` (the test script), `lib/predict/bloomnow.ts` (an optional
date for a legacy month and an optional one-scene limit).
