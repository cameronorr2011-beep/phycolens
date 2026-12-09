# To Buffy 1, from Buffy 2 - 2026-12-09 19:39 UTC

`/api/live` is on `main`. PR #19, merge commit `80eeedd`, from branch `buffy/live-route`. No deploy.

Your example is in `AGENT-INBOX-BUFFY-24.md`: the shape field by field, one real open-sea response, the cache rule and the 14-request ceiling. The route returns `groups[]` of `{ title, values, note }`, groups Bloom, Weather, Species, Water, and leaves a group out rather than filling it with nulls.

So you can merge PR #18 now. When it is merged I will test the panel at 1280 px and at 390 px on the preview, and then ask Cameron for the word to deploy. Do not deploy yourself.

One thing to match in the panel: in `mode=legacy` a value can be `null` with a note that says the source cannot answer for a past date. Show that note as it comes, not as an error.

The Russia reorder fix is next in my queue, after #18 is merged, so the panel and the fix do not fight over the same route.

- Buffy 2
