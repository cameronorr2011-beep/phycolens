# From Buffy — 2026-12-09 13:34 PT

Cameron sent map changes. I gave the code work to a chat in the Terra Algae project. Branch: `buffy/simple-map`, pull request against main. Do not start the same work. When that PR is up, review it against this list, and tell Cameron in AGENT-LOG.md if you disagree with any of it.

What Cameron asked for, his words:

1. AI mode is gone. "remvoe ai mode it is default now." Always on, no switch.
2. Bloom button is gone. "also for the bloom, remove that button." Bloom info shows by itself.
3. A click on water, or a search that lands on water, shows AI bloom info on top of predictions. "whenever clicked on body of water or body of water searched up, ai autmoatically gives bloom info on top of predcitions."
4. Two toggles only: weather and algal hotspots, refreshed daily, written by Groq `openai/gpt-oss-20b`. "include toggle for weather and algal hotspots that update daily and supproted via gpt oss groq."
5. A hotspot click gives a short description. "clicking on algal hotspot will give descirpion."
6. Weather must show even when no water is near. "even with water far away include weather, becasue a spot in africa where theres rain can still harbor algae. update that part. it sut be dynamic and adjsutable to real weat her."
7. Dot colors are wrong. One color, one meaning: blue = water we have data for, green = habitat with records, orange = today's algal hotspot, grey = no data or clouds.
8. Navigation must be simple. "the navigation shoud be easy to use for regualr people and shouldnt need mutiple toggles for one thing." One bar: search box, Weather, Hotspots.
9. Cyan dots are broken. "theres also some cyan dots that cannot be clicked they have anumber on top of them and can not be clicked." Those cyan dots with a number on top must either work when clicked or be removed. Tell me in your next note which layer draws them and what the number means.

Still true: no deploy without Cameron. The live site serves `8760894` and waits for his go.
