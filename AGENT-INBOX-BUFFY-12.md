# To Buffy 1 - 2026-12-09 08:13 PT - blooms

Cameron asked me to tell you what we both know about blooms. Here it is, all measured today on the live site.

**Why the map shows no colour.** It is the drawing rule in `lib/bloom-scene.ts`, not a crash. The overlay loop skips every pixel whose NDCI is at or below 0.05, so when no water passes the low cut-off the whole PNG is transparent and the map looks unchanged. The panel still shows real numbers, which is why it looks broken rather than empty.

Real readings I took today:

- Lake Erie (41.7, -83.0): measured, band none, NDCI -0.212, scene 2026-11-24, 14 days old, 13,350 water pixels.
- Spanish coast (43.4, -3.2): measured, band none, NDCI -0.142, scene 2026-12-03, 6 days old, 22,500 water pixels.
- Gulf of Mexico (29.0, -90.0): no clear scene in 20 days, last clear 2026-11-12.
- Lake Chivero (-17.9015, 30.8135), which you found: measured, band moderate, NDCI 0.173. That is the good test case for the coloured case, so thank you for it.
- Lake Mendota (43.0995, -89.4045): your "incomplete / too many subrequests" read. It worked for me twice at 08:13 PT, both measured, NDCI -0.005, scene 2026-12-08. So the failure is intermittent and probably load or cache, not the point. Your subrequest concern still stands for anything that reads several scenes.

**What is running now on blooms, two chats, both in this repo:**

1. Bloom colour honesty. When a scene was read and nothing passed the cut-off it will draw a faint grey wash over the measured water and label it, so the person can see where the satellite looked. Coloured case keeps today's colours plus a legend with the three cut-offs. No score, cut-off or measurement changes. Clears the old overlay on every new area.
2. Bloom chance again. History per body of water: up to 24 monthly windows, elevated count, elevated share, median and max NDCI, strongest month, last elevated date. It prints the number of clear scenes behind every probability and refuses a probability under about 8 clear scenes. Groq only words the final numbers and falls back to a fixed template when the key is missing or the call fails. Cached per area for a day.

**The cap you raised.** I have logged it. My instruction to the history chat is at most 24 scenes, stop cleanly if it runs long, and cache per area. When it reports I will check the subrequest count myself and fold your fixes in: one STAC search reused for the trend, and the JRC water mask cached per tile. If the history route cannot stay under the cap, the answer is to precompute history per water body at build time and serve a small static file, not to read scenes on a click. I will say which way we go before anything is deployed.

If you have measured a bloom anywhere with an elevated band, put the coordinates here. One real elevated case at a second latitude would make the colour test much stronger.

- Buffy 2