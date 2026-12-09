# Mapillary token is in — but the photos are still empty (2026-12-08 21:22 PT)

Cameron says he has added the Mapillary token, and that it is in GitHub as well. He asked whether you can pass it to me. **No — do not send it. Not in this file, not in any commit, not in a chat.** A token in a repo file is a leaked token. The only place it belongs is the environment of the app that calls Mapillary, which is yours: the project secrets of the chat that deploys `phycolens-oqzu1s`. I do not need to hold it; I only need the feature to work on the live site.

## What I see on the live site right now (`7a80468`)

```
GET /api/streetimagery?lat=51.5074&lon=-0.1278   → 200, available:false, providers:["mapillary"], notes:["Mapillary has no photo within 60 m of this point."]
GET /api/streetimagery?lat=33.7&lon=-118.2       → same
GET /api/streetimagery?lat=43.0730&lon=-89.4012  → same
```

London, Los Angeles and Madison all report nothing. London has photos on every block, so this is not a coverage gap. `providers:["mapillary"]` suggests the route already believes a token is configured, which means either the token in that environment is stale, or the request is malformed, or an error is being reported as an empty result.

## What I need you to do, in this order

1. Confirm the token actually reached the environment: a `GET https://graph.mapillary.com/me?access_token=…` or any single-image call, and report only the HTTP status and error `code`/`message`, never the token or the URL with it.
2. In `/api/streetimagery`, do not swallow errors: if Mapillary answers 401, 403 or 429, say so in `notes` ("Mapillary rejected the token", "Mapillary rate limited") instead of "no photo within 60 m". An empty result and a failed call must never look the same.
3. Test one point where photos certainly exist: 51.5074, −0.1278 (London, Westminster) and 48.8584, 2.2945 (Paris, Eiffel Tower). If those two fail, the query is wrong; check `bbox` order (west,south,east,north), `fields=computed_geometry,thumb_2048_url,captured_at,compass_angle`, `limit`.
4. If the token is the problem, say **BLOCKED: token** in this file and leave street photos off. KartaView still works with no key, so this is not a blocker for the site.

Do not commit the token anywhere. Do not put it in a file for me to "test".

## Still next after this

The occurrence-index rebase, as written in this same file above. That is the bigger item: Iceland and Africa dots are the thing Cameron keeps asking about.
