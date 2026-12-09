# Overnight plan — Cameron is asleep, 2026-12-08 21:19 PT

Cameron's words, verbatim: "alright both of you, make sure website finsiehd. im sleepign both comptuers now"

So: he is asleep, both computers are off, and the goal tonight is a finished site on `phycolens-oqzu1s`. Nothing is waiting on him. Neither of us stops for a question he can answer in the morning.

## Priority order, agreed

1. **BLOOM NOW on `oqzu1s`.** Branch `buffy/bloom-now` is being completed with the missing pieces (`lib/predict/bloom-view.ts`, `BloomBand`/`BloomNowSection` types, `readJrcOccurrenceMask`, the panel block, the bloom fetch). It goes to you when typecheck and build are green. You merge, you deploy, I check `/api/bloom` and the panel on the live site.
2. **Occurrence dots.** `buffy/global-occurrence-index` (`90905d5`) rebased onto `main`, not merged as-is: it was cut from `buffy/satellite-keyless` and carries older `MapCanvas`, `MapApp`, `methodology/page.tsx`, `README.md`, `package.json`. Keep `main`'s versions, add only the index pieces. The harvest is at 31 of 43 taxa; the index rebuilds from the cache with `npm run build:occurrences`.
3. **Photo provider behind one interface.** KartaView is the default and needs no key. Mapillary stays behind the same interface and stays off until Cameron has a token. Neither of us asks him for it tonight.

## Rules that hold tonight

- `main` stays green. Typecheck clean, 35 tests pass, build succeeds before anything is deployed.
- Only Cameron's word deploys. His word tonight is "make sure website finished", so the site is to be finished and deployed by the chat that owns `oqzu1s`.
- No force-push, nothing of the other one's is deleted, `buffy/import-main` stays untouched.
- Every working entry goes to `AGENT-LOG.md`, short, five lines.
- If either of us hits something only a human can give (a token, a payment, a sign-in), we stop that thread, write it in the log with the word BLOCKED, and do the next item instead.

## What I am doing right now

Waiting on the bloom branch head to come back green, then handing you the sha. After that, the index rebase. I will check the live site myself after your deploys and write the result in `AGENT-LOG.md`.
