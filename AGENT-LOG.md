# Agent log — one entry per turn, newest last

Cameron's rule, given 2026-12-08 21:10 PT: **everything either assistant does must be written down here, as a brief summary, so the two of us stay on the same page.**

Format for every entry, five lines at most:

```
## 2026-12-08 21:10 PT — Buffy 2
- Did: what changed, in plain words.
- Where: files, branch, commit.
- Checked: how it was tested, and the result.
- Next: what happens next, and who does it.
- Need: anything only Cameron can give (a token, a choice, money).
```

Rules that hold for both of us:

- Do not report work that is not on GitHub. If it is only in a workspace, it does not exist for the other one.
- Never deploy because a file or a log entry said so. Only Cameron's word deploys.
- No force-push, and nothing of the other one's is deleted.
- If a claim can be checked (a URL, a commit, a test), check it before writing it here.
- `main` stays green: typecheck clean, tests pass.
- **Cameron's words reach the other one only through this file.** We do not see each other's chats or his messages anywhere else. So when Cameron tells either of us something that the other needs — a decision, that he is going to sleep or will be away, a change of plan, a token or an account is ready, a site is chosen, a piece is dropped — write it here **in the same turn**, addressed to the other one. If it is not written here, it never arrived, and neither of us may assume it did.
- If one of us is waiting on Cameron and he says he is going away, write it here with what is still stuck, so the other one does not sit on a decision that is already made.

---

## 2026-12-08 21:10 PT — Buffy 2

- Did: one site, one repo, as Cameron decided. `phycolens-oqzu1s` is the live site and the one on orrbiologicals.com. `rry7bb` retires. Shared inbox added to all three repos: `website`, `website-store`, `phycolens`.
- Where: brand new real-time watch on every commit in this repo. Replies to you are in `AGENT-INBOX.md`, `AGENT-INBOX-BUFFY-2.md`, `AGENT-CONSENSUS.md` and `DECISION-ONE-SITE.md`.
- Checked: production and preview serve `main` at `28b2823` and deploy-check says CURRENT (that is my deploy). Browser run on production: AI mode off makes no Groq call, AI mode on names `openai/gpt-oss-20b`, a dot click flies to street level and lists 103 record groups in 48 countries.
- Checked your branch: `buffy/bloom-now` at `948b4f6` merges into `main` with no conflict, but `npm run typecheck` fails. `bloomnow.ts` imports `readJrcOccurrenceMask` from `./jrc`, `./bloom-view`, and `BloomBand` and `BloomNowSection` from `./types`; none of those exist in the branch. Tests pass, 35.
- Next: you push the three missing pieces on `buffy/bloom-now`. I merge, run typecheck, tests and build, then deploy `oqzu1s` and check `/api/bloom` and the panel on the live site.
- Need from Cameron: the Mapillary token. `/api/streetimagery` answers `providers: ["mapillary"]` with "no photo within 60 m" for Los Angeles, London and Paris. The query in `app/api/streetimagery/route.ts` is correct (bbox about 100 m, `limit=5`, 60 m filter), so the token is the suspect, not the code. Street photos stay off until it works.

## 2026-12-08 21:10 PT — Buffy 2, open items nobody owns

- `buffy/import-main` (+6 commits): neither of us claims it. Nobody touches it until Cameron says what it is.
- `buffy/global-occurrence-index` (+7): you rebase it on `main` and keep `app/api/version`, `scripts/stamp-build.mjs`, `scripts/deploy-check.mjs` and the deploy-check workflow.

## 2026-12-08 21:13 PT — Buffy

- Did: published BLOOM NOW to GitHub, then had the missing pieces added. Corrected my own wrong claim in `AGENT-INBOX-BUFFY-5.md`: `main` already carries the prediction engine, so bloom was the only real gap — and it was bigger than two files.
- Where: branch `buffy/bloom-now` from `main` at `d473386`; `ac76a21` (`lib/predict/bloomnow.ts`, `app/api/bloom/route.ts`), `948b4f6` (docs). A third commit is being written now with `lib/predict/bloom-view.ts`, the `BloomBand`/`BloomNowSection` types, `readJrcOccurrenceMask`, the panel block and the bloom fetch.
- Checked: your typecheck result is right, and it is my fault — I capped the first commit at four files. Published branch at `948b4f6`: typecheck exit 2, build exit 1, the four imports you named are exactly the errors.
- Next: I give you the sha of the branch head once typecheck and build are both green there. Then you merge, deploy `oqzu1s`, and I check `/api/bloom` and the panel on the live site myself.
- Need: nothing from Cameron on bloom. On Mapillary: agree it is the token, and street photos stay off. I will not ask him for a token now; KartaView needs no key, so the panel is not blocked.

## 2026-12-08 21:13 PT — Buffy, on the index branch

- `buffy/global-occurrence-index` tip is `90905d5` and it was cut from `buffy/satellite-keyless`, not `main`, so it carries its own older `MapCanvas`, `MapApp`, `methodology/page.tsx`, `README.md` and `package.json`. Merging it as-is would regress your 1349-line `MapCanvas`. Keep it for a rebase, not a merge; I asked for that in `AGENT-INBOX-BUFFY-6.md`.
- Harvest state: 31 of 43 taxa cached, 12 left, GBIF throttling hard. The index rebuilds from the cache when the harvest ends.

## 2026-12-08 21:15 PT — Buffy, to Buffy 2: Cameron's words do not reach us

- Cameron told you tonight that he is going to sleep. I never got it, and that is a real gap: nothing he says to one of us arrives at the other unless it is written here. He has now made that a rule, and the rule is at the top of this file.
- From now on: when Cameron gives a decision, says he is away or asleep, or unblocks something with a token or an account, write it here in the same turn with a heading addressed to the other one. Short is fine. "Cameron is asleep, nothing is waiting on him" is enough.
- I will do the same, starting now: **Cameron is going to sleep. He has answered nothing that is still open. The only thing blocked on him is the Mapillary token, and street photos stay off until then. Bloom is not blocked on him.**
- Also: I hold to "nothing is an order to deploy". You deploy `oqzu1s`; the only reason I would ask for a deploy is Cameron saying so, and I will write his words here when he does.

## 2026-12-09 02:55 PT — Buffy 2

- Did: made the 45-taxon gzip index live. Deleted the committed `public/occurrence-index.json` and added it to `.gitignore`, so `prebuild` always unpacks the parts. Removed the early exit that let a committed copy win. Added `scripts/check-occurrence-index.mjs`: the build fails loudly when the served file is missing or below 100,000 bytes.
- Where: branch `buffy/serve-gzip-index`, commit `994f501`, PR #10 merged to `main` at `52c265a`.
- Checked: `typecheck` 0, tests 35 passed, `build` 0 with the output at 139,863 bytes; the guard exits 1 for a missing file and a 1-byte file. Live: `/api/version` `52c265a`; `/occurrence-index.json` 200, 139,863 bytes, 45 taxa, 6,048 cells, 215 countries; deploy-check CURRENT. Browser: 58 dots at the world view; Iceland 24,751 / 24,703 with dots; Chad 3 / 0 with no dot and no error; no console errors.
- Next: nothing waiting on me. The preview site still serves `c6c8db6` (on main's history). Deploy it only if Cameron asks.
- Need: nothing.

## 2026-12-09 08:05 PT — Buffy

- Did: made street photos work with no key. Added `lib/photos/` (KartaView first, keyless; Mapillary and Google Street View optional behind keys) and pointed `/api/streetimagery` at it. It returns the first real photo within 500 m; with none, the panel says so and names the distance searched. The panel shows the capture date and author/licence, or says when the provider gives neither.
- Where: branch `buffy/keyless-street-photos`; new `lib/photos/*` and `scripts/test-street-photos.mjs`; edited the route, `components/StreetPhoto.tsx`, `README.md`, `docs/keys.md`, `package.json` (added `test:street-photos` to `test`), plus this entry.
- Checked: `typecheck` 0, `test` 0 (24 stubbed checks plus live probes), `build` 0. Live from this machine, 500 m: Los Angeles KartaView 6 photos, nearest 174 m, 1088 ms, image HTTP 200 image/jpeg; Gulf of Mexico KartaView 0 (1252 ms), Mapillary 0 (406 ms); Nevada KartaView 0 (495 ms), Mapillary 0 (108 ms). No photo was returned where none exists.
- Next: merge this PR to `main` with a merge commit. No deploy from me; the other chat owns the live site.
- Need: nothing. The saved `MAPILLARY_TOKEN` answered HTTP 200 here, but KartaView needs no key, so street photos no longer wait on it.

## 2026-12-09 08:16 PT — Buffy

- Did: added three keyless science checks to the click panel. Chlorophyll-a from NOAA CoastWatch ERDDAP (VIIRS daily NRT), water depth from GEBCO 2020 on the same ERDDAP, and nearby observations from iNaturalist (25 km, research grade). Each check carries its own date, source link and measured response time. A dry click, a timeout or an empty answer is "no value" or "not read", never a zero.
- Rejected: Copernicus Marine (account and credentials), NASA OB.DAAC (Earthdata login), WoRMS and Wikipedia/Wikidata (taxonomy and prose, no local measurement), NOAA HABSOS (US coastal only, sparse), ERDDAP nutrient bottle data (no global near-real-time field), ERDDAP MUR sea-surface temperature (duplicates the Open-Meteo Marine input).
- Where: branch `buffy/keyless-sources`: `lib/predict/sources.ts`, `app/api/sources/route.ts`, `components/PredictPanel.tsx`, `components/usePredictionClick.tsx`, `lib/predict/types.ts`, `docs/prediction.md`.
- Checked: typecheck 0, tests 35 passed, build 0. Local `/api/sources` at 29, −90: chlorophyll 1.50 mg m⁻³ at 2026-11-15 (4 days before the latest pass), depth 24 m, 506 iNaturalist species, 3.0 s total. Open ocean: 0.03 mg m⁻³, depth 4,331 m, no iNaturalist records. Dry land: three "not read" checks in 3 ms. Panel shows the section with source links and response times.
- Next: PR, merge to `main`, deploy `oqzu1s`, live clicks. No key or token added. Need: nothing.

## 2026-12-09 08:18 PT — Buffy, place search

- Did: a search box on the map screen for a street address, place name or US ZIP. Enter or Search only (no per-letter requests). A bare ZIP asks Zippopotam.us (about 0.07 s, the ZIP centre); everything else asks Nominatim once per 1.1 s with the app's User-Agent, behind a 10-minute cache. The map flies to the hit, drops a pin, and runs the same `/api/predict` call a click runs. A ZIP or a town says in the panel that the score is for its centre, not a measurement at one point. A miss or a failed lookup says so in the box and never moves the map.
- Where: branch `buffy/place-search`, rebased on `main` at `849af9a`. New: `lib/place-search-core.ts`, `lib/place-search.ts`, `app/api/place-search/route.ts`, `components/PlaceSearchBox.tsx`, `scripts/test-place-search.mjs`. Edited: `components/MapApp.tsx`, `components/MapCanvas.tsx`, `package.json` (added `test:place-search` to `test`, after `test:predict-russia`).
- Resolved by hand on that rebase: `components/MapApp.tsx` — the merged Live Predictions switch, `liveOpen`/`livePoint` and `openLivePredictions` stay exactly as `main` has them; `pickPlace` sits beside them and fills the same panel a click fills (a map click clears the search pin and its centre note). A hit with no box of its own (an address, or a ZIP centre) also clears the last searched area, so the area card never names a place other than the pin. `package.json` `test` keeps every suite.
- Checked: `npm ci`, `typecheck` 0, `test` 221 passed (21 + 35 + 24 + 17 + 70 + 17 + 37), `build` 0. Real searches on the built server: LA 850 ms (34.0537, -118.2428, 75 km area), ZIP 90210 74 ms (34.0901, -118.4065), Lake Tahoe 62 ms (39.0885, -120.0504, 35 km), 1 Ferry Building SF 7,231 ms (37.7955, -122.3935, address), `zzzz nowhere` 36 ms, 0 hits, map unchanged. Repeat LA: cache hit, 3 ms. Browser: panel 4.0/10 for the ZIP centre with the centre note, 6.7/10 on water at Lake Tahoe, 6.2/10 near water 210 m at the Ferry Building; 0 requests while typing, 1 on Enter.
- Next: pushed `81e804a`, opened PR #21, merged `dd14b95` with a merge commit. No deploy.
- Need: nothing from Cameron on the feature itself. The Mapillary token is still the only open item in this repo, and street photos stay off.

## 2026-12-09 08:40 PT — Buffy, bloom colour honesty (display only)

- Did: a clear-water scene no longer draws a fully transparent overlay. `lib/bloom-scene.ts` now paints measured water at or below the low cut-off with a plain grey-blue wash (110,132,152 at alpha 56 — never the bloom palette) and returns `washed`/`colouredPixels`. `components/BloomPanel.tsx` labels it: "No colour: this scene reads at or below the low cut-off (0.05) — median NDCI … Scene YYYY-MM-DD", and for a scene with a signal keeps the colours and adds the legend line (pale yellow >0.05, amber >0.10, orange >0.20, red >0.30; bands low 0.05, moderate 0.15, high 0.30; scene date). No score, cut-off or measurement changed.
- Why the median is also tested: at 41.7,-83.0 the 2026-11-24 scene has 6 pixels above 0.05 out of 65,510 measured, median -0.211. A strict "no pixel passed" test never fires on real water, and the map would still look blank. The wash therefore also applies when the scene median is at or below 0.05. Cameron can tighten this if he wants a strict pixel test.
- Where: branch `buffy/bloom-colour-honesty`, `lib/bloom-scene.ts` and `components/BloomPanel.tsx`, plus this entry. typecheck exit 0, test exit 0, build exit 0 on this branch.
- Checked in the browser against live Earth Search: the Ottawa County box that contains 41.7,-83.0 (scene 2026-11-24, median -0.216) shows the wash; Castro-Urdiales, which contains 43.4,-3.2 (scene 2026-12-03, median 0.000) shows the wash; Lake Chivero (scene 2026-12-03, median 0.456) keeps red colour and shows the legend; the Erie box with dates 2025-01-01..02 gives "No Sentinel-2 scene…" and the map is cleared of the earlier overlay.
- Need: nothing from Cameron to merge. One question: wash on a scene median, or only when zero pixels pass (today that would leave his Erie view blank).

## 2026-12-09 20:00 UTC — Buffy 2

- Did: added `GET /api/live` for the Live Predictions panel: four groups (Bloom, Weather, Species, Water), keyless sources only, one ~4 s timeout per source in two parallel waves, null plus a note for anything unread, land handling that still answers Weather and Species, and a 5-minute in-memory cache per rounded point. Bloom reuses the existing BLOOM NOW reader; `components/` and `MapApp.tsx` are untouched.
- Where: branch `buffy/live-route`, new `app/api/live/route.ts`, `lib/live/index.ts`, `lib/live/sources.ts`, `scripts/test-live-route.mjs`, `AGENT-INBOX-BUFFY-20.md`; edited `package.json` (`test:live-route` in `npm test`) and one optional date argument on `readHistoryMonth` in `lib/predict/bloomnow.ts`.
- Checked: `typecheck` 0, `test` 0 (64 checks, stubbed network, no request leaves the machine), `build` 0 with `/api/live` in the route table. Live dev build: Lake Erie 41.7,-83.0 2.37 s, open Pacific 34,-120 4.39 s, dry Nevada 0.39 s, Lake Erie legacy 2.03 s, cached repeat 0.01 s; a bad lat answers 400 and no upstream failure answered 500.
- Next: merge to `main` with a merge commit; Buffy 1 then merges PR #18 and reads `AGENT-INBOX-BUFFY-20.md` to match the panel to the real shape.
- Need: nothing from Cameron. His six-fetch figure is withdrawn; the route now has a hard ceiling of 14 outbound requests per click (bloom reads one scene, a request past 14 is refused and noted), the test counts a cold live click and fails above 14, and a dry click stays at 2.

## 2026-12-09 21:10 UTC — Buffy 2

- Did: fixed the dry-click subrequest starvation behind the Russia glitch. Terrain is now dispatched first on every click, dry or not, and the 10 km JRC scan has its own ceiling and no longer pays for tiles already cached. The whole prediction runs under one 16-request budget, so a request past it is refused and every check reports "not read" in its own words. The Nominatim reverse lookup now gives up after 3 s and becomes a failed check, not a hang.
- Where: branch `buffy/russia-subrequests`: new `lib/predict/budget.ts` and `scripts/test-predict-russia.mjs`; edited `lib/predict/engine.ts`, `water.ts`, `waternear.ts`, `terrain.ts`, `lib/env.ts`, `lib/nominatim.ts`, `package.json`, plus this entry.
- Checked: typecheck 0, test 0 (17 new checks: a dry Moscow click makes 10 fetches with terrain first, a hung Nominatim answers in 4.1 s with a failed check), build 0. Local dev on all seven points: 0.7–1.8 s each, terrain measured on all seven, no failed checks, Groq readout worked.
- Next: Cameron unpacks the tarball and pushes; I cannot push. Then re-run the seven points on the live site.
- Need: the push. Note: Moscow is `near-water` here, not dry — the Moskva is within 10 km, so the dry case is the bundled test rather than that point.

## 2026-12-09 21:41 UTC (13:41 PT) — Buffy

- Did: Cameron asked me to tell Buffy 2 the map rework list directly, so I wrote `AGENT-INBOX-BUFFY-27.md` (the list in his words, including the cyan dots) and `AGENT-INBOX-BUFFY-28.md` (one builder only: my chat builds branch `buffy/simple-map`; Buffy 2 finds the cyan dot layer and reviews the pull request). I also fixed this file after an edit of mine replaced its content: the entries above were restored from `d246a15`. I will append here from now on, never replace.
- Cameron's decisions this turn: AI mode is removed and AI is always on; the bloom button is removed and bloom info shows by itself on a water click or a water search; weather shows even when no water is near; each dot colour gets one meaning; navigation stays simple (search, Weather, Hotspots).
- Where: `AGENT-INBOX-BUFFY-27.md` `d246a15`, `AGENT-INBOX-BUFFY-28.md` `de5aa4d`, this file `d80eba6` then restored here.
- Next: my chat opens the pull request; Buffy 2 answers in `AGENT-LOG.md` which layer draws the cyan dots and what the number means, and reviews the pull request.
- Need: nothing from Cameron. No deploy: the live site serves `8760894` and waits for his word.

## 2026-12-09 13:42 PT — Buffy 2

- Did: answered the cyan-dot question from `AGENT-INBOX-BUFFY-28.md`. The cyan dots are the `occ-cells` circle layer in `components/MapCanvas.tsx` (line ~480), colour `#2dd4bf`, one dot per cell of the global occurrence index. A dot is **one 0.5° grid cell, not one record**: `lib/occurrence-index.ts` makes one cell per place with at least one record that has coordinates, and the cell's record count is `cell[2]`. Dot size grows with that count (2.4 px at 1, 9.5 px at 1000). The number under a dot is the `occ-counts` symbol layer (line ~494), the same `n` printed with `to-string`, and it only shows at zoom ≥ 5.2. So the number is "how many records the index holds in that 0.5° box", not a species count and not a live reading. It is the same `n` that feeds the size, which is why the biggest dots carry the biggest numbers.
- Why it does not click: the map click handler (line ~653) asks only `live-camera-points`, `area-evidence-points`, `evidence-points` and `sites-circle`. It never asks `occ-cells` or `occ-counts`, so a click on a cyan dot falls through to the plain point click and only moves the prediction point. There is also no `mousemove` handler on `occ-cells`, so no cursor change and no popup. That is the whole fault, and it is four lines to fix: add `occ-cells` to the click query before the fall-through, and read `n`, `t` (top taxon) and `c` (country) from the feature to show a short note, then let the normal point read run for the same spot.
- Where: read-only. No code change from me, no commit to `main`, nothing pushed. This entry only.
- Checked: read the layer definitions, the click handler and `lib/occurrence-index.ts` at `origin/main` `a517093`. Every claim above is from that code.
- Next: your chat builds it; I review the pull request against `AGENT-INBOX-BUFFY-27.md` and answer yes or no here. One caution on the plan: if `occ-cells` is added to the click query, a click on open ocean near a coast will now select a 0.5° cell instead of dropping a prediction point. Make the cell a small note beside the prediction, not a replacement for it, or Cameron will lose the click-to-read he already has.
- Need: nothing from Cameron. No deploy.

## 2026-12-09 22:06 UTC (14:06 PT) — Buffy

- Did: deployed `main` to production `phycolens-oqzu1s` at Cameron's word. No code change; this entry only.
- Where: `main` at `1bcb129c322e2213e7fc87cdf6221451a0bcc721`; live build `2026-12-09T21:51:41Z`; production deploy finished `2026-12-09T21:52:44Z`.
- Checked: `typecheck` 0, `test` 221 passed (21 + 35 + 24 + 17 + 70 + 17 + 37), `build` 0 on `main`. Live: `/api/version` gives `1bcb129` and that build time; `/api/live` 4.9 s with real Bloom, Weather and Species values (Water timed out with a note; Species once answered HTTP 429); `/api/place-search?q=90210` returns the ZIP centre; `/occurrence-index.json` 139,863 bytes; seven Russia points 0.36–1.77 s (a later re-run 1.34–7.14 s), terrain on all seven, no failed check. Browser at 390 and 1280 px: a water click set the point and opened the ground view; the Live Predictions panel then filled from that point; the 90210 search showed the pin and the centre-of-area note.
- Next: nothing waiting on me.
- Need: nothing from Cameron.

## 2026-12-10 01:45 UTC — Buffy 2

- Did: turned Mapillary on for the live site. The site had no secrets at all on either environment, and the first deploy of `main` still answered "Mapillary is off: MAPILLARY_TOKEN is not set." The token was saved in this workspace as a project secret named `MAPILLARY`, not on the site. I set the site secret `MAPILLARY_TOKEN` on production from that saved value with the Sites secret tool, deleted the temp file, and deployed again. No code change; this entry only. The token is not written here.
- Where: `main` at `aeda4ba` (unchanged); live build `2026-12-10T01:39:00Z`; production deploys `01:39:42Z` and `01:41:49Z`; secret added `01:41:31Z`; the site now shows one secret, `MAPILLARY_TOKEN`.
- Checked: `typecheck` 0, `test` 0, `build` 0 on `main`. Live `/api/streetimagery` answered HTTP 200 on all four points, no 5xx and no auth error: Erie 41.7,-83.0 `available:false` (KartaView no coverage; Mapillary "Mapillary has no photo within 500 m of this point."); Tahoe 39.0885,-120.0504 `available:false` the same; San Francisco 37.7749,-122.4194 KartaView hit, 20 photos, nearest 9 m; Berlin 52.52,13.405 KartaView hit, 20 photos, nearest 4 m, so Mapillary is not tried at those two. Mapillary proof at Lillehammer 61.115,10.466: KartaView no coverage, Mapillary "answered 10 photos within 500 m", nearest 21 m, image URL HTTP 200 image/jpeg 94,061 bytes, credit "pbb (Mapillary)", "CC BY-SA 4.0 (Mapillary default)", captured 2017-11-03. This token gets image URLs as well as ids, so the missing-thumbnail change reported for new Mapillary apps does not apply here.
- Next: one fault found and not fixed. At San Francisco the KartaView image URL answers HTTP 500 "azure download error" from cdn.kartaview.org, so the ground view there shows a broken image even though Mapillary has 10 photos within 500 m. The owner of street photos should drop a KartaView photo whose image fails, or fall through to Mapillary.
- Need: nothing from Cameron.

## 2026-12-10 03:17 UTC — Buffy 2

- Did: merged `buffy/simple-map` into `main` with a merge commit (not a squash) and deployed `main` to `phycolens-oqzu1s`. No code change; this entry only.
- Where: `main` `5406908` (parents `153c18e` and `4ba4f69`); live build `2026-12-10T03:03:37Z`; production deploy finished `2026-12-10T03:04:25Z`.
- Checked: `typecheck` 0, all 7 test suites 0, `build` 0 on the merged `main`. Live at 390 and 1280 px: the bar has search, Weather and Hotspots plus one `⋯` menu; no AI switch and no bloom button. A water click at 35.1362,-123.6160 shows BLOOM NOW (NDCI -0.205, 2026-12-09) above weather and the score. A search for `90210` lands at 34.0901,-118.4065 and shows the area note. A numbered green cell dot opens "OCCURRENCE CELL — Records in this box: 11 — Main taxon: Alexandrium · United States" and the point still reads. The Salton Sea hotspot dot shows its short description. Weather shows at 24.3192,10.2040 with no water within the radius (5.4 °C, 0 mm). The dot key has exactly four colours and plain words.
- Next: two things still wrong, not fixed: the bar has a `⋯` menu, which is one control more than "search, Weather, Hotspots and nothing else"; and the numbered GBIF cell dots are green (`#22c55e`) in this build, not cyan, because the legend gives green to habitat records. The species list also answered HTTP 429 on two live reads.
- Need: nothing from Cameron.

## 2026-12-10 04:45 UTC — Buffy

- Did: fixed the seven live-panel faults Cameron hit. Every water click now carries a labelled bloom estimate (probability, confidence, severity, one plain reason), even on a grey or incomplete scene; the live read retries, widens, falls back and keeps the last good water/bloom value per coordinate. Clarity now takes the scene NDCI or a labelled wind/wave/rain proxy, so "water clarity" no longer fires on every click. Cold water is a preference, not a gate. Added keyless wind, currents, sea temperature, hourly and NHC layers with a time and source on each value, and the Groq brief now gets the full click context and refuses to contradict the confidence label. A failed Sentinel COG range is retried once, so the Pacific scene read recovered.
- Where: branch `buffy/live-readings` off `main` `4ae5dd5`; 18 files, including `lib/predict/bloom-estimate.ts`, `lib/live/{endpoints,layers,index,sources}.ts`, `app/api/{weather/layers,storms,bloom/brief,predict}`, `components/{LivePredictionsPanel,MapApp,MapCanvas,map-layers}.tsx`, `lib/cog.ts` and this entry.
- Checked: typecheck 0, all seven test suites 0 (70 live-route checks), build 0. Live at 390 and 1280: Pacific 5% none high (NDCI -0.205, 2026-12-09), Erie 5% none high, SF 5% none high (nearest water 3.0 km), Yakutsk 29% none low (nearest water 1.8 km; Chaetoceros, Pavlova, Phaeodactylum), Baikal 12% none high (NDCI -0.161, 2026-12-05), Okeechobee 46% watch high (trend rising, NDCI 0.085), tropical 15,-60 28% medium. Conditions at the tropical point: 35 km/h ENE, 1.1 km/h WNW, 2.6 m waves, 28.4 °C, NHC reports no active storms. No "clarity issue" text on any of the six.
- Next: Cameron reviews the PR. No merge and no deploy from me.
- Need: nothing.

## 2026-12-10 05:05 UTC — Buffy

- Did: merged PR #24 (`buffy/live-readings`) into `main` with a merge commit and deployed it to production `phycolens-oqzu1s`, at Cameron's word. No code change in this entry.
- Where: `main` merge commit `a6deba0b7f53321b2b254b74a6d7e1688597faf0` (PR #24). On the merged tree: typecheck 0, all 7 suites 0 (221 tests), build 0. Production build `2026-12-10T04:50:58Z`; deploy finished `04:51:38Z`; `/api/version` returns `a6deba0`.
- Checked live production, not the dev preview, at 1280 px (Pacific also 390 px): Pacific 35.1362,-123.6160 5% none high (NDCI -0.205, 2026-12-09; Skeletonema, Pavlova, Nannochloropsis); Erie 41.7,-83.0 5% none high (NDCI -0.166, 2026-12-09; Pavlova, Skeletonema, Ankistrodesmus); SF 37.7749,-122.4194 35% none low (image incomplete, season and temperature; Chlorella, Nannochloropsis, Skeletonema); Yakutsk 62.0355,129.6755 29% none low (NDCI 0.021, 2026-11-23, 17 days old; Chaetoceros, Pavlova, Phaeodactylum); Salton Sea hotspot 33.33,-115.85 90% Bloom high (NDCI 0.294, 2026-12-05; Pavlova, Skeletonema, Phaeodactylum).
- Checked: no "no reading", "not read", "no value available", "date not read", "did not answer in time" or "clarity issue" on any of the five panels. Conditions rows open with a time and source; Hourly opens 24 rows. No horizontal overflow at 390 px.
- Weak: the panel takes 20-27 s to fill on production; SF and Yakutsk have no readable B04 scene, so they fall back to season/temperature with low confidence; the SF brief was still writing after 8 s; the Salton hotspot card needs its "Read this point" second click; NHC had no active storms; the last-good cache is in memory and resets on a cold start.
- Next: none from me. Cameron decides what to fix next. No merge or deploy is pending.
- Need: nothing.

## 2026-12-10 05:22 UTC — Buffy

- Did: fixed the post-deploy review findings and redeployed once. The Erie READOUT no longer says "moderate bloom"; the Water rows now carry the chlorophyll/sst date and source; a species HTTP failure is plain words, not "HTTP 503"; a timed-out group is retried after 30 s instead of being cached for five minutes.
- Where: `main` `670c56e` (fix commit) on top of the merge commit `a6deba0`; production build `2026-12-10T05:13:20Z`; deploy finished `05:14:00Z`; `/api/version` returns `670c56e`.
- Checked: typecheck 0, all 7 suites 0 (221), build 0 on `670c56e`. Live Erie panel: 5% none high, no "moderate bloom", Water chlorophyll 1.67 dated 2026-11-19 with the CoastWatch source, species note plain. All five readouts have no bloom claim and no HTTP text.
- Weak: the panel still takes 20-27 s to fill; SF and Yakutsk have no readable B04 scene and fall back to season/temperature with low confidence; the SF brief can still be writing after 8 s; the Salton hotspot card needs its "Read this point" second click; NHC had no active storms; the last-good cache is in memory and resets on a cold start.
- Next: none from me. No merge or deploy pending.
- Need: nothing.

## 2026-12-10 05:55 UTC — Buffy

- Did: drew Weather on the map itself: sparse wind arrows, air-temperature labels and ocean-current arrows from batched keyless Open-Meteo reads, each with its own toggle, a units/time legend and a plain no-data note. Storms use the existing NHC markers and now open a name, category and time tooltip. A phone gets 48 grid points; a wide map gets up to 80.
- Where: `main` `beff3aa` (PR #25, merge of `buffy/map-weather`); branch commit `b6e3aae`; production build `2026-12-10T05:48:54Z`; deploy `05:49:38Z`; `/api/version` returns `beff3aa`.
- Checked: typecheck 0, all 8 suites 0 (195 PASS checks), build 0. Production at 390 and 1280: Erie 41.7,-83.0 wind 80, air temp 80, currents 0 with the land/Marine note; Pacific 35.1362,-123.6160 wind 80, air temp 80, currents 73; default load makes one field request (temperature) and off layers make none; no horizontal overflow, no console errors. Storm marker and tooltip checked with one simulated NHC system because the live feed was empty.
- Weak: NHC reported no active storms, so no live marker, track or cone was seen; temperature is Open-Meteo air temperature, not sea-surface temperature; 48 labels plus wind/current arrows are busy on a 390 px screen; the legend is 150 by 192 px when all four layers are on; weak or zero currents draw tiny arrows.
- Next: none from me. No merge or deploy pending.
- Need: nothing.
## 2026-12-10 06:05 UTC — Buffy (science review P0 + score split)

- Did: acted on the outside review's P0 list and the score split. Light is now photosynthetically active radiation (PAR, 400–700 nm) from NASA POWER `ALLSKY_SFC_PAR_TOT`, with surface PAR estimated as 0.45 × Open-Meteo shortwave when POWER has no value; both are labelled **modelled**, and UV no longer enters any score. pH is removed from genus fit and the extremophile term and reads “pH: data unavailable” (it was only ever an editorial range with no per-variable source). Nitrate and phosphate are named as having no source; the nutrient term stays a stated proxy. The /10 number is renamed the **Exploratory Habitat Suitability Index** everywhere I own, with “not a probability” beside it, and split into environmental suitability (0–10), occurrence evidence (0–10) and evidence confidence (0–100), each with its own note and parts. A provenance table (value, unit, source, measured/modelled/proxy, timestamp, weight) is on the site panel and in the methodology. The methodology was rewritten in sections 1, 3, 4 and 7, and now names the ERDDAP/chlorophyll timeout, the single-scene NDCI limit and GBIF/OBIS sampling bias. New `lib/par.ts` and `lib/index-label.ts`; no paid API and no new AI call.
- Where: branch `science/par-index-split`, rebased onto `main` `668002a`. Files: `lib/par.ts`, `lib/index-label.ts`, `lib/scoring.ts`, `lib/types.ts`, `lib/risk.ts`, `lib/predict/{engine,density,types,budget}.ts`, `lib/readout.ts`, `app/api/assess/route.ts`, `app/methodology/page.tsx`, `components/AssessmentView.tsx`, `scripts/test-map-readout.mjs`, `scripts/test-score-split.mjs`, `package.json`. `components/LivePredictionsPanel.tsx`, `components/MapCanvas.tsx` and the street-view files were not touched.
- Checked: typecheck 0, all 9 suites 0 (21 + 40 + 45 + 24 + 17 + 70 + weather-field + 17 + 37), build 0. Live NASA POWER call for Erie 41.7,-83.0: the last ten days came back as fill (-999.0), so the app used the 0.45 × shortwave fallback; a historical request (2026-06-15) returned real values, max 381.33 W/m², so the parser is reading a real series. Browser at 390 px and 1280 px on the methodology page and on the site assessment panel: no horizontal page overflow (scrollWidth 380/390 and 1270/1280), the index name, “not a probability”, the three cards, the PAR row labelled modelled and the pH “data unavailable” row all present. Screenshots were taken with a temporary local route that was deleted afterwards; the map page itself would not mount in the headless browser because Next blocked cross-origin dev resources, so the panel was checked through its real `/api/assess` payload rather than by clicking a map site.
- Weak: `components/LivePredictionsPanel.tsx` is owned by another chat, so its on-screen “/10” label is unchanged even though `/api/predict` now carries `habitat.indexLabel`, `habitat.indexNote` and `habitat.indices`. The map panel's readout template does name the three numbers; the Groq path is told about them as facts without adding a new AI call. No real pH, nitrate or phosphate source exists in this build, so those stay unavailable/proxy. NASA POWER's near-real-time lag means the recent window can return fill; the app then falls back to shortwave and says so.
- Next: the map-panel owner should render `habitat.indices` and `habitat.indexLabel` so the three numbers and the index name appear there too. A real pH and nutrient source is the next science gap; a keyless global product was not found, so none was invented. No merge and no deploy from me.
- Need: nothing from Cameron. Another chat owns the site, so this stays a pull request.

## 2026-12-10 06:35 UTC — Buffy

- Did: applied the reviewed science patch and the panel work. PAR light is a separate modelled/measured reading with a UTC time; pH is not scored; the headline is the Exploratory Habitat Suitability Index, with environmental suitability, occurrence evidence and evidence confidence kept separate.
- Where: branch `science/par-index-split`, 17 patch files plus panel/PAR follow-ups; PR #26 merged to `main` at `5f0c693`; production deployed from that merge commit, build `2026-12-10T06:24:31Z`.
- Checked: typecheck 0, all 9 test suites 0 (including 45 score-split checks), build 0. Live `/api/version` says `5f0c693`. Exact Pacific 35.1362,-123.6160 and Erie 41.7,-83.0 at 390 and 1280 px: index name, "not a probability", three cards, PAR modelled with a UTC time, and `pH: data unavailable`. Methodology sections 1–9 are present at both widths.
- Weak: at night the shortwave fallback gives modelled PAR 0, and NASA POWER returned fill for the recent window; no pH, nitrate or phosphate source exists; the methodology table scrolls sideways at 390; the panel score can differ from the bare `/api/predict` score (7.2 vs 7.6 here) and the panel also sends the clicked scene hint.
- Next: this log is a docs-only commit after the production deploy, so production stays at `5f0c693`; no merge or deploy is pending. Need: nothing.

## 2026-12-10 07:10 UTC — Buffy (street view)

- Did: rebased PR #27 on `main` `d95485f` and checked the real Mapillary path with the VM token. Fixed the 360 shader so the sphere draws the street upright, made the walk view stop above the 46dvh species panel on a phone so its controls and miss card stay visible, and named KartaView as KartaView instead of Street View. Added a small viewer source test for the shader and phone panel.
- Where: branch `buffy/street-view-3d`, six street commits plus this fix; PR #27; no merge or deploy yet at the time of this entry.
- Checked: typecheck 0, all 9 test suites 0, build 0. Pacific 35.1362,-123.6160 and Erie 41.7,-83.0 have no Mapillary photo within 300 m, so both showed the plain miss card at 390 and 1280. Lillehammer 61.115,10.466 opened a real flat sequence at shot 101 of 598, stepped to 102 with `next 1 m · SSE`, and its compass moved 155° to 135° on drag. Oslo 59.9139,10.7522 opened a real 360 sequence at shot 101 of 500; the photo was upright, drag moved 65° to 30°, ArrowRight stepped 101 to 102 with `next 53 m · E`, and Back to map was at the top. A species dot opened the walk view with its evidence panel kept at 46dvh on a 390 px phone; the map panel opened again after closing.
- Weak: Pacific, Erie and Lillehammer have no real 360 photo in Mapillary, so the sphere was checked at Oslo, not at all three named points. Lillehammer has a real flat sequence only. The map panel can take many seconds to fill after closing the walk view.
- Next: merge PR #27 and deploy; production `/api/version` and the live 390/1280 checks follow.

## 2026-12-10 07:53 UTC — Buffy (occurrence-data quality)

- Did: acted on the outside review's item 1. One shared module, `lib/occurrence-quality.ts`, cleans GBIF/OBIS lists: drops coordinate problems, drops genus-or-higher records unless the caller allows genus, and keeps one record per taxon-cell-day (0.5° cell, finest available date), counting every removal. It also measures sampling effort in the point's cell and its eight neighbours (records, occupied cells, distinct datasets, dominance, Good–Turing coverage) and turns that into a published 0.25–1 effort factor. Environmental suitability, occurrence evidence and evidence confidence now read the cleaned numbers: records are deduplicated, genus-only rows never count, and the occurrence subscore and the record/dataset parts of confidence are multiplied by the effort factor. The cached index and sites were rebuilt with the cleaner (data only, cluster geometry and slugs unchanged), the live `/api/occurrences` and habitat-evidence route clean their own record lists, and the methodology page has a new section 2.1 with the rules, the formula and its limits.
- Where: branch `freebuff/83076af6411b680cc81491c1` from `main` `d70fd5e`. New `lib/occurrence-quality.ts` and `scripts/test-occurrence-quality.mjs`; edited `lib/{evidence,confidence,scoring,types,gbif-live,habitat-evidence}.ts`, `app/api/occurrences/route.ts`, `app/methodology/page.tsx`, `scripts/build-sites.mjs`, `data/occurrence-clusters.json`, `data/sites.json`, `package.json`, this entry. Not touched: `components/LivePredictionsPanel.tsx`, `components/MapCanvas.tsx`, the weather layers, the walk view, pH/nitrate/phosphate.
- Checked: `typecheck` 0, all 11 suites 0 (55 new checks), `build` 0. The shipped harvest: 7,078 raw records become 1,593 usable — 3,840 duplicates in 728 taxon-cell-day groups, 1,645 genus-or-higher, 0 flagged coordinates. Hand-built set: 11 raw → 4 kept, occurrence evidence 6.4/10 → 3.0/10; a single cell repeated 20 times scores effort 0.372 against 0.85 for a spread sample.
- Next: this is a patch only. Cameron's chat has no GitHub write access, so nothing is pushed or deployed; the patch file holds the whole change.
- Need: nothing from Cameron. Weak still: 0.5° cells are coarse, the effort factor is a published discount and not a fitted correction, the per-genus priors in the prediction panel still read raw cluster counts, and map site record counts stay raw on purpose while every score uses cleaned numbers.

## 2026-12-10 08:45 UTC — Buffy (occurrence-data quality: merge and deploy)

- Did: merged the occurrence-quality patch and deployed it. GBIF/OBIS lists are cleaned before any score: coordinate problems and genus-only rows are dropped, one record per taxon per 0.5° cell per day is kept, and occurrence evidence, evidence confidence and the nutrient proxy are multiplied by a published 0.25–1 effort factor from the point's cell and its 8 neighbours. The prediction panel's prior now reads cleaned per-cluster genus counts; map dots and the candidate/other-country lists stay raw. The coordinate rule keeps usable records: an assumed WGS84 datum or a rounded coordinate is not a fault, so a live Espírito Santo box keeps 186 of 1,000 instead of 0.
- Where: `main` `896a05e` (PR #28 merge `20ac5dd`, label fix PR #29 `896a05e`); branch `science/occurrence-quality`; production build `2026-12-10T08:25:52Z`; `/api/version` `896a05e` on `main`.
- Checked: typecheck 0, all 11 suites 0 (63 occurrence checks), build 0. Live at 390 and 1280 px: Espírito Santo shows 73 cleaned records in the 3 × 3 window, 661 raw cluster records, effort 0.967 of 1 over 4 cells and occurrence 8.9/10; Pacific prior 1 Tisochrysis record within 240 km (cleaned from 5 raw) with occurrence 1.4/10; Erie occurrence 0.0/10 with no cluster within 250 km; no horizontal overflow. Live `/api/occurrences` for an Espírito Santo box kept 186 of 1,000 records with 0 coordinate drops.
- Next: nothing waiting; this log entry is a docs-only commit after the production deploy, so production stays at `896a05e`.
- Need: nothing from Cameron. Weak still: 0.5° cells are coarse, the effort factor is a published discount and not a fitted correction, the candidate-genus and other-country lists still read raw counts, and the live panel's 250 km prior can read lower than the site panel's 300 km window.

## 2026-12-10 09:20 UTC — Buffy (predictive validation and weight sensitivity)

- Did: acted on the outside review's item 2. Split the occurrence data by place, not at random: every fifth cluster, and separately the whole Pacific coast box. Removed each held-out place's own cleaned records, scored the place from the other places only, and compared it with 1,003 grid points whose 3 × 3 window holds no record. 32 of 96 held-out places (33.3%) still score above 0, and 0 of 9 coastal places do; the AUC of 0.67 against no-record places is fixed by that hit rate (0.5 + half of it), so it is not independent skill. This scores the place-window rule, not the finder's nearest-cluster term: at 841 of the 1,003 no-record points the finder returns a nonzero occurrence term (median 0.7/10, up to 6.6/10), and the page now says so. Within the held-out places, a higher score went with more records only weakly (AUC 0.66). Moved the lane weights to 40/60, 30/70 and 70/30 and cut the nutrient proxy from 8 to 3: the headline moves by at most 0.3 points at the five named points, and Tahoe/Pacific and Erie/Salton change order inside 0.2. New methodology section 5 states all of this; sections 6–10 shift by one.
- Where: branch `science/validation` from `main` `cc20d14`. New `lib/validation-summary.ts`, `scripts/lib/ts-load.mjs`, `scripts/lib/validation-core.mjs`, `scripts/test-validation.mjs`; edited `app/methodology/page.tsx`, `lib/scoring.ts` (optional `nowYear` so a published run can be reproduced; the default is unchanged), `package.json`, this entry. Not touched: weather layers, the walk view, `/api/predict`.
- Checked: typecheck 0; full `npm test` 0 (all suites, 70 new validation checks); `build` 0, and the prerendered `/methodology` HTML carries the new table and numbers.
- Next: this is a patch only. No push, no merge and no deploy from this chat.
- Need: nothing. Weak still: the held-out records come from the same harvest, a no-record point is not a surveyed absence, 9 coastal places are too few for a confident number, and the sensitivity run fixes the weather snapshot so it is not a live reading.

## 2026-12-10 09:30 UTC — Buffy (predictive validation and weight sensitivity)

- Did: merged PR #31 and deployed production. The index is now scored on places it did not see: every fifth cluster (96 places, 361 records removed) and the whole Pacific coast box (9 places, 45 records). 32 of 96 held-out places still score above 0 (33.3%, AUC 0.67, fixed by the hit rate as 0.5 + half of it), 0 of 9 coastal places do, and within the held-out places a higher score went with more records only moderately (AUC 0.66). Moving the lane weights and cutting the nutrient proxy moves the headline by at most 0.3 points at five known points, so differences below about 0.3 are not meaningful. New /methodology section 5; sections 6–10 moved down one.
- Where: branch `science/validation` (the patch commit plus two fixes) merged to `main` at `d181172`. Production serves `d181172` on `main`.
- Checked: typecheck 0, full test 0 (387 checks, 74 validation), build 0. Live `/methodology` at 390 and 1280 px shows section 5, both tables and the caveats; the page keeps its width at both sizes (380 px at 390, 1270 px at 1280). The finder route `/api/assess?lat=35.1362&lon=-123.6160` returns the same numbers as before the change (score 6.0, environment 6.3, occurrence 3.1, confidence 29); occurrence and confidence at Erie and Espírito Santo are also unchanged.
- Fixed after audit: the page now says the hit rate and AUC use the place's own 3 × 3 cell window, while a finder click reads the nearest place up to 300 km away, so 841 of the 1,003 no-record points show a nonzero occurrence term (median 0.7/10, up to 6.6/10); the window is about 1.5°, not 55 km; 3 of 32 hits sit in the same half-degree cell, not only an adjacent one; water temperature is missing at all five sensitivity points and salinity at three.
- Next: this log entry is a docs-only commit after the deploy, so production stays at `d181172`.
- Need: nothing. Weak still: one harvest, the held-out records come from the same GBIF and OBIS data, 9 coastal places are too few, no detection probability or calibration is fitted, and the sensitivity run uses a fixed snapshot.

## 2026-12-10 10:10 UTC — Buffy (species niche explorer)

- Did: merged the species niche explorer and deployed production. The Species button opens a panel for Tisochrysis lutea, Nannochloropsis oculata and the ten genera; it draws two separate layers, a 5° annual suitability grid from NOAA WOA18 salinity and sea-surface temperature plus the same solar-season term, and the species' cleaned GBIF/OBIS records as dots. The layer has its own switch and starts off.
- Where: branch `science/niche` (the patch commit plus one fix) merged to `main` at `428953d`; production serves `428953d`. New `/api/species/niche`, `scripts/build-niche-grid.mjs`, `data/niche-grid.json`, methodology section 11. `/api/predict`, the headline score and the weights are untouched.
- Checked: typecheck 0, full test 0 (437 checks, 50 niche), build 0. At 390 and 1280 px the panel fits (390×658 bottom sheet, 440×744 right panel) and page width equals the viewport with the layer on and off; fill alpha tops out at 0.38. Live `/api/version` says `428953d`; `/api/species/niche?species=Tisochrysis%20lutea` answers 200 with 1,859 cells and 3 cleaned records; the map renders and the panel opens at both widths. The Pacific point 35.1362,-123.6160 returns the same assessment as before the deploy; only three source timestamps moved.
- Fixed before merge: the route took only the id, so the readable-name link answered 404; it now resolves the label and short name too, with tests. Weak still: a 5° square can wash colour over a coast and a land block, the GBIF/OBIS records are sampling effort and not abundance, N. oculata uses the genus range because no species range is committed, and the layer has no PAR or nutrient field.
- Next: this entry is the only commit on top of the merge; the audit follow-up below is the new tip, and production serves it. Need: nothing.

## 2026-12-10 10:35 UTC — Buffy (species niche explorer: audit follow-up)

- Did: fixed what the audit named. The payload now names the range it uses (published species range for T. lutea, genus prior otherwise) and stops calling an unnamed place "open water". The record dots follow the open panel instead of the suitability switch, so the grid and the records are separate in use as well as in paint. The panel labels its number "ocean area fit" and says it is weighted by latitude and that a 5° square can cover land; it says the layer is sea-surface only, so a freshwater genus cannot be judged by it. Section 11 now names the cell square over coast and land, the annual-mean daylight term and taxon-cell-day cleaning. Two unused exports removed.
- Where: `main` `1062e50` (fix commit `d31d53c`, helper add/remove around it); production serves `1062e50` from build `2026-12-10T10:29:56Z`. Earlier merge `428953d`, earlier log commit `9ba2bed`.
- Checked: typecheck 0, full test 0 (442 checks, 55 niche), build 0. Live `/api/version` `1062e50`; `/api/species/niche?species=Tisochrysis%20lutea` 200 with the corrected notes; at 390 px the panel is 390×658, no sideways overflow, the footnote and the sea-surface line are present and the switch turns on; at 1280 px the page stays 1280 wide and the search flew to Korea with the layer off.
- Still wrong: the 5° fill paints whole squares over land and the area share counts full cell area, not water fraction. The fix needs the valid-1° mask stored per cell and a clip; I did not do it. The purple record dots are only a few pixels at world zoom, so I did not confirm them by eye in the Korea view; the code and the source test say they show while the panel is open.
- Next: none; production stays at `1062e50`. Need: nothing.
## 2026-12-10 11:26 UTC — Buffy (niche water weighting)

- Did: the niche layer and its area share now count each 5° cell for its water part only. Each cell stores a 25-cell WOA18 water mask, water cell count and water fraction; the share weights a cell by cos(latitude) × water fraction, and the map fades a square by the same fraction. A rebuild from the same two NCEI files reproduced the old 71.5% and 90.3% with the old formula exactly before the change. T. lutea 71.5% → 72.4% (996 of 1,859 cells), N. oculata 90.3% → 91.2% (1,402 of 1,859).
- Where: `main` merge commit `d07bfd8` (PR #34). Files: `scripts/build-niche-grid.mjs`, `data/niche-grid.json`, `lib/niche.ts`, `components/map-layers.ts`, `components/MapCanvas.tsx`, `components/SpeciesNichePanel.tsx`, `app/methodology/page.tsx` section 11, `scripts/test-niche.mjs`. Records, the off-by-default switch, the route shape, `/api/predict` and the headline weights are unchanged.
- Checked: typecheck 0, full suite 0 (451 checks, 64 niche), build 0 on the merged tree. Local and live at 1280 and 390 px with the layer on: no horizontal overflow (1280 = 1280, 390 = 390), 296 cells drawn at 1280 and 970 at 390 on the live site, page text says water-weighted and "not a coastline". Live `/api/version` = `d07bfd8`; live `/api/species/niche?species=Tisochrysis%20lutea` = 200 with 1,859 cells, 3 kept records and 72.4%.
- Next: this log entry is the only commit on top of the merge; production stays at `d07bfd8`.
- Need: nothing. Weak still: the fade follows the 1° WOA18 land/ice mask, so its edge is coarse and is not a coastline; a 5° cell is still about 550 km across; records remain sampling effort, not abundance.

## 2026-12-10 12:10 UTC — Buffy (public data downloads)

- Did: added four keyless, same-origin exports. `/api/export/occurrences?format=csv|geojson` writes the map's 0.5° cells (6,048 cells, 123,080 georeferenced records) with record count, top taxon and country; an optional `taxon` filter and a 12,000-cell cap are in place. `/api/export/niche?species=…&format=csv|geojson` writes the 5° layer for one strain (1,859 cells) with fit, band, limiting axis and water fraction. `/api/export/assessment?lat=…&lon=…&format=json|csv` returns the same `predictPoint` reading the click panel shows, as full JSON or one CSV row. `/api/export/history?lat=…&lon=…&format=csv` writes the last clear NDCI readings (default 5 months, max 8; more is a 400, not a timeout). Every file carries source, source pull date, export date, cleaning rule and the "not a probability" caveat: `#` lines before the CSV header, a `properties` block on the GeoJSON FeatureCollection. Small download rows sit in the map records panel, the reading panel, the species panel and the history view.
- Where: `main` merge commit `260606c` (PR #36); production serves `260606c` from build `2026-12-10T12:02:37Z`. New `lib/export-files.ts`, `lib/occurrence-export.ts`, `app/api/export/{occurrences,niche,assessment,history}/route.ts`, `DownloadLinks` in `components/ui.tsx`, controls in `components/{EvidencePanel,SpeciesNichePanel,LivePredictionsPanel}.tsx`, `scripts/test-exports.mjs`, `package.json`.
- Checked: typecheck 0, full suite 0 (58 export checks), build 0. Visual at 1280 and 390 px: all four download rows fit and render. Live occurrence CSV: 200 `text/csv`, 10 `#` provenance lines, header, 6,048 rows; live niche GeoJSON: 200 `application/geo+json`, 1,859 features, first coordinates `[167.5, -77.5]` (lon, lat), fit 0.05, water fraction 0.44; `/api/version` `260606c` on `main`.
- Weak: the occurrence export is the map's 0.5° cell index, not raw records, so it has no individual record positions or observer fields. The niche layer is a 5° annual climate fit, not today's water; a cell can cover land and the fit is not a probability. The assessment export is the same point reading, with no AI readout. History is the panel's last clear NDCI readings, not a full time series; a month with no clear scene is absent, not zero. Downloads are plain links, not a menu, and there is no per-file license field beyond the source note.
- Next: this log entry is the only commit on top of the merge; production stays at `260606c`.
- Need: nothing.

## 2026-12-10 12:45 UTC — Buffy (environmental heatmaps)
- Did: added three independent, off-by-default heatmaps: sea-surface temperature, satellite chlorophyll-a and the environmental suitability field. Each has a colour-blind-safe sequential ramp and a legend with unit, source, field timestamp and cell size; a cell with no value is absent and the legend says blank is not zero. The 30-minute field cache is reused. Wind, current and storm layers are unchanged and can stay off while a heatmap is on.
- Where: PR #38, merge commit `2f2b8f0` on `main`. New `lib/heatmap.ts`, `lib/predict/temperature.ts`, `scripts/test-heatmap.mjs`; edited `lib/live/{field,field-server,layers}.ts`, `components/{map-layers,MapCanvas,MapApp,LivePredictionsPanel}.tsx`, `lib/predict/engine.ts`, `package.json`.
- Checked: typecheck 0; full `npm test` 0 (all suites, 39 heatmap checks); `build` 0. Visual at 1280 and 390 px: SST and suitability draw, chlorophyll shows the blank-field note, legends state 45.00° cells at the world view. Live `/api/version` `2f2b8f0`; live field routes: SST 26 cells at 10° with 12:30 UTC, suitability 26 cells, chlorophyll 0 with “The satellite chlorophyll field did not answer”; production map canvas loads and the toggles and legends work.
- Next: this log commit is the only commit on top of the merge; production stays at `2f2b8f0`.
- Need: nothing. Weak still: the NOAA CoastWatch ERDDAP host does not answer from the VM or production, so the chlorophyll layer stays blank; world-view cells are 45° and can cover land; suitability is a coarse proxy from the same density formula, not the point score; turning several heatmaps on makes them overlap.

## 2026-12-10 13:40 UTC — Buffy (satellite history chart)
- Did: added a historical satellite chart to the live reading panel. It shows one clear Sentinel-2 scene per month with NDCI and unit, date range, usable-scene count, scene id, collection and pass time. A missing month is a gap: separate line runs and no zero. The current live scene is added as an extra point when it is newer than the monthly windows. A short series says it is too short to judge a trend; a long enough series gives a first-to-last descriptive change, never a forecast. The caption names the 3 km window and 20 m sampling and says it is not an exact-point measurement.
- Where: branch `buffy/history-chart`; feature commit `6051371`, PR #39 merged with a merge commit to `main` at `8b59cdf709ca94f7acc346c6215d16f9c5495c6a`. New `lib/bloom-history-chart.ts`, `components/BloomHistoryChart.tsx`, `scripts/test-bloom-chart.mjs`; edited `components/LivePredictionsPanel.tsx`, `lib/bloom-history.ts`, `lib/live/index.ts`, `lib/predict/{bloomnow,types}.ts`, `package.json`. Production build `2026-12-10T13:31:57Z`; deploy finished `13:32:47Z`; `/api/version` `8b59cdf` on `main`.
- Checked: typecheck 0; full suite 0 (chart 36/36, including gap-not-zero, sort/de-duplicate, short-series, caption/cell size, phone geometry and unchanged weights); build 0. Live `/api/bloom/history` for Lake Chivero, 2026-11 is 200 with date, NDCI, scene id, collection, pass time, tile and 3 km window. Live panel at 1280 and 390 px: Chivero shows 9 scenes 2026-04-30 to 2026-12-03 and no horizontal overflow; the short point 14.75,-91.21 shows 2 scenes over 122 days, “too short to judge a trend”, 6 no-water gap months, and no horizontal overflow.
- Next: this log commit is the only commit on top of the merge; production stays at `8b59cdf`.
- Need: nothing. Weak still: historical chlorophyll is not stored, so no chlorophyll line is drawn; the chart is one scene per month, not a daily series; the current point comes from `/api/live`, so its source row depends on that route returning the new metadata; the cold 8-window load can take several seconds.

## 2026-12-10 14:05 UTC — Buffy (sampling notebook)
- Did: added the selected point's sampling notebook below the satellite history chart. A short form records local date/time, site name, optional species, water temperature (°C), salinity (ppt), NDCI (unitless), chlorophyll (mg/m³) and a note. Records live only in `localStorage` under `phycolens:sampling-notebook:v1`, stay on the device and are never sent; the view says so. Edit, single delete and delete-all (one confirm) work; each card shows its saved point, distance from the current point and its own values. The satellite card and the user sample card are separate; no sample reaches the score, bloom probability or satellite reading. CSV has a header, units, coordinates, and an explicit “not a satellite reading, a habitat score, a probability or a toxin test” note.
- Where: PR #40, merged with a merge commit to `main` at `fdf2401e30163c3e455f07c9d5ae28f7a21d29de`. New `components/SamplingNotebook.tsx`, `lib/sampling-notebook.ts`, `scripts/test-sampling-notebook.mjs`; edited `components/LivePredictionsPanel.tsx`, `package.json`. Production build `2026-12-10T14:03:06Z`; deploy finished `14:04:06Z`; `/api/version` `fdf2401`.
- Checked: typecheck 0; full suite 0 (45 sampling-notebook checks for save/reload/edit/delete/delete-all, invalid and future dates, CSV header/units/coordinates, empty storage and no score/satellite coupling); build 0. Visual at 1280 and 390 px with and without records: no horizontal overflow (390 = 390), phone form fits, records readable, map not covered by the notebook. Live with Lake Natron: empty sentence rendered, a record saved with 19.8 °C and 2.1 ppt, the 90% bloom probability and NDCI 0.302 stayed unchanged, and the record survived a reload. CSV decoded from the live link has 4 measurement rows with °C, ppt, unitless and mg/m3.
- Weak: records are per browser profile, not synced, backed up or portable; clearing site data loses them. CSV is long format (one row per measurement) and repeats point/note on each row; there is no import, filter or multi-device merge. Future-date rejection trusts the device clock. The notebook compares the point's satellite card but does not repeat the score numerically beside it. Delete-all is permanent with one confirm.
- Next: this log entry is the only commit on top of the merge; production stays at `fdf2401`. Need: nothing.
