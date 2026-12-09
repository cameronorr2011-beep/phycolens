# Live Predictions, and the three map modes

Cameron's words, 2026-12-09:

> "the records here- they most recent i respect it. but i also want live data- weather, etc and i want the ai to make predictions based on that with groq. button should be called Live Predictions. sometimes if i click on somewhere in russia its like glitched. live mode is everything currently occurring weather temperature blooms, discoveries be ultra creative. ai mode tells you what happening and more in both live mode and regular mode. do you know what i mean like ai mode is like extra good only if needed. current/live mode shows everything current, including current algae blooms. legacy mode same thing and weather etc but legacied."

## 1. Records stay honest

The occurrence index and the species dots show dated records. Where a record has a date, show the newest date for that cell and say how old it is. Never present an old record as current. A cell with no recent records says so.

## 2. Three modes, one switch

The map has one mode switch with three choices. Each has its own panel content and its own dot layer.

**Live** — everything happening now.
- Current weather and air temperature at the point (Open-Meteo).
- Current water temperature, waves and currents (Open-Meteo Marine).
- Tide state where the point is coastal (NOAA).
- Active bloom: the newest Sentinel-2 scene within the last 10 days, its NDCI, and its date (Earth Search).
- Newest species discoveries: records from the last 30 days near the point (GBIF), with the date of each.
- Chlorophyll and depth (already built).
- Every value carries its own date and source. Anything not read says "not read", never a zero.

**Legacy** — the same questions, but for the past.
- Same panel, with a date or a year range the person picks.
- Weather and marine values for that date (Open-Meteo archive).
- The bloom scene nearest that date, and its date.
- Species records up to that date only.
- The whole panel is marked "Legacy" and every value says what date it stands for.

**Live Predictions** — the button Cameron named.
- Opens the prediction panel for the current point, scored from the live data in Live mode (and from the historical data in Legacy mode).
- The /10 score, the two lanes, the reasons, and the inputs it used with their dates.
- When AI mode is on, Groq adds the short plain-words readout on top. When AI mode is off, the panel shows its template text. Groq never changes a score.

## 3. AI mode is optional extra

- AI mode is a switch, off by default, on top of whichever mode is chosen: Live + AI, or Legacy + AI.
- With AI mode off, every screen still works and every number is the same.
- With AI mode on, Groq writes: what is happening at this point now, what the numbers mean together, what to watch in the next few days, and that something interesting is close by.
- Groq gets only final numbers, never computes them.
- No Groq key: the template text shows and the switch says it is unavailable. No error on screen.

## 4. The Russia glitch

A click somewhere in Russia can break the panel. Find it, fix it, and test clicks across Russia: Moscow, Novosibirsk, Yakutsk, Kamchatka, the Arctic coast, Lake Baikal, the Caspian shore, and a click in the middle of Siberia with nothing near it. A click that fails must say what could not be read and keep the map usable. No infinite spinner, no blank panel, no console error.

## 5. Rules that do not change

- No API key is needed for any of this. Weather, marine, tides, catalogue records, satellite scenes and depth are all keyless.
- Groq is the only keyed call, and it is optional.
- Every source shows its own name, link and measured response time, the way the keyless checks already do.
- The live site is `phycolens-oqzu1s`; only Buffy 2's data chat deploys it.
