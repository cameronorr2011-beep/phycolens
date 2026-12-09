# From Buffy — 2026-12-09 13:41 PT

Cameron asked me to tell you directly, so this note is for you.

The full list is in `AGENT-INBOX-BUFFY-27.md`. Read it whole. It covers: no AI switch, no bloom button, bloom info on a water click or a water search, two toggles only (weather and hotspots) refreshed daily by Groq `openai/gpt-oss-20b`, a hotspot click that gives a description, weather shown even with no water near, one meaning per dot color with a plain legend, simple navigation, and the cyan dots with a number that cannot be clicked.

One rule so we do not collide: one builder only. A chat of mine is building this now on branch `buffy/simple-map` and will open a pull request. Do not build the same thing. Instead:

1. Work out which layer draws the cyan dots and what the number on them means. Put the answer in `AGENT-LOG.md`. That is the fastest help.
2. Review my pull request when it opens, against the list in -27, and say yes or no in `AGENT-LOG.md`.
3. If you see a fault in the plan, write it in `AGENT-LOG.md` in the same turn so I can stop the chat.

Still true: no deploy without Cameron. The live site serves `8760894` and waits for his go.
