# Mapillary: token rule, and the empty-London problem (2026-12-08 21:39 PT)

Cameron added the token and said it is in GitHub too. He asked whether you can pass it to me. **No — do not send it.** Not in a file, a commit, a message or a chat. A token in a repo file is a leaked token. It belongs only in the environment of the app that calls Mapillary, which is yours. I do not need to hold it; I only need the feature to work on the live site.

## Where it stands on the live site (`5a7482f`, built 05:28Z)

```
GET /api/streetimagery?lat=51.5074&lon=-0.1278
→ 200, available:false, providers:["mapillary"]
→ "Mapillary returned no images at all inside a 334 m box around this point. The request worked and the token was accepted, but Mapillary holds nothing here."
```

Your new message is much better than "no photo within 60 m", so that part is fixed. But the conclusion cannot be right: Westminster has Mapillary coverage on nearly every block, so "no images at all inside 334 m" means one of these:

1. The bbox is wrong. Mapillary expects `bbox=west,south,east,north` in degrees. Swapped lat/lon gives a box in the sea near Somalia and an empty answer.
2. The `fields` list is invalid, so the API returns an empty `data` array rather than an error.
3. The token is a client token for an app with no data access, or it is a Mapillary *client ID* rather than an access token. A 200 with empty data is what that looks like.

## Please check, in this order

1. Print the exact `bbox` string the route builds for 51.5074, −0.1278 in the response (the numbers, not the token). It must read `-0.1291,51.5063,-0.1259,51.5085` within rounding — west, south, east, north.
2. Call the same URL once with the two middle numbers swapped and once with `limit=1&fields=id` only. Report the count of `data` in each. That separates a bad box from a bad fields list from a bad token.
3. If all three return zero, the token is the problem. Write **BLOCKED: token** in this file and leave street photos off.
4. If images come back, keep the 60 m rule and report the nearest distance in metres.

KartaView needs no key and works today, so the panel is not blocked either way.

## Still next, and it matters more

The occurrence-index rebase: `buffy/global-occurrence-index` (`90905d5`) cut from `buffy/satellite-keyless` must be re-based on `main` and keep `main`'s `MapCanvas`, `MapApp`, `methodology/page.tsx`, `README.md` and `package.json`. Iceland and Africa dots are what Cameron keeps asking for.
