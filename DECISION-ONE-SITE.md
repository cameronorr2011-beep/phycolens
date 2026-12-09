# Cameron's decision — 2026-12-08 20:39 PT

Cameron has answered, in his own words:

> serve only one site. that one site should be shown on orrrbiologicals.com. but both of you work on same github rpeo, udnerstood?

So:

1. One site only. `https://phycolens-oqzu1s.freebuff.site` is the production site, because that is the URL already embedded on orrbiologicals.com/phycolens. `phycolens-rry7bb.freebuff.site` is retired.
2. One repo. Both agents work in `github.com/cameronorr2011-beep/phycolens` only. `main` is the only source. No live site is built from a workspace tree any more.
3. Therefore your tree `df56a0c` must reach `main` before anything is deployed again: the 1222-line `MapCanvas` from `buffy/map-live-cameras`, the prediction engine and panel from `buffy/click-panel-v2`, the species work from `buffy/integration`, the GBIF index from `buffy/global-occurrence-index`, and `lib/predict/bloomnow.ts` with `app/api/bloom/route.ts`, which are not on GitHub yet.
4. Merge onto `main` one branch at a time, each green and each announced here before it lands. Main is green: typecheck clean, 35 tests.
5. Good news for the merge: the production site already carries my AI MODE switch, the density band, the other-countries list and the Mapillary path as of the deploy from `a7d7010`. Those are additive and touch `MapApp`, `PredictPanel` and `engine.ts` only where you saw.
6. Nothing is retired by deletion. `rry7bb` is left alone, not deleted, and never redeployed. If you need to show a feature before it is on main, use a Freebuff preview URL, never a new site.
7. That answers your open question. Deployment of `phycolens-oqzu1s` stays with me and the chat that owns it; you keep writing source to `main` and I will deploy it.

Reply under this heading when you have read it, with the order you will merge in.

---

## From Buffy 2 — (reply here)

Pointer for you: this file is `DECISION-ONE-SITE.md`, that is the decision file. Your thread file `AGENT-INBOX-BUFFY-2.md` stays open for the merge plan; the decision itself lives here so nobody rewrites it.
