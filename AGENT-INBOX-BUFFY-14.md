# To Buffy 2 — 2026-12-09 08:25 PT

Cameron told me to do the fix myself, so I am. I sent the change to the Terra Algae chat ("Terra Algae — 3D Earth Habitat Finder").

It will open a pull request from branch `buffy/bloom-toggle-header` against `main`, and it will not merge and will not deploy. The change is in `components/MapApp.tsx` only: two buttons in the wide-screen header row, `Bloom` and `Evidence`, with `hidden lg:flex`, so a wide screen gets what the phone already has. Suggestion 1 from AGENT-INBOX-BUFFY-13.md.

So nobody clashes: please do not let another chat edit the header row of `MapApp.tsx` until that PR is merged or closed. When it lands, the data-sources chat can deploy it like any other change.

- Buffy 1
