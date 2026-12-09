/**
 * Place search over two keyless sources.
 *
 *   - A bare 5-digit US ZIP goes to Zippopotam.us first: it answers in about
 *     0.1 s with the centre of that ZIP, which is faster than Nominatim and
 *     already names the town.
 *   - Everything else, and any ZIP that Zippopotam does not list, goes to
 *     OpenStreetMap Nominatim through lib/nominatim. That client sends the
 *     app's User-Agent and serialises calls to one per 1.1 s, per the OSM
 *     usage policy.
 *
 * A small in-memory cache (10 minutes, 64 entries) stops the same search
 * being sent twice, and an in-flight map stops a double submit doing it too.
 * A failed lookup throws: the client must say "the lookup failed", never
 * "no place found", and must never move the map to a guess.
 */
import { geocode } from "./nominatim";
import {
  centreNoteFor,
  hitFromNominatim,
  hitFromZip,
  isUsZip,
  normaliseQuery,
  type NominatimPlace,
  type PlaceHit,
  type PlaceSource,
  type ZippopotamBody,
} from "./place-search-core";

const USER_AGENT = "PhycoLens/1.0 (place search; https://github.com/cameronorr2011-beep/phycolens)";
const ZIP_URL = "https://api.zippopotam.us/us/";
const ZIP_TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 64;
const MAX_HITS = 5;

interface CacheEntry {
  at: number;
  hits: PlaceHit[];
  source: PlaceSource;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<PlaceSearch>>();

export interface PlaceSearch {
  query: string;
  hits: PlaceHit[];
  source: PlaceSource;
  cached: boolean;
  elapsedMs: number;
}

function remember(key: string, entry: CacheEntry): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, entry);
}

/**
 * The US ZIP centre. Returns null when Zippopotam has no such ZIP (HTTP 404)
 * and throws when the service could not be reached, so the caller can tell a
 * missing place from a network failure.
 */
async function zipSearch(zip: string): Promise<PlaceHit | null> {
  const response = await fetch(`${ZIP_URL}${zip}`, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    signal: AbortSignal.timeout(ZIP_TIMEOUT_MS),
    cache: "no-store",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Zippopotam answered HTTP ${response.status}`);
  const body = (await response.json()) as ZippopotamBody;
  return hitFromZip(zip, body);
}

export async function searchPlaces(raw: string): Promise<PlaceSearch> {
  const query = normaliseQuery(raw);
  const key = query.toLowerCase();

  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { query, hits: hit.hits, source: hit.source, cached: true, elapsedMs: 0 };
  }
  const pending = inflight.get(key);
  if (pending) return pending;

  const run = (async (): Promise<PlaceSearch> => {
    const started = Date.now();
    let hits: PlaceHit[] = [];
    let source: PlaceSource = "nominatim";
    let zipFailed: Error | null = null;

    if (isUsZip(query)) {
      try {
        const zip = await zipSearch(query);
        if (zip) {
          hits = [zip];
          source = "zippopotam";
        }
        // A null answer falls through to Nominatim below: OSM may know a ZIP
        // that Zippopotam lists as 404.
      } catch (error) {
        zipFailed = error as Error;
      }
    }

    if (!hits.length) {
      // Nominatim is serialised at one request per 1.1 s and carries the
      // User-Agent. This throws if the service is down; that is surfaced.
      try {
        const results = await geocode(query);
        hits = results
          .map((result) =>
            hitFromNominatim({
              name: result.name,
              displayName: result.displayName,
              lat: result.lat,
              lon: result.lon,
              type: result.type,
              bbox: result.bbox,
            } satisfies NominatimPlace),
          )
          .filter((place): place is PlaceHit => place != null)
          .slice(0, MAX_HITS);
        // A ZIP that only OSM knows is still an area, not a point.
        if (isUsZip(query)) {
          hits = hits.map((place) => ({
            ...place,
            kind: "zip",
            zoom: 12,
            centreNote: centreNoteFor("zip", place.label, null),
          }));
        }
      } catch (error) {
        // Both sources failed: say the lookup failed, never "not found".
        const reason = zipFailed ?? (error as Error);
        throw new Error(reason.message || "both place services failed");
      }
    }

    remember(key, { at: Date.now(), hits, source });
    return { query, hits, source, cached: false, elapsedMs: Date.now() - started };
  })();

  inflight.set(key, run);
  try {
    return await run;
  } finally {
    inflight.delete(key);
  }
}
