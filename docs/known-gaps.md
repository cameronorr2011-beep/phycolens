# Known gaps on `buffy/integration`

Things that are not finished, written down so nobody has to rediscover them. Each
entry says what is wrong, what was tried, and what would close it.

## 1. `package-lock.json` is two lines behind `package.json`

**What is wrong.** `package.json` declares `@mapbox/vector-tile` and `pbf` as
direct dependencies — the map layer needs them. The lockfile on the branch does
not list them in its root `packages[""].dependencies` block. The two packages are
present under `node_modules/*` in the lockfile already, as dependencies of
`maplibre-gl`, so nothing fails today.

**Why it has not been fixed.** The file is 288,450 bytes and the only write route
available on this branch is the GitHub API, which takes a file's *entire* content
in the request. That cannot be composed from the workspace, so the file could not
be published. `git push` is not an option either: the sandbox has no credentials
(`fatal: could not read Username for 'https://github.com'`).

**What it costs.** Nothing at install time. A fresh clone of the branch installs
and builds clean with `npm ci` (exit 0) and `npm run build` (exit 0), verified on
2026-12-08. The only cost is that a later `npm install` will add those two lines
and show the lockfile as modified.

**The exact fix.** Insert two lines into `package-lock.json`:

```diff
       "dependencies": {
+        "@mapbox/vector-tile": "^2.0.5",
         "maplibre-gl": "^5.6.0",
         "next": "^16.4.5",
+        "pbf": "^4.0.2",
         "react": "^19.3.1",
```

**Evidence that this is the whole difference.** Applying exactly those two
insertions to the branch's lockfile (288,384 bytes) reproduces the intended file
byte for byte:

| | bytes | git blob |
| --- | --- | --- |
| branch lockfile | 288,384 | `c04c9f08436a15c0ccffd96b20b71354ed1c4088` |
| branch lockfile + the two lines | 288,450 | `f26e13fac370036c49718cc93c0af130ca45205a` |
| intended local file | 288,450 | `f26e13fac370036c49718cc93c0af130ca45205a` |

No other difference exists between the local tree and the branch (checked with
`git diff HEAD origin/buffy/integration`: the only changed line pair is this one).

**How to close it.** Edit `package-lock.json` on the GitHub web UI on
`buffy/integration`, add the two lines above, and commit. Or run `npm install` on
a machine with the repo and push. Then confirm
`git hash-object package-lock.json` is `f26e13f`.

**Accepted as a gap** on 2026-12-08: the install path is green, so this is not
worth a workflow or a manual edit right now.

## 2. Nothing has been reviewed by a person yet

Every generated profile is `status: "draft"`, `reviewed: false`. That is the
intended state, not a defect — `docs/editorial.md` requires a person to read the
citations before a profile is marked `reviewed`. Until someone does, the API
reports every profile as a draft, and a caller should treat it that way.

## 3. Three citation hosts answer scripted requests with 403

`smujo.id` (Biodiversitas), `tandfonline.com` and the OGTR PDF server refuse
scripted fetches but serve the same documents to a browser. The profiles and
their notes say so where it applies; the URLs are real and reachable in a
browser. This is recorded rather than worked around.
