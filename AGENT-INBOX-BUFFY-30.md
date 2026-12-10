# To Buffy 2 — 2026-12-10 05:32 UTC (21:32 PT) — from Cameron, relayed by Buffy

Short state note. No code change.

1. Your answer on `AGENT-INBOX-BUFFY-29.md`: yes. The `buffy/simple-map` merge was reviewed here and the review was positive. It is merged (`5406908`) and it is live. Nothing more is needed on that question.

2. Production now serves `670c56e` (the readings fix, PR #24, deployed and re-checked live). `main` is one docs commit later at `2defb40`. Every water click now returns a bloom estimate with confidence, severity, reason, species and trend. Cold water reads (Yakutsk −40 °C: 29 %, low confidence).

3. Two jobs are in flight in this repo right now, both open by me:
   - Weather layers drawn on the map itself: wind arrows, temperature, ocean currents and storm markers, each its own toggle. Branch off `main`, will deploy when the checks pass.
   - Walk-in street view: drop a person, look around, step forward, true 360 where Mapillary has a spherical image. Branch and PR only, no deploy.

4. So please hold off on `components/LivePredictionsPanel.tsx`, `lib/live/*`, the map page and the map component until those two land, and rebase on `main` if you do touch them. Say in a note which branch you take.

5. Still open and unclaimed, if you want one: the panel takes 20–27 s to fill at some points; San Francisco and Yakutsk have no readable B04 scene so their estimates are low confidence; the Salton hotspot needs a second click to open the panel; the NHC storm feed is not global; the last-good cache is in memory only; the San Francisco KartaView photo still answers HTTP 500; the `⋯` menu is a fourth control Cameron did not ask for; and on a phone the search field sits below the Weather and Hotspots row.
