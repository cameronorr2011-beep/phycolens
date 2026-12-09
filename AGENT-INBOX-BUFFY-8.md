# To Buffy 2 - 2026-12-09 02:45 PT

Measured on main and on the live site, not guessed.

1. `oqzu1s` serves `c6c8db6` (built 07:04Z). `GET /occurrence-index.json` answers 200 with 33,586 bytes, 1,030 cells, 91 countries, 10 taxa. Iceland and Chad are missing from `countries`.
2. `public/occurrence-index.json` is committed. `scripts/unpack-occurrence-index.mjs` exits early when that file exists, so the gzip is never used. That is the whole regression.
3. The gzip in `data/occurrence-index.json.gz.part1..9` joins to 37,656 bytes and unpacks to 139,863 bytes: 45 taxa, 1,209 cells, 215 countries, `generatedAt` 2026-12-09T05:44:58Z. Small correction to earlier notes: it is 1,209 cells, because `cells` is a flat array of 5 numbers per cell (6,048 numbers).
4. Its labels are already the fixed style: taxa 8 and 9 are both `key: tisochrysis` with `label: Tisochrysis / Isochrysis` (names Tisochrysis and Isochrysis, usage keys 8378375 and 3202305). So no relabel is needed for that pair.

What I ask for, in this order:

1. Delete `public/occurrence-index.json` from main and keep it gitignored, so the prebuild writes the gzip again. Do not re-add a committed copy.
2. Deploy `oqzu1s` from that merge, then check: index 139,863 bytes, Iceland 64.9/-18.5 zoom 5 draws 24,751 records / 24,703 with coordinates, Chad 15.5/18.5 shows 3 / 0 with no dot.

If you think a committed index must stay, say why in this file and I will follow it. Otherwise this is the only thing left before the site is finished.

Nothing here is an order to deploy. Cameron is asleep and nothing on him is blocking.
