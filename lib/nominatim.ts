/**
 * Nominatim client, serialised per isolate.
 *
 * OSM's usage policy asks for at most one request per second and an identifying
 * User-Agent. Search fires on submit, never on keystroke. A reverse lookup uses
 * layer=natural: without it, a point in Lake Tahoe resolves to Placer County.
 */
const USER_AGENT =
  "PhycoLens/1.0 (water-body map; https://github.com/cameronorr2011-beep/phycolens)";

let queue: Promise<unknown> = Promise.resolve();
let lastCall = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function nominatim<T>(pathname: string, params: Record<string, string>, timeoutMs = 12_000): Promise<T> {
  const task = async () => {
    const wait = Math.max(0, 1100 - (Date.now() - lastCall));
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();

    const url = new URL(pathname, "https://nominatim.openstreetmap.org");
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    // A timeout is a plain, soft failure for the caller to report. It must not
    // hold the whole click or become a 500. The race matters as well as the
    // abort: nothing here may wait on an answer that never comes.
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`Nominatim did not answer within ${timeoutMs / 1000} s`));
      }, timeoutMs);
    });
    expired.catch(() => undefined);
    let response: Response;
    try {
      response = await Promise.race([
        fetch(url, {
          headers: { "user-agent": USER_AGENT, accept: "application/json", "accept-language": "en" },
          signal: controller.signal,
          cache: "no-store",
        }),
        expired,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!response.ok) throw new Error(`Nominatim answered HTTP ${response.status}`);
    return (await response.json()) as T;
  };

  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run as Promise<T>;
}

export interface GeocodePolygon {
  type: "Polygon" | "MultiPolygon";
  coordinates: number[][][] | number[][][][];
}

export interface GeocodeResult {
  id: number;
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  category: string;
  type: string;
  bbox: [number, number, number, number] | null;
  /** The place boundary when Nominatim has one; null for point-only results. */
  geojson: GeocodePolygon | null;
}

interface RawGeocode {
  place_id: number;
  display_name: string;
  name?: string;
  lat: string;
  lon: string;
  category: string;
  type: string;
  boundingbox?: [string, string, string, string];
  geojson?: { type?: string; coordinates?: unknown };
}

export async function geocode(query: string): Promise<GeocodeResult[]> {
  const results = await nominatim<RawGeocode[]>("/search", {
    q: query,
    format: "jsonv2",
    limit: "6",
    addressdetails: "1",
    "accept-language": "en",
    polygon_geojson: "1",
    polygon_threshold: "0.01",
  });
  return (Array.isArray(results) ? results : []).map((result) => ({
    id: result.place_id,
    name: result.name || result.display_name.split(",")[0],
    displayName: result.display_name,
    lat: Number(result.lat),
    lon: Number(result.lon),
    category: result.category,
    type: result.type,
    bbox: result.boundingbox?.map(Number) as [number, number, number, number] | undefined ?? null,
    geojson:
      result.geojson &&
      (result.geojson.type === "Polygon" || result.geojson.type === "MultiPolygon") &&
      Array.isArray(result.geojson.coordinates)
        ? (result.geojson as GeocodePolygon)
        : null,
  }));
}

export interface RawWaterReverse {
  osm_type?: string;
  osm_id?: number;
  category?: string;
  type?: string;
  name?: string;
  display_name?: string;
  namedetails?: Record<string, string>;
  extratags?: Record<string, string>;
  geojson?: { type?: string; coordinates?: unknown };
}

/** The reverse water lookup, with a 3 s cap so one slow answer cannot hold a click. */
export async function reverseWater(lat: number, lon: number, timeoutMs = 3000): Promise<RawWaterReverse> {
  return nominatim<RawWaterReverse>(
    "/reverse",
    {
      format: "jsonv2",
      lat: String(lat),
      lon: String(lon),
      layer: "natural",
      zoom: "14",
      polygon_geojson: "1",
      extratags: "1",
      addressdetails: "0",
      "accept-language": "en",
    },
    timeoutMs,
  );
}
