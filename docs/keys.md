# Keys and environment variables

Every environment variable this app reads, what it unlocks, and what happens without it. The short version: **the map, the ground view, the live weather, the data and every score need no keys at all.** A moderator key is self-generated. Groq and the street-photo providers are optional and each has a template or a fallback.

**TL;DR:** set `PHYCOLENS_MODERATOR_KEY` (`openssl rand -hex 32`) to action the review queue, and `GROQ_API_KEY` to let Groq write the readouts and review community edits. Neither costs anything to start, and neither can change a score. The review rules and fallback are in [edit-review.md](edit-review.md).

Set server variables in **Sites → Secrets** (they are injected into the Worker at deploy time, never sent to the browser), then redeploy.

## Server variables

| Variable | What it unlocks | Required? | Free? | Create it at | If it is missing |
| --- | --- | --- | --- | --- | --- |
| `PHYCOLENS_MODERATOR_KEY` | Approve a site (which clears its "pending review" flag), hide or unhide a site, and hide a revision. The web UI uses approve/hide/unhide site and hide revision; unhide-revision and keyed edits that skip the queue exist only in the API. | Optional — but without it nobody can action the queue | **Yes.** You generate it yourself; there is no signup and no card. `openssl rand -hex 32` | No vendor URL. Sites → Secrets → add the variable with that value. | Review actions are disabled and their buttons greyed out. Everything else still works: edits save immediately and are marked **pending review** on the site and in `/moderation`. No request returns 503 at a reader. |
| `GROQ_API_KEY` (or `GROQ`; this project's saved key is named `phycolens`, and that name works too) | Two server-only jobs. (1) Writes the short readout on a clicked point, the plain-words methodology note and the species field notes. (2) Reviews a community edit against seven fixed rules and returns accept, decline or hold with a reason per rule. It never changes a score, a weight or the evidence. | Optional | **Yes**, free tier | https://console.groq.com/keys | Every readout uses its deterministic template text, and every community edit is held for a person with the reason shown in `/moderation`. The app works with no key. |
| `GROQ_MODEL` | Overrides the Groq model name for both jobs. The default is set once, in `config/edit-review.mjs` (`openai/gpt-oss-20b`), and `lib/groq.ts` reads it from there. | Optional | Free to set | n/a | The default model is used. |
| `PHYCOLENS_GROQ_BASE` | Overrides the Groq API base URL. Only useful for a mock in tests. | Optional | Free to set | n/a | `https://api.groq.com/openai/v1` is used. |
| `MAPILLARY_TOKEN` | Offers a real street-level photo at the standing point when Mapillary has one within 500 m. Must be a client token; a client secret is rejected and skipped. KartaView runs first and needs no key. | Optional | **Yes**, free developer token | https://www.mapillary.com/dashboard/developers | KartaView still answers; without a photo from any provider the ground view stays terrain and imagery tiles and the panel names the distance searched. |
| `GOOGLE_STREETVIEW_KEY` (or `GOOGLE_MAPS_API_KEY` / `STREETVIEW_API_KEY`) | Offers a Google Street View still at the standing point. The image is proxied through `/api/streetimagery/photo`, so the key never reaches the browser. | Optional | **No.** Google Maps Platform bills per request after its credit. | https://console.cloud.google.com/google/maps-apis | Same fallback as Mapillary: the tile ground view, with a clear note. |
| `PHYCOLENS_DB` | Local development only. Set to `local` to force the SQLite driver even when a Cloudflare context exists. | No — development only | Yes | n/a | The app uses the D1 binding when one exists, otherwise SQLite. |
| `PHYCOLENS_SQLITE_PATH` | Local development only. Path for the SQLite file (default `.local-data/phycolens.db`). | No — development only | Yes | n/a | Default path is used. |

The Worker also receives platform bindings (`DB`, `ASSETS`, the incremental cache bucket, realtime/DO bindings). Those are created by Sites, are not keys, and need no action.

## Services the app already uses without a key

| Service | Used for | Key needed? | Notes |
| --- | --- | --- | --- |
| Open-Meteo forecast, marine and flood APIs | Air temperature, wind, UV, SST, waves, day length, river discharge | No | CC BY 4.0 attribution shown in the UI. Cached 5 minutes server-side. |
| GBIF occurrence API | Occurrence records per genus | No | Public API, attribution shown. |
| OBIS occurrence API | Marine records and in-situ salinity/temperature | No | Public API, attribution shown. |
| Esri World Imagery | Satellite base layer | No | Public tile endpoint with attribution. Check Esri's terms before commercial or high-volume use. |
| AWS Terrain Tiles (Mapzen/NASA/USGS) | Elevation for 3D terrain and the ground view | No | Fetched through `/api/dem/[z]/[x]/[y]` because the bucket sends no CORS header. |
| KartaView photo and coverage APIs | Street-level archive photos near a point | No | Keyless public API. Distance is recomputed from the photo coordinates; the provider's own distance field is not trusted. |
| MapLibre GL JS, Cloudflare Sites + D1 | Rendering, hosting, database | No | Managed by the platform. |

## Where each variable goes

- **Project secrets (Freebuff Settings → Project settings → Secrets):** reach the build and the local `.env.local`. Good for `GROQ_API_KEY` while developing here.
- **Sites → Secrets:** reach the deployed Worker. Set the same values there before a deploy, or the deployed site writes template text and offers no street photo.
- `.env.local` is written by Freebuff from project secrets. Never commit it; it is already in `.gitignore`.

The deploy does not include any `.env` file, and no key is ever sent to the browser.

## What is deliberately not suggested

Paid satellite imagery (Maxar), paid geocoding and paid weather plans. None of them is needed for the map, the ground view, the score, the confidence breakdown, the history or the live conditions. Google Street View is supported but is the one provider that bills after its credit, so it is off unless a key is set.
