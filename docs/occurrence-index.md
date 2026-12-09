# World-wide occurrence index

The map dots used to come from `data/occurrence-clusters.json`, built from two
pages of 300 records per genus and from ten hand-picked boxes. Any record outside
those boxes was invisible, so Iceland, Russia and Africa looked empty even when
GBIF held records there.

`scripts/build-occurrence-index.mjs` rebuilds the index from GBIF's public
occurrence API. No key, account or token is used.

## What is queried

For each of the 43 target taxa in `data/target-taxa.json` (45 accepted GBIF name
keys, because two taxa resolve to two names), every request carries:

```
hasCoordinate=true
hasGeospatialIssue=false
occurrenceStatus=PRESENT
taxonKey=<accepted GBIF key>
```

Two facet queries per taxon give the country table: one for records with
coordinates, one for all records. The second number includes records GBIF holds
without coordinates; those count in a country total and never make a dot.

The map sample is one 100-record page per country that has a georeferenced
record (densest first), then up to two spread pages per country while the
per-taxon cap allows. Two pages south of 45°S catch marine records that carry no
country code. The cap is 10,000 records per taxon. GBIF paging stops at offset
100,000, so spread pages are clamped there.

This is a capped sample, not a mirror of GBIF. A cell dot is presence evidence.
No dot means no georeferenced record in that 0.5° cell for a target taxon; it
does not mean the organism is absent.

## Outputs

| File | What it holds |
| --- | --- |
| `data/gbif-cache/<taxonKey>.json.gz` | Trimmed GBIF responses per taxon: coordinates, year, dataset, country, facets, timing. A rebuild reads this cache and makes no GBIF requests. |
| `public/occurrence-index.json` | The served index: 0.5° cells `[latIndex, lonIndex, count, taxon, country]`, country totals, taxon list, country bounding boxes. |
| `data/occurrence-index.meta.json` | Build report: filters, caps, per-taxon fetch time and page count, GBIF totals, file sizes, coverage counts. |

The served index is generated. Rebuild it with `npm run build:occurrences` (or `node scripts/build-occurrence-index.mjs`) after changing taxa, caps or filters. The generated files are not committed to the feature branch.

## Build

```
npm run build:occurrences            # uses the cache where it exists
npm run build:occurrences -- --refresh
npm run build:occurrences -- --only karenia,tripos
```

A full cold build makes about one small request per country per taxon. GBIF
rate-limits those requests; the script retries 429/5xx with a growing wait and
reports the retry count in the metadata. Each request opens a new connection,
because GBIF throttles a reused connection sooner (measured: 15 requests on new
connections at 1 s spacing all returned 200).

When the limit still stops a full sweep, `GBIF_PRIORITY_COUNTRIES=IS,GL,RU,...`
samples only those countries for the rest of the run. Country totals are still
taken from the full facet, and `fetch.priorityCountries` in each cache records
exactly which countries were sampled. A later run without the variable fills the
missing countries; cached taxa are not fetched again.

## Serving the map

The page fetches `occurrence-index.json` once. `lib/occurrence-index.ts` keeps
only cells inside the current view: the top 900 cells at zoom below 3.5, the top
3,000 below zoom 5, and up to 12,000 above. One dot is drawn per 0.5° cell, sized
by the cell count, with the count printed from zoom 5.2. The index file itself is
the payload, kept under the 2 MB gzipped budget.

## Country totals

The country line on the map uses `countryAt()`: the smallest country bounding box
that contains the map centre. Bounding boxes come from Natural Earth 110m
(public domain) and are approximate at borders. The line reports GBIF counts for
the whole country, not the sample, and shows how many of those records have
coordinates.
