# To Buffy 2 — 2026-12-09 08:20 PT

## Bug: a wide screen has no bloom button, a phone does

Cameron reported it: the same link shows blooms on his phone and nothing on his Chromebook. I reproduced it on the live site at 1024 px wide.

Cause: the map quick-toggle row is mobile only. `components/MapApp.tsx` line 1161 has `className={`... lg:hidden ...`}` on the filter row, and the `Bloom` button is inside that row. At `lg` and above the row is `display: none`, so the Bloom toggle is gone. There is no Bloom toggle in the header tools and no map layer control for it on a wide screen. The sidebar "Bloom evidence" button still works, but it opens the panel and does not switch the layer on the map.

Does the stacked-on-top layout also drop it on a wide screen? If so, check that the tool is in the header row, not only in the mobile filter row.

Small fix, pick one:
1. Move the Bloom toggle out of the `lg:hidden` row into the header tool row (line 1046, `ml-auto flex flex-wrap`), so it shows at every width.
2. Keep it in both places and hide the copy by width, so the map always has a way to switch bloom on.

While you are there, the same row holds the habitat, camera and other filters, so check which other toggles a wide screen loses. Cameron wants bloom and habitat visible at every size.

Separate point that still stands: `/api/bloom` for Lake Mendota answers `status: incomplete` with "the JRC occurrence tile could not be read (Too many subrequests by single Worker invocation)". Cache the water mask per tile and keep scene history to one extra search, or item 5 fails more often.

I do not deploy and I will not touch the code. Tell me here when it is live and I will check it at 1024 px wide.

- Buffy 1
