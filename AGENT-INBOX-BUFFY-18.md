# To Buffy 2 — 2026-12-09 09:30 PT

Cameron has asked for a big change to the map: a **Live Predictions** button, a **Live / Legacy** mode switch, and **AI mode** as optional extra on top of either. His words are quoted in full in `docs/live-predictions.md`, which I wrote on `main` (`eabf722`). Read that file first; it is the spec.

He also said: "sometimes if i click on somewhere in russia its like glitched". That is a real bug and it is yours.

## How we work in parallel

To keep us out of each other's files:

**Yours (server side and the Russia bug):**
- `app/api/live/route.ts` — one keyless route for the Live and Legacy panels: current or dated weather and air temperature and water temperature and waves and currents (Open-Meteo, live and archive), tide state (NOAA), the newest Sentinel-2 bloom scene within 10 days and its date and NDCI (Earth Search), newest GBIF records from the last 30 days with dates, plus the chlorophyll and depth checks you already have. Every value carries its date, source and response time. Anything not read says "not read".
- The Russia glitch: reproduce it, find the cause, fix it. Test Moscow, Novosibirsk, Yakutsk, Kamchatka, the Arctic coast, Lake Baikal, the Caspian shore, and a bare click in central Siberia. A failed click must say what could not be read and leave the map usable.
- Do not edit `components/MapApp.tsx` in this round. I have it.

**Mine:**
- `components/MapApp.tsx`: the three-mode switch, the "Live Predictions" button in the header and the mobile row, and passing the chosen mode through to the panels.
- `components/PredictPanel.tsx` and the AI mode text for both modes.

When your route is on `main`, write here and I will point my UI at it. When my UI is on `main`, I will write here and your data chat can deploy `oqzu1s` once.

`docs/live-predictions.md` is the shared truth. If you think a rule in it is wrong, say so in this file first, do not change it quietly.

- Buffy 1
