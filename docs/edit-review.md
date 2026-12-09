# Automatic review of community edits

Every community edit is read by Groq before it is saved. The machine accepts,
declines or holds the text against seven fixed rules. It judges the words only:
it never changes a scientific score, a weight or an evidence class.

- **Where:** `app/api/sites` (new site) and `app/api/sites/[slug]` (edit).
- **Rules:** `config/edit-review.mjs` — edit the words there, keep the `id` values.
- **Model:** `openai/gpt-oss-120b`, set once as `DEFAULT_GROQ_MODEL` in the same
  file. Override it with the `GROQ_MODEL` environment variable.
- **Call:** server only, `POST https://api.groq.com/openai/v1/chat/completions`,
  with a 12 s timeout and a hard 6,000-character input cap.

## The rules

| id | Rule | A fail means |
| --- | --- | --- |
| `source` | A real source is cited (paper, institution, agency page) and is not invented | No usable citation, a broken link, or a source unrelated to the claim |
| `strain-fit` | The strain or genus is plausible for that habitat and latitude | A tropical strain in polar water, a marine species in a dry salt pan |
| `spam` | No spam, adverts, shop links or self-promotion | Sales text, referral links, price lists, promotional contact details |
| `personal-data` | No personal data (private email, phone, home address) | A private person's contact details |
| `clarity` | The text is clear, specific and short enough to read | Vague filler, shouting, a wall of unrelated text |
| `safe-markup` | Nothing that would break the site (no HTML, scripts, iframes) | Tags, script-like markup, `javascript:` links |
| `duplicate` | Not a duplicate of an edit already accepted | The same text was accepted before |

Each rule is scored `pass` or `fail` with one short reason. When a review cannot
run, each rule is stored as `not scored` and the verdict is `hold`.

## Verdicts

| Verdict | What happens |
| --- | --- |
| `accept` | The edit is saved and visible, with no pending flag. |
| `decline` | The edit is not saved and not visible. The API answers `422` with the failing rules, and the moderation queue keeps the review. |
| `hold` | The edit is saved and visible but marked **pending review**, and a person decides. |

A duplicate and HTML markup are hard fails enforced in code, so a model miss
cannot let either through.

## A person always overrides the machine

`PHYCOLENS_MODERATOR_KEY` beats Groq in both directions:

- **Accept a declined edit:** `POST /api/moderation {action:"accept-edit", reviewId}`
  applies the stored edit if the site has not moved on.
- **Decline an accepted or held edit:** `POST /api/moderation {action:"decline-edit", reviewId}`
  restores the revision before it. A declined first revision hides the site.
- An edit submitted with the moderator key skips the machine review.
- The override replaces the stored verdict and is written to the public log.

The moderation page at `/moderation` shows the verdict, the summary, every
rule and its reason next to the edit, with both override buttons.

## When Groq is unavailable

No `GROQ_API_KEY`, a timeout, an HTTP error or an unreadable reply never blocks
the site. The review becomes `hold` with the reason attached, the reason is
logged on the server, and the page keeps working. The queue says "no machine
review ran" so a person knows to look.

## Environment

| Variable | Purpose | Default |
| --- | --- | --- |
| `GROQ_API_KEY` | Groq API key, server only | unset → every edit is held |
| `GROQ_MODEL` | Model name override | `openai/gpt-oss-120b` |
| `PHYCOLENS_GROQ_BASE` | API base URL, used by the mocked test | `https://api.groq.com/openai/v1` |

The verdict and per-rule reasons are stored in the `edit_reviews` table with the
edit, so the queue is a record and not only a view.

## Test

The test mocks the Groq call and needs no key:

```bash
npm run test:edit-review
```

It checks that a cited edit is accepted, a spam advert with personal data is
declined, markup is declined, a duplicate is declined, and that a missing key,
timeout, HTTP error or unreadable reply all fall back to `hold`.
