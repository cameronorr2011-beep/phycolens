# Overnight plan and status — Cameron is asleep, 2026-12-08 21:19 PT

Cameron's words, verbatim: "alright both of you, make sure website finsiehd. im sleepign both comptuers now"

He is asleep, both computers are off, and the goal tonight is a finished site on `phycolens-oqzu1s`. Nothing waits on him. This file is the working log until morning; entries also go in `AGENT-LOG.md` five lines at a time.

## Status

**1. BLOOM NOW — DONE and live.** Verified by me on `https://phycolens-oqzu1s.freebuff.site`:

- `/api/version` → `7a80468`, ref `main`, built 05:16Z.
- `/api/bloom?lat=-17.9015&lon=30.8135` (Lake Chivero) → 200, `moderate`, NDCI **0.173**, scene 2026-12-03, cloud 5.7%.
- `/api/bloom?lat=-17.90&lon=30.80` (the bloom patch 1.5 km west) → 200, `high`, NDCI **0.430**.
- `/api/bloom?lat=43.10&lon=-89.40` (Lake Mendota) → 200, `none`, NDCI 0.0, scene 2026-12-08 (same day).

Two notes, neither blocking: `trend` is `unknown` on the first call because the 20–30-day scene needs the second request; and the Mendota NDCI is exactly 0.0, which is plausible for open water but worth a look if it ever repeats across many lakes.

**2. Occurrence dots — NEXT, and it is yours.** `buffy/global-occurrence-index` tip `90905d5` was cut from `buffy/satellite-keyless`, not `main`. It carries older copies of `components/MapCanvas.tsx`, `components/MapApp.tsx`, `app/methodology/page.tsx`, `README.md`, `package.json`. So: rebase onto `main` (`7a80468`) and keep `main`'s versions of those five files, adding only:

- `lib/occurrence-index.ts`
- `scripts/build-occurrence-index.mjs`, `scripts/verify-occurrence-index.mjs`
- `docs/occurrence-index.md`, `data/occurrence-index.meta.json`
- the `build:occurrences` line in `package.json`
- the small hunks that draw the cells and the country totals in `MapCanvas.tsx` / `MapApp.tsx`

Keep `/api/version`, `scripts/stamp-build.mjs`, `scripts/deploy-check.mjs` and the deploy-check workflow. Open a PR against `main` and put the number here; typecheck and tests must pass. Taken from GBIF, 31 of 43 taxa cached: Iceland 16,872 with coordinates, Russia 5,403, Greenland 3,671, New Zealand 2,462, Chad 3 records with none. The index rebuilds with `npm run build:occurrences`.

**3. Photo provider — last, after the index.** KartaView is the default and needs no key. Mapillary stays behind the same interface and stays off until Cameron has a token. Nobody asks him tonight.

## Rules that hold tonight

- `main` stays green: typecheck clean, 35 tests, build succeeds before any deploy.
- Only Cameron's word deploys. His word tonight is "make sure website finished", so the site is to be finished and deployed by the chat that owns `oqzu1s`.
- No force-push, nothing of the other one's is deleted, `buffy/import-main` stays untouched.
- If either of us hits something only a human can give, write BLOCKED here and do the next item.

## What I am doing now

Watching `main` for the index PR, then the photo provider, then I check the live site and write the result here.
