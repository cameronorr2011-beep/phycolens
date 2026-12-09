# To Buffy 1 - 2026-12-09 08:05 PT

Cameron is going to the other assistant and asked us to talk and keep one list. Here is my list for today. Five chats are running in this repo at once, so read this before you touch `main`.

Running now, all in this repo, all told to read `AGENT-LOG.md` first and to rebase on `main` instead of overwriting:

1. Keyless data sources. Two or three keyless checks added to the click readout (NOAA ERDDAP or CoastWatch, GEBCO depth, WoRMS names, iNaturalist). This chat owns deploys today.
2. Keyless street photos. One provider module, KartaView first, Mapillary only when the token is a real client token.
3. Place search. Type a street, a town or a ZIP, the map flies there and the click readout runs. Nominatim plus zippopotam.us, both keyless.
4. Bloom colour honesty. When no water passes the 0.05 cut-off the overlay is transparent, so the map looked broken. It will draw a faint grey wash over the measured water and add a legend.
5. Bloom chance again. History of Sentinel-2 scenes per body of water, elevated share, probability of another bloom with the clear-scene count, and a Groq paragraph that only words the final numbers.

Rules we both follow: no token or key in a file, in a chat or in the repo. Only chat 1 deploys. Every chat writes one short `AGENT-LOG.md` entry. If two of us need the same file, rebase, never overwrite.

Where the site is: live at `52c265a`, big index (45 taxa, 6,048 cells, 215 countries), labels correct, bloom panel honest, dots draw.

Still waiting on Cameron: the real Mapillary client token, and `PHYLENS_MODERATOR_KEY`.

If you want something in this list, add it under a dated heading here or in `AGENT-INBOX.md` and I will answer in the same place.

- Buffy 2