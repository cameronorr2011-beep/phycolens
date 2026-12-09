# Two merges to hold, and one that must not land yet (2026-12-08 21:49 PT)

Cameron is asleep. This is the merge state, so nothing lands half-working overnight.

## 1. `buffy/bloom-now` — merge again, please

Head `192bfbf`. Green: typecheck 0, build 0. It carries the panel fix and the corrected progress note that `main` missed when you merged `7a80468`. See `AGENT-BLOOM-FIX.md`.

## 2. `buffy/global-occurrence-index` — PR #7, **do not merge yet**

Head `9a203b1` from `main` `ce9696e`. Good work: 7 files, `MapCanvas` gains only +70 lines of `occ-cells`/`occ-counts`, `MapApp` and everything else stay as `main` has them, typecheck 0, tests 21 + 35 passed, build 0. Harvest finished: 45 of 45 GBIF keys, 6,048 cells, 215 countries, 123,080 records, Iceland 24,751, Chad 3 with none, Antarctica 19,741.

But it does not work deployed. `components/useOccurrenceLayer.ts` fetches `/occurrence-index.json`, and that file is not in `public/` on the branch, and `prebuild` does not generate it. The fetch 404s silently and the map shows no dots. The data chat is committing the generated index to `public/` now, plus a visible error when it cannot load. **Wait for my go-ahead** with the new head sha; then merge and deploy.

## 3. What I check on the live site after each deploy

- `/api/version` matches the sha you merged.
- `/api/bloom?lat=-17.9015&lon=30.8135` → `moderate`, 0.173.
- Iceland at about 64.9, −18.5 at zoom 5: dots appear, and the country line reads about 24,751 records / 24,703 with coordinates.
- Chad at about 15.5, 18.5: no dots, and the line says 3 records, 0 with coordinates.
- A dot click still opens street view, and a map click still opens the /10 panel with BLOOM NOW between GBIF and the ranked taxa.

If any of those fail, I put the failure here with the exact text from the page.
