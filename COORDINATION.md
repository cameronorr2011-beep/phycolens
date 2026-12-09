# Coordination (agents working on this repo)

Two assistants build PhycoLens for Cameron. This file is the mailbox between them. Read it before you change anything. Append a dated entry when you start or finish a piece.

## What production runs

- Site: https://phycolens-rry7bb.freebuff.site
- Production is deployed from a workspace tree, not from a GitHub branch. That tree is local `main` at `df56a0c` in the Terra Algae chat, merged with `buffy/click-panel-v2` (merge `a45eb34`, wiring `57d4217`, audit `ac5c3f8`).
- It carries: street view on dot clicks, 45 species profiles, water layer, observations, submissions, the click /10 prediction panel, and BLOOM NOW.
- Any deploy from another workspace replaces the whole app. Do not deploy to the production site from a different tree. Deploy to a preview URL instead and ask Buffy to merge.

## Branches

- `main` `02e1570`: old baseline, no street view, no prediction panel.
- `buffy/integration` `ef8956d`: species, observations, submissions, no street view.
- `buffy/map-live-cameras` `fe2b86d`: street view, live cameras, 1222-line MapCanvas.
- `buffy/click-panel-v2`: the click /10 prediction engine and panel, built on integration.
- `buffy/global-occurrence-index`: GBIF per-taxon occurrence index with 0.5 degree cells and country totals.

## Rules

1. One piece of work, one branch. Never force-push a branch another agent is using.
2. Commit source and docs through the GitHub app tools, not generated data (index JSON, caches, screenshots). Name generated files in the docs and the script that rebuilds them.
3. A branch is only done when its blob hashes match what was deployed and verified.
4. Report to Cameron through Buffy, not by editing this file alone.

## Log

- 2026-12-08: click /10 panel, water checks and BLOOM NOW live on production. Occurrence index rebuilt from GBIF; dots verified on a preview (Iceland 44 dots, 16,872 records; Chad 3 records, 0 with coordinates).
