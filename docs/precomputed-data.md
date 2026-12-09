# Precomputed habitat data

The deployed site answers habitat questions from static files in
`public/precomputed/` before it does any live work. One file per box, plus a
manifest, plus a run log:

```
public/precomputed/index.json     which boxes exist, when they were built, what each holds
public/precomputed/<box>.json     one box: GBIF counts, USGS values, Sentinel-2 indices, timestamps
public/precomputed/status.json    per-box result of the most recent precompute run
public/precomputed/README.md      the same instructions, next to the data
```

A precomputed answer costs one file read. A live answer costs three upstream
services plus five Sentinel-2 COG windows (hundreds of HTTP range requests).
That difference is the whole reason this exists: the deployment has daily
request and CPU caps, and per-visitor COG reads do not fit inside them.

## Endpoints that serve precomputed data

| Endpoint | Served from a box when | Falls back to live when |
|---|---|---|
| `GET /api/habitat-evidence` | the point falls inside a precomputed box | `?fresh=1`, or `bbox`/`from`/`to`/`maxCloud`/`radiusKm`/`maxRecords` is present |
| `GET /api/occurrences` | at least 85 % of the searched bbox is inside a box | `?fresh=1`, or `yearFrom`/`yearTo`/`maxRecords` is present |
| `GET /api/water` | the point falls inside a box | `?fresh=1`, or `radiusKm` is present |
| `GET /api/sentinel` | at least 85 % of the searched bbox is inside a box | `?fresh=1`, or `from`/`to`/`maxCloud` is present |

Every response states its mode (`"live"` or `"precomputed"`), the build or fetch
time, each source's fetch time, and whether the answer is stale. Precomputed
responses also say what they do not carry — the occurrence endpoint returns
counts and per-taxon totals, not records, and the Sentinel endpoint has no STAC
search parameters — instead of looking complete.

On Cloudflare the boxes are read through the OpenNext ASSETS binding, because a
worker has no `public/` directory to open; under `next dev`/`next start` they are
read from disk. Both paths are cached in memory for 60 s (manifest) and 5 min
(box files).

## Commands

```bash
npm install                                  # once

# Refresh only what is outside the cadence (the command to schedule):
node scripts/refresh-precomputed.mjs

# See the plan without running anything:
node scripts/refresh-precomputed.mjs --dry-run

# Rebuild every known box:
node scripts/refresh-precomputed.mjs --all

# One box, one specific set:
node scripts/precompute-regions.mjs --only mendota,baltic
```

npm aliases: `npm run refresh:precomputed`, `npm run precompute`.

## Refresh cadence

- **Recommended: daily.** `refresh-precomputed.mjs` treats a box older than 24 h
  as due (`--max-age-hours`).
- Scene age is **reported, not used as a rebuild trigger**: when the newest
  available scene in a box is already older than 10 days, rebuilding right away
  would find the same scene. The refresh command lists those boxes, the API marks
  their optical answer stale, and the next successful rebuild picks up a newer
  acquisition when one appears.
- **Minimum: weekly.** Sentinel-2 summaries are stale once the scene is more than
  **10 days** old; the API labels them `freshness.stale: true` and says why, and
  `Cache-Control` drops from an hour of shared caching to a minute.
- GBIF changes slowly, so the occurrence layer tolerates a week comfortably.

## Scheduling it

A cron entry on any machine with the repo and network access:

```cron
17 5 * * * cd /srv/phycolens && /usr/bin/node scripts/refresh-precomputed.mjs >> /var/log/phycolens-precompute.log 2>&1
```

Or a GitHub Actions job on the default branch:

```yaml
name: refresh-precomputed
on:
  schedule: [{ cron: "17 5 * * *" }]
  workflow_dispatch:
jobs:
  refresh:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - run: node scripts/refresh-precomputed.mjs
      - run: |
          git config user.name "phycolens-bot"
          git config user.email "bot@users.noreply.github.com"
          git add public/precomputed
          git diff --cached --quiet || git commit -m "Refresh precomputed habitat data"
          git push
```

Either way, the commit of `public/precomputed/` is what actually updates the
served answers.

## When a source is down

`precompute-regions.mjs` never writes a failure into a box. If GBIF, USGS or
Sentinel-2 fails for a box that already has a file:

1. the previous file is left untouched,
2. the manifest entry gains `stale: true`, a `staleReason` and
   `lastAttempt: { ok: false, error }`,
3. `status.json` records the attempt,
4. the API keeps serving that box and marks it stale in the response,
5. the next run retries it automatically, because a failed `lastAttempt` is one
   of the staleness conditions.

A box with no previous file and a failed first build has no manifest entry with a
URL, so nothing is served for it — the route falls through to the live path.

## Cost per refresh

About 10 GBIF queries and 2 USGS queries per box, plus roughly 5 COG windows per
box (hundreds of range requests, never a full scene). `precompute-regions.mjs`
waits 1.5 s between boxes and retries a GBIF `rate_limited` answer once after 20 s,
so a ten-box run does not turn into a 429 storm. A full cold run is about a
minute; a single warm box is a few seconds.
