# Imagery evidence, captured 2026-12-08

Evidence for the claims in [`../imagery-sources.md`](../imagery-sources.md).
Each file names the request that produced it, so a reviewer can fetch the same
bytes and compare.

- `earth-search-query-mendota.json` - trimmed `POST /v1/search` response for the
  Lake Mendota box: 20 matches, newest item `S2B_15TYH_20261128_0_L2A`.
- `earth-search-item-S2B_15TYH_20261128_0_L2A.json` - trimmed STAC item with the
  `visual` (TCI) and `scl` asset hrefs and `proj:epsg: 32615`.
- `sentinel-cogs-TCI-first-256-bytes.txt` - the first 256 bytes of `TCI.tif` from
  a `Range: bytes=0-1023` request (206, 1,024 bytes of a 337,949,610-byte file).
- `sentinel2-truecolour-mendota-2026-11-28-thumb96.png` - 96 px preview of the
  512 px crop the layer draws (full crop 289,433 B, not committed).
- `api-imagery-mendota.json` - `status: "scene"`: 9.6 % scene cloud, 100 % clear
  over the box, 10.4 days old so `stale: true`, plus the image URL and gain.
- `api-imagery-mendota-no-scene.json` - `status: "no_scene"` for an equatorial
  Atlantic box, with the range searched and no older scene substituted.
- `api-imagery-amazon-too-cloudy.json` - candidate 1 rejected at 20.7 % clear,
  candidate 2 used at 64.2 % clear.
- `http-headers.txt` - response headers for the Esri tile, the GIBS tile (200 and
  404), the Earth Search item, the COG range request and the local PNG.

Hashes of the artefacts that are too large to commit (re-fetch and compare):

- 512 px PNG crop: 289,433 B, sha256
  `18a9bd05fe5721d818845c2474b619bb6e180ddada340d5e36ef97355530f4c0`
- NASA GIBS MODIS tile 2026-12-01 z3/y3/x2: 22,261 B, sha256
  `750908dcca4e1e87b54bc114832583e6993f828f8b2eeae56924478c88fb3e6d`
- Esri World_Imagery tile z12/y1508/x1033: 15,764 B, sha256
  `a476ac379088677124e38e56a245a16da7e86349a9faca9a0ceeea16e4f8ad35`
