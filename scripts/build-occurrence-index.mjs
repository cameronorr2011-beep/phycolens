#!/usr/bin/env node
/**
 * Build a world-wide occurrence index for the 43 target taxa from GBIF.
 *
 * The old map index came from data/occurrence-clusters.json, which was built
 * from two pages of 300 records per genus and from ten hand-picked boxes. Any
 * record outside those boxes was invisible, so Iceland, Russia and Africa looked
 * empty even when GBIF holds records there.
 *
 * This build asks GBIF per taxon and per country instead:
 *
 *   1. one facet query for every country that holds a georeferenced record,
 *      plus one facet query for every country including records without
 *      coordinates (the honest country totals);
 *   2. one small page per country (100 records) so a rare country cannot be
 *      crowded out by a dense one, then extra pages spread through a country's
 *      result set while the per-taxon cap allows;
 *   3. one Southern Ocean pass, because marine records often carry no country.
 *
 * Filters, every request: hasCoordinate=true, hasGeospatialIssue=false,
 * occurrenceStatus=PRESENT, taxonKey = the accepted GBIF key.
 *
 * Every taxon's trimmed response is cached under data/gbif-cache/<key>.json.gz,
 * so a rebuild reads the cache and does not touch GBIF. Pass --refresh to
 * ignore the cache.
 *
 * Outputs:
 *   data/gbif-cache/*.json.gz          cached trimmed GBIF responses
 *   public/occurrence-index.json       grid + country totals + taxa (served)
 *   data/occurrence-index.meta.json    build report: per-taxon time, requests,
 *                                      totals, file sizes, coverage checks
 *
 * Usage:
 *   node scripts/build-occurrence-index.mjs
 *   node scripts/build-occurrence-index.mjs --refresh
 *   node scripts/build-occurrence-index.mjs --only karenia,tripos
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import https from "node:https";
import { gunzipSync, gzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(fileURLToPath(import.meta.url), "..");
const root = resolve(here, "..");
process.chdir(root);

const GBIF = "https://api.gbif.org/v1";
const UA = "PhycoLens/0.1 (microalgae occurrence index; https://orrbiologicals.com)";
const TAXA_FILE = "data/target-taxa.json";
const CACHE_DIR = "data/gbif-cache";
const INDEX_FILE = "public/occurrence-index.json";
const META_FILE = "data/occurrence-index.meta.json";

const CELL_DEG = 0.5;
const PER_TAXON_CAP = 10_000; // records kept per taxon
const COUNTRY_PAGE = 100; // first page per country: every country gets a point
const CONCURRENCY = Number(process.env.GBIF_CONCURRENCY ?? 3);
const REQUEST_GAP_MS = Number(process.env.GBIF_GAP_MS ?? 350);
// GBIF throttles sustained bursts. Coordinate a shared pause so four workers do
// not each keep retrying into the same limit.
let blockedUntil = 0;
const CACHE_VERSION = 2;
const OFFSET_MAX = 99_000; // GBIF paging stops at 100,000
const SOUTH = { south: -90, west: -180, north: -45, east: 180, key: "southern-ocean" };

const args = process.argv.slice(2);
const REFRESH = args.includes("--refresh");
const CACHED_ONLY = args.includes("--cached-only");
// Optional throttle escape hatch: sample only these countries (plus the
// Southern Ocean) for every taxon. Used when GBIF limits a full sweep.
const PRIORITY = process.env.GBIF_PRIORITY_COUNTRIES
  ? new Set(process.env.GBIF_PRIORITY_COUNTRIES.split(",").map((s) => s.trim()).filter(Boolean))
  : null;
const onlyArg = args.indexOf("--only");
const ONLY = onlyArg >= 0 ? new Set((args[onlyArg + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();

function loadTaxa() {
  const raw = JSON.parse(readFileSync(TAXA_FILE, "utf8"));
  const taxa = [];
  const seen = new Set();
  for (const target of raw.taxa ?? []) {
    if (ONLY && !ONLY.has(target.key)) continue;
    for (const entry of target.resolved ?? []) {
      if (entry.source !== "GBIF" || entry.status !== "resolved" || entry.usageKey == null) continue;
      const usageKey = entry.usageKey;
      if (seen.has(usageKey)) continue;
      seen.add(usageKey);
      taxa.push({
        targetKey: target.key,
        label: target.label,
        name: entry.name,
        usageKey,
        globalRecords: entry.total ?? 0,
      });
    }
  }
  return { taxa, resolvedAt: raw.generatedAt };
}

let requestCount = 0;
let rateLimitHits = 0;

/**
 * One request on one fresh connection.
 *
 * GBIF answers a reused keep-alive connection with 429 far sooner than a new
 * connection, so the harvester opens a new one per request. Measured: 15
 * sequential requests on fresh connections at 1 s spacing returned 200/15.
 */
function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { agent: false, headers: { Accept: "application/json", "User-Agent": UA, "Accept-Encoding": "identity" } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: body }));
      },
    );
    req.setTimeout(40_000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

async function gbifJson(url, tries = 6) {
  let lastErr = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const wait = blockedUntil - Date.now();
    if (wait > 0) await sleep(Math.min(wait, 30_000));
    await sleep(REQUEST_GAP_MS);
    requestCount += 1;
    const started = Date.now();
    try {
      const res = await httpGet(url);
      const text = res.text;
      if (res.status === 429 || res.status === 503 || res.status === 500) {
        rateLimitHits += 1;
        const retryAfter = Number(res.headers["retry-after"]);
        const wait = Math.max(Number.isFinite(retryAfter) ? retryAfter * 1000 : 0, 4000 * attempt);
        blockedUntil = Math.max(blockedUntil, Date.now() + wait);
        console.warn(`    ! HTTP ${res.status}, pause ${Math.round(wait / 1000)} s (attempt ${attempt}/${tries})`);
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      if (res.status < 200 || res.status >= 300) return { error: new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`) };
      return { json: JSON.parse(text), ms: Date.now() - started };
    } catch (err) {
      lastErr = err;
      await sleep(1500 * attempt);
    }
  }
  return { error: lastErr ?? new Error("request failed") };
}

/** Run jobs with a small fixed concurrency. Order of results is preserved. */
async function pool(items, worker, size = CONCURRENCY) {
  const out = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const i = next++;
      out[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
  return out;
}

const trimRecord = (r, datasetIdx, countryIdx) => {
  const lat = typeof r.decimalLatitude === "number" ? r.decimalLatitude : null;
  const lon = typeof r.decimalLongitude === "number" ? r.decimalLongitude : null;
  if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return [
    Math.round(lat * 1e4) / 1e4,
    Math.round(lon * 1e4) / 1e4,
    typeof r.year === "number" ? r.year : null,
    datasetIdx,
    countryIdx,
  ];
};

function pageUrl(taxonKey, country, offset, southern) {
  const p = new URLSearchParams({
    taxonKey: String(taxonKey),
    hasCoordinate: "true",
    hasGeospatialIssue: "false",
    occurrenceStatus: "PRESENT",
    limit: String(COUNTRY_PAGE),
    offset: String(Math.max(0, Math.min(OFFSET_MAX, offset))),
  });
  if (country) p.set("country", country);
  if (southern) {
    p.set("decimalLatitude", `${SOUTH.south},${SOUTH.north}`);
    p.set("decimalLongitude", `${SOUTH.west},${SOUTH.east}`);
  }
  return `${GBIF}/occurrence/search?${p.toString()}`;
}

async function fetchTaxon(taxon) {
  const started = Date.now();
  const key = taxon.usageKey;
  const base = `${GBIF}/occurrence/search?taxonKey=${key}&occurrenceStatus=PRESENT&limit=0`;
  const filter = "hasCoordinate=true&hasGeospatialIssue=false";

  // Two cheap facet queries: all records (country totals) and georeferenced
  // records (what may become a dot).
  const coordFacet = await gbifJson(`${base}&${filter}&facet=country&facetLimit=1000`);
  if (coordFacet.error) throw new Error(`${taxon.name}: coordinate facet failed: ${coordFacet.error.message}`);
  const allFacet = await gbifJson(`${base}&facet=country&facetLimit=1000`);
  if (allFacet.error) throw new Error(`${taxon.name}: total facet failed: ${allFacet.error.message}`);

  const coordCounts = new Map();
  for (const c of coordFacet.json.facets?.[0]?.counts ?? []) coordCounts.set(c.name, c.count);
  const allCounts = new Map();
  for (const c of allFacet.json.facets?.[0]?.counts ?? []) allCounts.set(c.name, c.count);

  const countries = [...cordCodes(coordCounts, allCounts)].map((code) => ({
    code,
    all: allCounts.get(code) ?? 0,
    coord: coordCounts.get(code) ?? 0,
  }));

  const datasets = [];
  const datasetIdx = new Map();
  const records = [];
  const countryIdx = new Map();
  const countryName = new Map();

  const addRecords = (json, code) => {
    let countryI = null;
    if (code) {
      if (!countryIdx.has(code)) {
        countryIdx.set(code, countryIdx.size);
        countryName.set(code, code);
      }
      countryI = countryIdx.get(code);
    }
    let added = 0;
    for (const r of json.results ?? []) {
      const ds = r.datasetKey ?? null;
      let dsI = null;
      if (ds) {
        if (!datasetIdx.has(ds)) {
          datasetIdx.set(ds, datasets.length);
          datasets.push(ds);
        }
        dsI = datasetIdx.get(ds);
      }
      const rec = trimRecord(r, dsI, countryI);
      if (rec) {
        records.push(rec);
        added += 1;
      }
    }
    return added;
  };

  // Page 1 for every country that has a georeferenced record, densest first so
  // a cap stop still leaves the biggest populations represented.
  const sorted = [...countries].sort((a, b) => b.coord - a.coord);
  const tasks = [];
  const wanted = sorted.filter((c) => !PRIORITY || PRIORITY.has(c.code));
  for (const c of wanted) tasks.push({ kind: "country", code: c.code, offset: 0, round: 0 });
  if (!PRIORITY) {
    for (const c of sorted) {
      if (c.coord > COUNTRY_PAGE) tasks.push({ kind: "country", code: c.code, offset: Math.min(c.coord - COUNTRY_PAGE, Math.floor(c.coord / 2)), round: 1 });
      if (c.coord > COUNTRY_PAGE * 4) tasks.push({ kind: "country", code: c.code, offset: Math.min(c.coord - COUNTRY_PAGE, Math.floor(c.coord * 0.85)), round: 2 });
    }
  }
  // Southern Ocean: records with coordinates but no country code are common in
  // the Southern Ocean and would never appear in a country query.
  for (let i = 0; i < 2; i++) tasks.push({ kind: "south", code: null, offset: i * 5000, round: i });

  tasks.sort((a, b) => a.round - b.round || (b.kind === "country" ? 0 : -1));
  let pagesFetched = 0;
  let errors = 0;
  await pool(
    tasks,
    async (task) => {
      if (records.length >= PER_TAXON_CAP) return;
      const url = pageUrl(key, task.code, task.offset, task.kind === "south");
      const out = await gbifJson(url);
      if (out.error) {
        errors += 1;
        console.warn(`    ! ${taxon.name} ${task.code ?? "SOUTH"}: ${out.error.message}`);
        return;
      }
      pagesFetched += 1;
      addRecords(out.json, task.code);
    },
    CONCURRENCY,
  );

  const kept = records.slice(0, PER_TAXON_CAP);
  const payload = {
    cacheVersion: CACHE_VERSION,
    generatedAt: now(),
    filters: ["hasCoordinate=true", "hasGeospatialIssue=false", "occurrenceStatus=PRESENT", `limit=${COUNTRY_PAGE}`, PRIORITY ? "priority countries only (GBIF throttling)" : "one page per country + spread pages"],
    taxon: { ...taxon, totalCoord: coordFacet.json.count ?? 0, totalAll: allFacet.json.count ?? 0 },
    countries,
    datasets,
    countryCodes: [...countryIdx.entries()].sort((a, b) => a[1] - b[1]).map(([code]) => code),
    records: kept,
    fetch: { ms: Date.now() - started, pages: pagesFetched, tasks: tasks.length, errors, priorityCountries: PRIORITY ? [...PRIORITY] : null },
  };
  return payload;
}

/** All country codes GBIF reports, coord or not. */
function* cordCodes(coordCounts, allCounts) {
  const set = new Set([...coordCounts.keys(), ...allCounts.keys()]);
  for (const code of [...set].sort()) {
    if (!/^[A-Z]{2}$/.test(code) && code !== "AQ") continue;
    yield code;
  }
}

function cachePath(usageKey) {
  return join(CACHE_DIR, `${usageKey}.json.gz`);
}

function readCache(usageKey) {
  const p = cachePath(usageKey);
  if (!existsSync(p)) return null;
  try {
    const payload = JSON.parse(gunzipSync(readFileSync(p)).toString("utf8"));
    if (payload.cacheVersion !== CACHE_VERSION) return null;
    return payload;
  } catch {
    return null;
  }
}

function writeCache(usageKey, payload) {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(cachePath(usageKey), gzipSync(Buffer.from(JSON.stringify(payload)), { level: 9 }));
}

/** Country labels without a network call. */
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
function countryName(code) {
  if (code === "AQ") return "Antarctica";
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Bounding boxes for country labels. Natural Earth 110m is public domain and
 * keyless; the boxes are stored in the index so the panel can name the country
 * at the map centre without a geocoder.
 */
async function countryExtents() {
  const p = "data/country-extents.json";
  if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
  const url = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson";
  console.log("Fetching country bounding boxes (Natural Earth 110m, public domain)…");
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`country extents: HTTP ${res.status}`);
  const geo = await res.json();
  const out = [];
  for (const f of geo.features ?? []) {
    const code = f.properties?.ISO_A2 ?? f.properties?.iso_a2 ?? f.properties?.WB_A2;
    if (!code || code === "-99") continue;
    let w = 180, s = 90, e = -180, n = -90;
    const walk = (c) => {
      if (typeof c[0] === "number") {
        w = Math.min(w, c[0]); e = Math.max(e, c[0]);
        s = Math.min(s, c[1]); n = Math.max(n, c[1]);
      } else for (const x of c) walk(x);
    };
    walk(f.geometry?.coordinates ?? []);
    if (!(e > w) || !(n > s)) continue;
    out.push({ code, name: countryName(code), b: [round(w), round(s), round(e), round(n)] });
  }
  // Merge duplicates (Natural Earth splits some countries into several parts).
  const merged = new Map();
  for (const x of out) {
    const prev = merged.get(x.code);
    if (!prev) merged.set(x.code, { ...x });
    else {
      prev.b = [
        Math.min(prev.b[0], x.b[0]),
        Math.min(prev.b[1], x.b[1]),
        Math.max(prev.b[2], x.b[2]),
        Math.max(prev.b[3], x.b[3]),
      ];
    }
  }
  const list = [...merged.values()].sort((a, b) => (b.b[2] - b.b[0]) * (b.b[3] - b.b[1]) - (a.b[2] - a.b[0]) * (a.b[3] - a.b[1]));
  writeFileSync(p, `${JSON.stringify(list)}\n`);
  return list;
}
const round = (v) => Math.round(v * 1000) / 1000;

function buildIndex(payloads, extents) {
  const taxa = payloads.map((p, i) => ({ i, key: p.taxon.targetKey, label: p.taxon.label, name: p.taxon.name, usageKey: p.taxon.usageKey }));
  const countries = new Map();
  for (const p of payloads) {
    for (const c of p.countries) {
      if (!countries.has(c.code)) countries.set(c.code, { code: c.code, records: 0, withCoordinates: 0, taxa: 0 });
      const row = countries.get(c.code);
      row.records += c.all;
      row.withCoordinates += c.coord;
      if (c.all > 0) row.taxa += 1;
    }
  }
  const countryList = [...countries.values()].filter((c) => c.records > 0 || c.withCoordinates > 0).sort((a, b) => b.records - a.records);
  const countryI = new Map(countryList.map((c, i) => [c.code, i]));

  // 0.5° cells: only records with coordinates enter this map, by design.
  const cells = new Map();
  for (let ti = 0; ti < payloads.length; ti++) {
    const p = payloads[ti];
    for (const r of p.records) {
      const [lat, lon, , , ci] = r;
      const la = Math.min(359, Math.max(0, Math.floor((lat + 90) / CELL_DEG)));
      const lo = Math.min(719, Math.max(0, Math.floor((lon + 180) / CELL_DEG)));
      const k = la * 720 + lo;
      let cell = cells.get(k);
      if (!cell) {
        cell = { la, lo, n: 0, taxon: new Map(), country: new Map() };
        cells.set(k, cell);
      }
      cell.n += 1;
      cell.taxon.set(ti, (cell.taxon.get(ti) ?? 0) + 1);
      const code = ci == null ? null : p.countryCodes[ci];
      if (code != null) cell.country.set(countryI.get(code), (cell.country.get(countryI.get(code)) ?? 0) + 1);
    }
  }
  const topKey = (m) => {
    let best = -1, bestN = -1;
    for (const [k, n] of m) if (n > bestN) { best = k; bestN = n; }
    return best;
  };
  const grid = [...cells.values()]
    .map((c) => [c.la, c.lo, c.n, topKey(c.taxon), topKey(c.country)])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  return {
    v: 1,
    generatedAt: now(),
    cellDeg: CELL_DEG,
    note: "One dot per 0.5° cell. A dot means at least one GBIF record with coordinates for a target taxon. Country records without coordinates count in the country table but never make a dot.",
    taxa: taxa.map((t) => ({ key: t.key, label: t.label, name: t.name, usageKey: t.usageKey })),
    countries: countryList.map((c) => ({ code: c.code, name: countryName(c.code), records: c.records, withCoordinates: c.withCoordinates, taxa: c.taxa })),
    extents,
    cells: grid,
  };
}

function bboxStats(index, bbox) {
  let records = 0, cells = 0;
  const taxa = new Set();
  for (const [la, lo, n, ti] of index.cells) {
    const lat = (la + 0.5) * CELL_DEG - 90;
    const lon = (lo + 0.5) * CELL_DEG - 180;
    if (lat < bbox.south || lat > bbox.north || lon < bbox.west || lon > bbox.east) continue;
    cells += 1;
    records += n;
    taxa.add(ti);
  }
  return { bbox, cells, records, taxa: taxa.size };
}

const VERIFY_BOXES = {
  iceland: { south: 63, west: -25, north: 67, east: -13 },
  greenland: { south: 59, west: -73, north: 84, east: -11 },
  "russia-west": { south: 55, west: 19, north: 82, east: 60 },
  "russia-far-east": { south: 45, west: 100, north: 72, east: 180 },
  chad: { south: 7, west: 13, north: 24, east: 24 },
  namibia: { south: -29, west: 11, north: -16, east: 26 },
  "new-zealand": { south: -48, west: 166, north: -34, east: 179 },
  patagonia: { south: -55, west: -76, north: -38, east: -62 },
  "southern-ocean": { south: -90, west: -180, north: -45, east: 180 },
};

async function main() {
  const { taxa, resolvedAt } = loadTaxa();
  if (!taxa.length) {
    console.error("No GBIF taxa to build. Check data/target-taxa.json and --only.");
    process.exit(1);
  }
  mkdirSync("public", { recursive: true });
  mkdirSync(CACHE_DIR, { recursive: true });
  console.log(`Building occurrence index for ${taxa.length} GBIF taxa (cache ${REFRESH ? "ignored" : "on"}, cap ${PER_TAXON_CAP}/taxon)\n`);

  const payloads = [];
  for (let i = 0; i < taxa.length; i++) {
    const taxon = taxa[i];
    const fromCache = !REFRESH ? readCache(taxon.usageKey) : null;
    if (fromCache) {
      payloads.push(fromCache);
      console.log(`  [${i + 1}/${taxa.length}] ${taxon.name.padEnd(18)} cache: ${fromCache.records.length} records, ${fromCache.countries.length} countries, fetched ${fromCache.fetch.ms} ms`);
      continue;
    }
    if (CACHED_ONLY) {
      console.log(`  [${i + 1}/${taxa.length}] ${taxon.name.padEnd(18)} no cache, skipped (--cached-only)`);
      continue;
    }
    process.stdout.write(`  [${i + 1}/${taxa.length}] ${taxon.name.padEnd(18)} `);
    try {
      const payload = await fetchTaxon(taxon);
      writeCache(taxon.usageKey, payload);
      payloads.push(payload);
      console.log(`${payload.records.length} records, ${payload.countries.length} countries, ${payload.fetch.pages} pages, ${payload.fetch.ms} ms`);
    } catch (err) {
      console.error(`FAILED: ${err.message}`);
      const stale = readCache(taxon.usageKey);
      if (stale) {
        console.error("  using stale cache for this taxon");
        payloads.push(stale);
      }
    }
  }

  if (!payloads.length) {
    console.error("No taxon payloads. Nothing written.");
    process.exit(1);
  }

  const extents = await countryExtents();
  const index = buildIndex(payloads, extents);
  const json = JSON.stringify(index);
  writeFileSync(INDEX_FILE, json);
  const gz = gzipSync(Buffer.from(json), { level: 9 });

  const cacheFiles = readdirSync(CACHE_DIR).filter((f) => f.endsWith(".json.gz"));
  const cacheBytes = cacheFiles.reduce((sum, f) => sum + readFileSync(join(CACHE_DIR, f)).length, 0);

  const coverage = Object.fromEntries(Object.entries(VERIFY_BOXES).map(([k, b]) => [k, bboxStats(index, b)]));
  const taxaWithRecords = payloads.filter((p) => p.records.length > 0).length;
  const totalRecords = payloads.reduce((sum, p) => sum + p.records.length, 0);

  const meta = {
    generatedAt: now(),
    command: "node scripts/build-occurrence-index.mjs" + (REFRESH ? " --refresh" : ""),
    source: "GBIF occurrence API (keyless, no account)",
    filters: ["hasCoordinate=true", "hasGeospatialIssue=false", "occurrenceStatus=PRESENT", "taxonKey = accepted GBIF key"],
    sampling: {
      perTaxonCap: PER_TAXON_CAP,
      countryPage: COUNTRY_PAGE,
      strategy: "one 100-record page per country (densest first), then up to two spread pages per country while the cap allows; two Southern Ocean pages per taxon; GBIF offset capped at 99,000",
      caveat: "This is a capped sample of GBIF, not a mirror. Country totals below are GBIF counts, not sample sizes.",

    },
    cache: { dir: CACHE_DIR, files: cacheFiles.length, bytes: cacheBytes, version: CACHE_VERSION },
    indexPath: INDEX_FILE,
    sizes: { jsonBytes: Buffer.byteLength(json), gzipBytes: gz.length, cellCount: index.cells.length, countries: index.countries.length },
    totals: { taxaQueried: payloads.length, taxaWithAtLeastOneRecord: taxaWithRecords, recordsKept: totalRecords },
    coverage,
    taxa: payloads.map((p) => ({
      key: p.taxon.targetKey,
      label: p.taxon.label,
      name: p.taxon.name,
      usageKey: p.taxon.usageKey,
      gbifRecordsAll: p.taxon.totalAll,
      gbifRecordsWithCoordinates: p.taxon.totalCoord,
      recordsKept: p.records.length,
      countriesWithCoordinates: p.countries.filter((c) => c.coord > 0).length,
      fetchMs: p.fetch.ms,
      pages: p.fetch.pages,
      requestErrors: p.fetch.errors,
      priorityCountries: p.fetch.priorityCountries ?? null,
      fetchedAt: p.generatedAt,
    })),
    taxonomySource: { file: TAXA_FILE, generatedAt: resolvedAt },
    notes: [
      "A cell dot means at least one GBIF record with coordinates. No dot means no georeferenced record in that 0.5° cell for a target taxon; it is not a claim that the organism is absent.",
      "Country totals include records without coordinates, as GBIF reports them. The withCoordinates number is the part that may appear on the map.",
      "Per-taxon cap binds: dense taxa keep a sample, so cell dots are presence evidence, not full density.",
    ],
  };
  writeFileSync(META_FILE, `${JSON.stringify(meta, null, 2)}\n`);

  console.log(`\nIndex: ${INDEX_FILE}`);
  console.log(`  ${(Buffer.byteLength(json) / 1e6).toFixed(2)} MB JSON, ${(gz.length / 1e6).toFixed(2)} MB gzip, ${index.cells.length} cells, ${index.countries.length} countries`);
  console.log(`  ${totalRecords} records kept; ${taxaWithRecords}/${payloads.length} taxa with at least one record`);
  console.log(`  cache: ${cacheFiles.length} files, ${(cacheBytes / 1e6).toFixed(2)} MB; ${requestCount} HTTP requests, ${rateLimitHits} rate-limit retries`);
  console.log("\nCoverage:");
  for (const [k, v] of Object.entries(coverage)) console.log(`  ${k.padEnd(16)} cells=${String(v.cells).padStart(5)} records=${String(v.records).padStart(6)} taxa=${v.taxa}`);
  const topCountries = index.countries.slice(0, 10).map((c) => `${c.code}:${c.records}`).join(" ");
  console.log(`\nTop countries (all records): ${topCountries}`);
  for (const code of ["IS", "GL", "RU", "TD", "NA", "NZ", "AR", "CL", "AQ"]) {
    const c = index.countries.find((x) => x.code === code);
    console.log(`  ${code} ${(c?.name ?? "?").padEnd(20)} all=${String(c?.records ?? 0).padStart(7)} withCoords=${String(c?.withCoordinates ?? 0).padStart(7)}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
