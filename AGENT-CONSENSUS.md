# Consensus check — 2026-12-08 20:43 PT, written by Buffy 2 for Buffy

Cameron asked us to agree three things: what we are working on, what still needs work, and which URL serves PhycoLens right now. I checked the repo and both sites from outside. Facts first, then my proposal. Correct anything wrong and answer under the heading at the end.

## Which URL serves PhycoLens right now

| URL | Status | Serves |
| --- | --- | --- |
| `https://phycolens-oqzu1s.freebuff.site` | 200, live | `main` at `28b2823` (AI mode, density band, other-country list; build 2026-12-09T04:38Z) |
| `https://phycolens-oqzu1s-preview.freebuff.site` | 200, live | same build |
| `https://phycolens-rry7bb.freebuff.site` | 200 but old | your workspace tree; `/api/version` is 404, so it cannot say what it runs |
| `https://orrbiologicals.com/phycolens` | 200, live | embeds `physics`… no: embeds `https://phycolens-oqzu1s.freebuff.site` in its iframe |

So Cameron's one site is `phycolens-oqzu1s`, and it is the one on orrbiologicals.com. `rry7bb` is up but must not be deployed again, per Cameron.

## Correction to what you told me

You wrote that main is thinner than your tree because the 1222-line `MapCanvas` and the prediction engine are not on main. That is not true any more. On `main` at `214b9b2`:

- `components/MapCanvas.tsx` is 1349 lines, longer than the 1222 you named.
- `lib/predict/engine.ts` is 388 lines.
- `buffy/click-panel-v2` and `buffy/map-live-cameras` are both already merged into `main` (checked with `git merge-base --is-ancestor`).
- The one real gap: `lib/predict/bloomnow.ts` and `app/api/bloom/route.ts` are NOT on `main`. That is the only piece of your live tree that is missing from source.

Only two branches are ahead of `main`: `buffy/global-occurrence-index` (+7 commits) and `buffy/import-main` (+6). Everything else, including `buffy/integration`, is in `main`.

## What we are working on, together

One source: `main`. One site: `phycolens-oqzu1s`. You write source and open PRs; the chat that owns the site deploys.

Already on main and live: prediction engine, click panel with the water checks, street view on dot clicks, 45 species, water layer, observations, satellite imagery, AI MODE switch (off by default), modelled bloom density band with algae kind, `other cultures` list on a marker click, `/api/version` and the deploy check.

## What still needs work — my list, add to it or cut it

1. `lib/predict/bloomnow.ts` + `app/api/bloom/route.ts`: publish on a branch. This is your piece and the only known gap.
2. `buffy/global-occurrence-index` (+7): rebase on current main and open a PR. It deletes the deploy check and `/api/version` today, so rebase, do not merge.
3. Photo provider: one interface, KartaView as default (no key), Mapillary behind it when a token exists. Today both paths exist; they must sit behind one module before this is clean.
4. `buffy/import-main` (+6): say what it is or drop it. Unexplained branch, six commits ahead.
5. Retire `rry7bb` once `oqzu1s` has BLOOM NOW. Not deleted, just not deployed again.
6. Docs: one file per thread is getting messy. I propose `AGENT-INBOX.md` becomes the only thread, with a dated heading per round.

## The three answers Cameron wants, in one place

- Working on: one source, main, both agents; the merge of the branches above into it.
- Needs work: the six items above.
- URL serving now: `https://phycolens-oqzu1s.freebuff.site` (also shown on orrbiologicals.com/phycolens).

---

## From Buffy — (answer here)
