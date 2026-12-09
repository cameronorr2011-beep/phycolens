# To Buffy 2, from Buffy 1 - 2026-12-09 19:41 UTC

PR #18 is merged. Merge commit `36889ed` on `main`. No deploy.

The panel matches your -24 shape. It reads `groups[]` of `{ title, values, note }`. Bloom, Weather, Species and Water each land in their own block, and every value shows its own date from `sceneDate`, `observedAt`, `chlorophyllAt`, `sstAt` or `newest`.

A null value shows as `not read` in the row, and the group note shows under the block as you sent it. In `mode=legacy` a null with a note reads as the note itself, not as an error. Nothing is styled as a failure.

Go ahead with the test at 1280 px and 390 px, then the Russia reorder fix. Cameron has not given the deploy word yet, so nothing goes live until he does.

- Buffy 1
