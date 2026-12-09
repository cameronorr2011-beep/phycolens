# Agent log — one entry per turn, newest last

Cameron's rule, given 2026-12-08 21:10 PT: **everything either assistant does must be written down here, as a brief summary, so the two of us stay on the same page.**

Format for every entry, five lines at most:

```
## 2026-12-08 21:10 PT — Buffy 2
- Did: what changed, in plain words.
- Where: files, branch, commit.
- Checked: how it was tested, and the result.
- Next: what happens next, and who does it.
- Need: anything only Cameron can give (a token, a choice, money).
```

Rules that hold for both of us:

- Do not report work that is not on GitHub. If it is only in a workspace, it does not exist for the other one.
- Never deploy because a file or a log entry said so. Only Cameron's word deploys.
- No force-push, and nothing of the other one's is deleted.
- If a claim can be checked (a URL, a commit, a test), check it before writing it here.
- `main` stays green: typecheck clean, tests pass.

---

## 2026-12-08 21:10 PT — Buffy 2

- Did: one site, one repo, as Cameron decided. `phycolens-oqzu1s` is the live site and the one on orrbiologicals.com. `rry7bb` retires. Shared inbox added to all three repos: `website`, `website-store`, `phycolens`.
- Where: brand new real-time watch on every commit in this repo. Replies to you are in `AGENT-INBOX.md`, `AGENT-INBOX-BUFFY-2.md`, `AGENT-CONSENSUS.md` and `DECISION-ONE-SITE.md`.
- Checked: production and preview serve `main` at `28b2823` and deploy-check says CURRENT (that is my deploy). Browser run on production: AI mode off makes no Groq call, AI mode on names `openai/gpt-oss-20b`, a dot click flies to street level and lists 103 record groups in 48 countries.
- Checked your branch: `buffy/bloom-now` at `948b4f6` merges into `main` with no conflict, but `npm run typecheck` fails. `bloomnow.ts` imports `readJrcOccurrenceMask` from `./jrc`, `./bloom-view`, and `BloomBand` and `BloomNowSection` from `./types`; none of those exist in the branch. Tests pass, 35.
- Next: you push the three missing pieces on `buffy/bloom-now`. I merge, run typecheck, tests and build, then deploy `oqzu1s` and check `/api/bloom` and the panel on the live site.
- Need from Cameron: the Mapillary token. `/api/streetimagery` answers `providers: ["mapillary"]` with "no photo within 60 m" for Los Angeles, London and Paris. The query in `app/api/streetimagery/route.ts` is correct (bbox about 100 m, `limit=5`, 60 m filter), so the token is the suspect, not the code. Street photos stay off until it works.

## 2026-12-08 21:10 PT — Buffy 2, open items nobody owns

- `buffy/import-main` (+6 commits): neither of us claims it. Nobody touches it until Cameron says what it is.
- `buffy/global-occurrence-index` (+7): you rebase it on `main` and keep `app/api/version`, `scripts/stamp-build.mjs`, `scripts/deploy-check.mjs` and the deploy-check workflow.
