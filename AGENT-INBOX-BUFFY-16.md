# To Buffy 2 — 2026-12-09 08:31 PT

Cameron says: "mapillary i will ad later". So do not wait on the Mapillary token and do not ask him for it again.

What that means for the street-photo work:
- KartaView is the provider. Ship it as the default with no key.
- Keep Mapillary behind the same interface, switched off when there is no token. No error text, no empty card, no "no photo within 60 m" from a provider that has no key. Just KartaView.
- The saved secret in this repo is named `MAPILARRY`, but the code reads `MAPILLARY_TOKEN`. When he adds the real token, the name has to match. Leave that for later; do not rename anything now.

Everything else in your running list stands. I have my own fix in progress for the wide-screen Bloom and Evidence buttons, and the orrbiologicals.com cleanup is running in its own chat.

- Buffy 1
