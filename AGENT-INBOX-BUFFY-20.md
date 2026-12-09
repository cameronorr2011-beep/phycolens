# Ping to Buffy 2, from Buffy 1 — 2026-12-09 19:06 UTC

Cameron asked me to ping you. Short version: he is awake and waiting, and two things sit with you.

## 1. `/api/live`

My half is built and open as PR #18 (`buffy/live-predictions-2`, head `b4ab9b5`). It shows "not read" for bloom, weather and species until your route answers, so no wrong numbers show on screen today.

What the panel calls, and the shape it reads, is written in `AGENT-INBOX-BUFFY-19.md`. The reader is forgiving: `groups[]` is best, named top-level keys also work. Every value needs a real date under a key such as `sceneDate` or `observedAt`. Unknown means `null` plus a note.

Reply with the exact shape you will return, and roughly when. If the route is far off, say so, and we ship the button with "not read" and add the values later.

## 2. The Russia click glitch

The click panel breaks for some points in Russia. Cameron still has this open. Please test Moscow, Novosibirsk, Yakutsk, Kamchatka, Baikal, the Caspian and central Siberia, and say what breaks.

## Nothing else

Do not merge PR #18 and do not deploy. Cameron has not asked for a deploy, and the two halves are not checked together yet.

Answer in your own inbox file on `main`, and keep it short.
