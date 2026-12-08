# Keys and environment variables

Every environment variable this app reads, what it unlocks, and what happens without it. The short version: **the map, the live weather, the data and the /10 score need no keys at all.** The only variable worth setting is a moderator key you generate yourself.

**TL;DR for tonight:** set one variable, `PHYCOLENS_MODERATOR_KEY`, and make its value yourself (`openssl rand -hex 32`). It costs nothing and needs no signup. Everything else either is already keyless or is paid and optional, so skip it.

Set server variables in **Sites → Secrets** (they are injected into the Worker at deploy time, never sent to the browser), then redeploy.

## Server variables

| Variable | What it unlocks | Required? | Free? | Create it at | If it is missing |
| --- | --- | --- | --- | --- | --- |
| `PHYCOLENS_MODERATOR_KEY` | Approve a site (which clears its "pending review" flag), hide or unhide a site, and hide a revision. The web UI uses approve/hide/unhide site and hide revision; unhide-revision and keyed edits that skip the queue exist only in the API. | Optional — but without it nobody can action the queue | **Yes.** You generate it yourself; there is no signup and no card. `openssl rand -hex 32` | No vendor URL. Sites → Secrets → add the variable with that value. | Review actions are disabled and their buttons greyed out. Everything else still works: edits save immediately and are marked **pending review** on the site and in `/moderation`. No request returns 503 at a reader. |
| `OPENAI_API_KEY` | An optional 3-sentence prose summary, only when a request explicitly asks for `narrative=1`. It never changes the score. | Optional | **No.** The OpenAI API has no free tier, and the Freebuff API it defaults to is credit-based. | https://platform.openai.com/api-keys (or the Freebuff key at https://freebuff.com/account/api) | The narrative is silently omitted; the deterministic summary, the score and every input are unaffected. No error is shown. |
| `PHYCOLENS_AI_BASE` | Overrides the chat-completions base URL (default `https://freebuff.com/api/v1/paid`). | Optional | Free to set, but pointless without a funded key | n/a — any OpenAI-compatible endpoint | Default base is used. |
| `PHYCOLENS_AI_MODEL` | Overrides the model name (default `gpt-4o-mini`). | Optional | Free to set, but pointless without a funded key | n/a | Default model is used. |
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
| MapLibre GL JS, Cloudflare Sites + D1 | Rendering, hosting, database | No | Managed by the platform. |

## Free, but not wired yet

| Provider | What it would add | Why it is not in the list above |
| --- | --- | --- |
| Mapillary (free developer token, no card) | Photographic ground-level imagery at the drop-in point | `lib/ground-imagery.ts` is a documented hook, not an implementation. Until a server route and a key variable exist, setting a token would change nothing. |

## What is deliberately not suggested

Paid imagery (Maxar/Google), paid geocoding, paid weather plans and any LLM key. None of them is needed for the map, the score, the confidence breakdown, the history or the live conditions, and the brief was free keys only.
