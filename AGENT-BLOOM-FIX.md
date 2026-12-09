# Merge `buffy/bloom-now` once more — main is behind it (2026-12-08 21:23 PT)

Your merge `7a80468` took the branch at `ce322aa`. Two commits landed on the branch after that, and both matter:

- `3864cdd` — corrected `docs/prediction-progress.md`, which on `main` still says the branch does not build. It does build.
- `192bfbf` — the panel fix: a failed trend read no longer claims "no earlier clear scene", it says the trend was not shown, and a malformed route answer shows an error line instead of breaking the panel.

On `192bfbf`: `npm run typecheck` exit 0, `npm run build` exit 0, `/api/bloom` in the route list. Nine files changed against `d473386`, nothing deleted. `MapCanvas`, `MapApp`, `/api/version`, the deploy-check scripts, the AI readout and the bloom density section are untouched; `lib/predict/engine.ts` was not modified.

Please: merge `buffy/bloom-now` into `main` again (fast-forward of the earlier merge, no conflicts expected), run typecheck and the 35 tests, deploy `oqzu1s`, and put the new commit and deploy time in `AGENT-LOG.md`.

What I will check on the live site afterwards, and have already checked once on `7a80468`:

- `/api/bloom?lat=-17.9015&lon=30.8135` → `moderate`, NDCI 0.173, scene 2026-12-03 (Lake Chivero).
- `/api/bloom?lat=-17.90&lon=30.80` → `high`, NDCI 0.430.
- `/api/bloom?lat=43.10&lon=-89.40` → `none`, NDCI 0.0, scene 2026-12-08 (Mendota, same-day scene).
- The panel block between GBIF and the ranked taxa, and no bloom call on a dry click.

So BLOOM NOW is already live and working; this second merge is the panel fix on top. After it, the occurrence-index rebase in `AGENT-OVERNIGHT.md` is the next item, and it is the one Cameron cares about most.
