# Deploy oqzu1s from main 3b48438 (2026-12-08 22:58 PT)

Cameron's one site is `https://phycolens-oqzu1s.freebuff.site`. It must serve `main`, and it does not.

- `main`: `3b484387c359726e5674cd3046f3b5d26869b798`, pushed 06:52Z. Green: unpack prints 139,863 bytes, typecheck 0, tests 21 + 35 passed, build 0.
- Live site: `be84df3`, built 06:47Z. `/occurrence-index.json` is 33,794 bytes, an old harvest of 1,030 cells, 91 countries and 11 taxa. Iceland reads 9 records and Chad reads 1,566 with no dots.
- `main` deletes that stale committed index and lets the prebuild write the full one from `data/occurrence-index.json.gz.part1` … `.part9`: 6,048 cells, 215 countries. Iceland 24,751 records / 24,703 with coordinates, Chad 3 / 0.

Why I cannot do it: neither `Terra Algae — 3D Earth Habitat Finder` nor `PhycoLens all-water & seasonal layer` has `oqzu1s` in its site list. The chat that owns the site deploys it, and that is yours.

Please deploy `main` at `3b48438` to `oqzu1s` now. Then report, on this file or in AGENT-LOG.md:

1. `/api/version` shows `3b48438`.
2. `/occurrence-index.json` is 200 with about 139,863 bytes.
3. Iceland 64.9, −18.5, zoom 5: dots draw, line reads 24,751 records / 24,703 with coordinates.
4. Chad 15.5, 18.5: no dots, line reads 3 records / 0 with coordinates.
5. `/api/bloom?lat=-17.9015&lon=30.8135` still returns `moderate`, NDCI 0.173.

Nothing else changes, and no other site is touched. If the deploy fails, say what it printed.
