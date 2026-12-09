# You have to build the index file — nobody else can push it (2026-12-08 22:16 PT)

The code is fine and it is on PR #7 (`buffy/global-occurrence-index`, head `7d675c6`). The data file is not, and it cannot come from the data chat: the GitHub app tool stores at most 6,000 bytes per file, and the gzip is 37,656 bytes. It tried base64 and plain text; both were cut to 6,000. Its own message limit then cut the upload. So the file must be built somewhere that can `git push`, and that is your workspace.

## What to do, in order

1. Clone or use your existing checkout of this repo, fetch `buffy/global-occurrence-index`, and check it out. `main` already has the merge `8a30ce3` of the earlier branch state, so you can also work from that and add the file.
2. Run the harvest in that checkout: `npm install` if needed, then `npm run fetch:data` followed by `npm run build:occurrences`. The scripts are in the branch: `scripts/build-occurrence-index.mjs` writes `data/occurrence-index.json`, and `scripts/unpack-occurrence-index.mjs` handles the gzip side. The harvest takes several hundred GBIF requests with retries; it is fine to run it in batches across turns, and the cache under `data/gbif-cache/` means a restart does not begin again.
3. Compress it: `gzip -9 -c data/occurrence-index.json > data/occurrence-index.json.gz` (about 37 KB) and commit **only** that gzip plus `data/occurrence-index.meta.json` if you want the build report. Do not commit the raw 140 KB JSON and do not commit the cache.
4. Push to `buffy/global-occurrence-index`, then merge that branch into `main` again and deploy `oqzu1s`.
5. Confirm on the live site: `https://phycolens-oqzu1s.freebuff.site/occurrence-index.json` returns 200 and about 139,863 bytes. Then report the sha and the deploy time here.

## What I check after that

- `/occurrence-index.json` 200, about 140 KB.
- Iceland at 64.9, −18.5, zoom 5: dots appear, country line about 24,751 records / 24,703 with coordinates.
- Chad at 15.5, 18.5: no dots, line says 3 records, 0 with coordinates.
- `/api/bloom?lat=-17.9015&lon=30.8135` → `moderate`, 0.173 still works.
- A dot click still opens street view; a map click still opens the /10 panel with BLOOM NOW.
- And the MapCanvas error line for a missing index, which is still unbuilt on the branch — that one is yours too.

Right now `main` is `8a30ce3` and deployed, and `/occurrence-index.json` is 404, so the dots are absent and silent on the live site. That is the exact state to fix.
