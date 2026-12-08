/**
 * Global water coverage from OSM vector tiles.
 *
 * The previous approach called Overpass once per viewport, which timed out and
 * rate-limited constantly. Vector tiles solve that properly: the planet is
 * pre-rendered into a static pyramid, so "what water exists here" is N tile
 * GETs with no query server to overload.
 *
 * Verified source (see docs/water.md for the request transcript):
 *   OpenFreeMap planet build → OpenMapTiles schema
 *   layers: water (class: ocean|lake|river|pond, intermittent: 0|1),
 *           water_name (names), waterway (rivers/streams as lines)
 *   zooms 0–14, ODbL (OpenStreetMap), no key, no account.
 *
 * Third-party alternative also verified: VersaTiles (Shortbread schema). It
 * carries water too but collapses every polygon to `kind=water`, so it cannot
 * tell a lake from a river; we keep it as a documented fallback only.
 */
import Pbf from "pbf";
import { VectorTile } from "@mapbox/vector-tile";
import type { VectorTileFeature } from "@mapbox/vector-tile";
import {
  bboxContainsPoint,
  bboxIntersects,
  bboxOfRings,
  ringAreaM2,
  tilePointToLonLat,
  tileRangeForBBox,
  zoomForBBox,
} from "./bbox";
import type { BBox, CapReport, Provenance, WaterBody, WaterClass } from "./types";

export interface OsmSourceConfig {
  id: string;
  name: string;
  tileJsonUrl: string;
  /** Absolute URL origin, used to resolve relative tile templates. */
  origin: string;
  layers: { polygons: string; lines: string; labels: string };
  licence: string;
  attribution: string;
  /** Whether polygon `class` distinguishes ocean/lake/river/pond. */
  distinguishesClasses: boolean;
}

export const OPENFREEMAP: OsmSourceConfig = {
  id: "openfreemap-osm",
  name: "OpenFreeMap planet (OpenMapTiles schema)",
  tileJsonUrl: "https://tiles.openfreemap.org/planet",
  origin: "https://tiles.openfreemap.org",
  layers: { polygons: "water", lines: "waterway", labels: "water_name" },
  licence: "ODbL 1.0 — © OpenStreetMap contributors, tiles © OpenFreeMap",
  attribution: "OpenFreeMap, OpenMapTiles, OpenStreetMap",
  distinguishesClasses: true,
};

export const VERSATILES: OsmSourceConfig = {
  id: "versatiles-osm",
  name: "VersaTiles OSM (Shortbread schema)",
  tileJsonUrl: "https://tiles.versatiles.org/tiles/osm/tiles.json",
  origin: "https://tiles.versatiles.org",
  layers: { polygons: "water_polygons", lines: "water_lines", labels: "water_polygons_labels" },
  licence: "ODbL 1.0 — © OpenStreetMap contributors",
  attribution: "VersaTiles, OpenStreetMap",
  distinguishesClasses: false,
};

export interface ResolvedTileSource {
  config: OsmSourceConfig;
  tiles: string;
  minZoom: number;
  maxZoom: number;
  attribution: string;
  resolvedAt: string;
}

interface CacheEntry {
  value: ResolvedTileSource;
  expires: number;
}
const sourceCache = new Map<string, CacheEntry>();
const SOURCE_TTL_MS = 60 * 60 * 1000;

/** Reads the TileJSON so the build id, zooms and attribution are never hard-coded. */
export async function resolveTileSource(config: OsmSourceConfig = OPENFREEMAP): Promise<ResolvedTileSource> {
  const hit = sourceCache.get(config.id);
  if (hit && hit.expires > Date.now()) return hit.value;

  const res = await fetch(config.tileJsonUrl, {
    headers: { "user-agent": "PhycoLens/1.0 water tile index" },
  });
  if (!res.ok) throw new Error(`${config.name} TileJSON returned HTTP ${res.status}`);
  const json: any = await res.json();
  const template: string | undefined = json.tiles?.[0];
  if (!template) throw new Error(`${config.name} TileJSON has no tile template`);
  const value: ResolvedTileSource = {
    config,
    tiles: template.startsWith("http") ? template : `${config.origin}${template.startsWith("/") ? "" : "/"}${template}`,
    minZoom: Number(json.minzoom ?? 0),
    maxZoom: Number(json.maxzoom ?? 14),
    attribution: String(json.attribution ?? config.attribution),
    resolvedAt: new Date().toISOString(),
  };
  sourceCache.set(config.id, { value, expires: Date.now() + SOURCE_TTL_MS });
  return value;
}

const CLASS_MAP: Record<string, WaterClass> = {
  ocean: "ocean",
  sea: "ocean",
  lake: "lake",
  river: "river",
  pond: "pond",
  reservoir: "reservoir",
  canal: "canal",
  stream: "stream",
  ditch: "ditch",
  drain: "drain",
  water: "lake",
};

function classify(raw: unknown): WaterClass {
  if (typeof raw !== "string") return "unknown";
  return CLASS_MAP[raw.toLowerCase()] ?? "unknown";
}

function tileUrlFromTemplate(template: string, z: number, x: number, y: number): string {
  return template
    .replace("{z}", String(z))
    .replace("{x}", String(x))
    .replace("{y}", String(y))
    .replace("{ratio}", "@1x")
    .replace("{-y}", String(y));
}

function ringCentroid(ring: [number, number][]): { lat: number; lon: number } {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [x0, y0] = ring[j];
    const [x1, y1] = ring[i];
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (Math.abs(a) < 1e-12) {
    const b = ring.reduce((acc, p) => ({ lon: acc.lon + p[0], lat: acc.lat + p[1] }), { lon: 0, lat: 0 });
    return { lon: b.lon / ring.length, lat: b.lat / ring.length };
  }
  a *= 3;
  return { lon: cx / a, lat: cy / a };
}

interface BodyAccumulator {
  id: string;
  waterClass: WaterClass;
  intermittent: boolean;
  areaM2: number;
  bbox: BBox;
  rings: [number, number][][];
  largestRing: [number, number][] | null;
  largestArea: number;
}

export interface ListBodiesOptions {
  zoom?: number;
  maxTiles?: number;
  maxBodies?: number;
  source?: OsmSourceConfig;
  /** Longest edge of the bbox, in degrees, accepted for a single enumeration. */
  maxSpanDeg?: number;
}

export interface ListBodiesResult {
  bodies: WaterBody[];
  zoom: number;
  tilesFetched: number;
  cap: CapReport;
  source: ResolvedTileSource;
  provenance: Provenance;
  notes: string[];
}

/**
 * Enumerates every water polygon the tile source publishes in a bbox, at the
 * highest zoom whose tile count fits the budget.
 */
export async function listWaterBodies(bbox: BBox, opts: ListBodiesOptions = {}): Promise<ListBodiesResult> {
  const source = await resolveTileSource(opts.source ?? OPENFREEMAP);
  const maxTiles = opts.maxTiles ?? 16;
  const zoom = Math.min(
    opts.zoom ?? zoomForBBox(bbox, maxTiles, source.maxZoom, Math.max(0, source.minZoom)),
    source.maxZoom,
  );
  const range = tileRangeForBBox(bbox, zoom);
  const notes: string[] = [];
  const cap: CapReport = { hit: false, kind: null, limit: maxTiles, returned: 0, detail: "" };

  let tilesFetched = 0;
  if (range.count > maxTiles) {
    cap.hit = true;
    cap.kind = "tiles";
    cap.detail = `bbox needs ${range.count} tiles at z${zoom}; fetch budget is ${maxTiles}. Results are partial.`;
  }

  const coords: { x: number; y: number }[] = [];
  for (let x = range.x0; x <= range.x1; x += 1) {
    for (let y = range.y0; y <= range.y1; y += 1) coords.push({ x, y });
  }
  const toFetch = coords.slice(0, maxTiles);
  if (toFetch.length < coords.length) {
    notes.push(`Fetched ${toFetch.length} of ${coords.length} covering tiles (cap ${maxTiles}); water in the remaining tiles is missing.`);
  }

  const accumulators = new Map<string, BodyAccumulator>();
  const labels: { name: string; lon: number; lat: number; waterClass: WaterClass }[] = [];
  const lineCandidates: { id: string; name: string | null; waterClass: WaterClass; rings: [number, number][][]; lengthKm: number; bbox: BBox }[] = [];

  const CONCURRENCY = 6;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, toFetch.length) }, async () => {
    while (cursor < toFetch.length) {
      const index = cursor;
      cursor += 1;
      const { x, y } = toFetch[index];
      const url = tileUrlFromTemplate(source.tiles, zoom, x, y);
      let buf: ArrayBuffer;
      try {
        const res = await fetch(url, { headers: { "user-agent": "PhycoLens/1.0 water tile index" } });
        // 404 is normal: the pyramid has no tile where nothing is mapped.
        if (res.status === 404 || res.status === 204) continue;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        buf = await res.arrayBuffer();
      } catch (err) {
        notes.push(`Tile ${zoom}/${x}/${y} failed: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      tilesFetched += 1;
      const tile = new VectorTile(new Pbf(new Uint8Array(buf)));

      const polygonLayer = tile.layers[source.config.layers.polygons];
      if (polygonLayer) {
        for (let i = 0; i < polygonLayer.length; i += 1) {
          const feature: VectorTileFeature = polygonLayer.feature(i);
          const props: Record<string, any> = feature.properties;
          const geometry = feature.loadGeometry();
          const rings: [number, number][][] = [];
          for (const ring of geometry) {
            if (ring.length < 3) continue;
            rings.push(ring.map((p: any) => {
              const ll = tilePointToLonLat(p.x, p.y, zoom, x, y, polygonLayer.extent);
              return [ll.lon, ll.lat] as [number, number];
            }));
          }
          if (!rings.length) continue;
          // Signed sum: outer rings add, holes subtract.
          const signed = rings.reduce((sum, ring) => sum + ringAreaM2(ring), 0);
          const areaM2 = Math.abs(signed);
          const featureBBox = bboxOfRings(rings);
          if (!bboxIntersects(featureBBox, bbox)) continue;

          const osmId = props.id != null ? String(props.id) : null;
          const waterClass = classify(props.class ?? props.kind);
          const id = osmId
            ? `${source.config.id}:${waterClass}:${osmId}`
            : `${source.config.id}:${waterClass}:@${featureBBox.west.toFixed(4)},${featureBBox.south.toFixed(4)}`;
          const intermittent = Number(props.intermittent ?? 0) === 1;

          let acc = accumulators.get(id);
          if (!acc) {
            acc = {
              id,
              waterClass,
              intermittent,
              areaM2: 0,
              bbox: featureBBox,
              rings: [],
              largestRing: null,
              largestArea: 0,
            };
            accumulators.set(id, acc);
          }
          acc.areaM2 += areaM2;
          acc.intermittent = acc.intermittent || intermittent;
          acc.bbox = {
            west: Math.min(acc.bbox.west, featureBBox.west),
            south: Math.min(acc.bbox.south, featureBBox.south),
            east: Math.max(acc.bbox.east, featureBBox.east),
            north: Math.max(acc.bbox.north, featureBBox.north),
          };
          acc.rings.push(...rings);
          if (areaM2 > acc.largestArea) {
            acc.largestArea = areaM2;
            acc.largestRing = rings.reduce((a, b) => (Math.abs(ringAreaM2(a)) >= Math.abs(ringAreaM2(b)) ? a : b));
          }
        }
      }

      const labelLayer = tile.layers[source.config.layers.labels];
      if (labelLayer) {
        for (let i = 0; i < labelLayer.length; i += 1) {
          const feature = labelLayer.feature(i);
          const props: Record<string, any> = feature.properties;
          const name = props.name ?? props["name:en"] ?? props["name_en"] ?? null;
          if (!name) continue;
          const geometry = feature.loadGeometry();
          for (const part of geometry) {
            for (const p of part) {
              const ll = tilePointToLonLat((p as any).x, (p as any).y, zoom, x, y, labelLayer.extent);
              if (!bboxContainsPoint(bbox, ll.lat, ll.lon)) continue;
              labels.push({ name: String(name), lon: ll.lon, lat: ll.lat, waterClass: classify(props.class ?? props.kind) });
            }
          }
        }
      }

      const lineLayer = tile.layers[source.config.layers.lines];
      if (lineLayer) {
        for (let i = 0; i < lineLayer.length; i += 1) {
          const feature = lineLayer.feature(i);
          const props: Record<string, any> = feature.properties;
          const name = props.name ?? props["name:en"] ?? null;
          if (!name) continue; // unnamed ditches and drains are noise at these zooms
          const waterClass = classify(props.class ?? props.kind);
          const rings = feature.loadGeometry().map((line: any[]) =>
            line.map((p) => {
              const ll = tilePointToLonLat(p.x, p.y, zoom, x, y, lineLayer.extent);
              return [ll.lon, ll.lat] as [number, number];
            }),
          );
          const lengthKm = rings.reduce((sum, line) => {
            let m = 0;
            for (let k = 1; k < line.length; k += 1) {
              const [lon1, lat1] = line[k - 1];
              const [lon2, lat2] = line[k];
              const R = 6371;
              const dLat = ((lat2 - lat1) * Math.PI) / 180;
              const dLon = ((lon2 - lon1) * Math.PI) / 180;
              const s =
                Math.sin(dLat / 2) ** 2 +
                Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
              m += 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
            }
            return sum + m;
          }, 0);
          if (lengthKm < 1) continue;
          const flat: [number, number][] = rings.flat();
          const lineBBox = bboxOfRings([flat]);
          if (!bboxIntersects(lineBBox, bbox)) continue;
          const id = `${source.config.id}:line:${String(name).toLowerCase().replace(/\s+/g, "-")}:${lineBBox.west.toFixed(3)}`;
          lineCandidates.push({ id, name: String(name), waterClass, rings, lengthKm, bbox: lineBBox });
        }
      }
    }
  });
  await Promise.all(workers);

  const retrievedAt = new Date().toISOString();
  const provenance: Provenance = {
    source: source.config.name,
    sourceUrl: source.config.tileJsonUrl,
    licence: source.config.licence,
    dateRange: null,
    datasetDate: null,
    retrievedAt,
  };

  const bodies: WaterBody[] = [];
  for (const acc of accumulators.values()) {
    const centroid = acc.largestRing ? ringCentroid(acc.largestRing) : {
      lat: (acc.bbox.south + acc.bbox.north) / 2,
      lon: (acc.bbox.west + acc.bbox.east) / 2,
    };
    let name: string | null = null;
    let bestDistance = Infinity;
    for (const label of labels) {
      if (!acc.largestRing) break;
      if (label.lon < acc.bbox.west || label.lon > acc.bbox.east || label.lat < acc.bbox.south || label.lat > acc.bbox.north) continue;
      const inside = pointInside(label.lon, label.lat, acc.rings);
      if (!inside) continue;
      const d = (label.lon - centroid.lon) ** 2 + (label.lat - centroid.lat) ** 2;
      if (d < bestDistance) {
        bestDistance = d;
        name = label.name;
      }
    }
    bodies.push({
      id: acc.id,
      name,
      waterClass: acc.waterClass,
      intermittent: acc.intermittent,
      bbox: acc.bbox,
      centroid,
      areaKm2: acc.areaM2 / 1e6,
      lengthKm: null,
      provenance,
      jrc: null,
      current: null,
      notes: [],
    });
  }

  const seenLines = new Set<string>();
  for (const line of lineCandidates) {
    if (seenLines.has(line.id)) continue;
    seenLines.add(line.id);
    bodies.push({
      id: line.id,
      name: line.name,
      waterClass: line.waterClass,
      intermittent: false,
      bbox: line.bbox,
      centroid: {
        lat: (line.bbox.south + line.bbox.north) / 2,
        lon: (line.bbox.west + line.bbox.east) / 2,
      },
      areaKm2: null,
      lengthKm: line.lengthKm,
      provenance,
      jrc: null,
      current: null,
      notes: ["line geometry from the waterway layer: length, no area"],
    });
  }

  bodies.sort((a, b) => (b.areaKm2 ?? 0) - (a.areaKm2 ?? 0));
  const maxBodies = opts.maxBodies ?? 200;
  const capped = bodies.slice(0, maxBodies);
  if (bodies.length > maxBodies) {
    cap.hit = true;
    cap.kind = cap.kind ?? "bodies";
    cap.detail = cap.detail
      ? `${cap.detail} Also truncated to the ${maxBodies} largest of ${bodies.length} features.`
      : `Returned the ${maxBodies} largest of ${bodies.length} features.`;
  }
  cap.returned = capped.length;
  if (!cap.hit) cap.detail = `${capped.length} features from ${tilesFetched} tiles at z${zoom}`;

  return { bodies: capped, zoom, tilesFetched, cap, source, provenance, notes };
}

function pointInside(lon: number, lat: number, rings: [number, number][][]): boolean {
  let inside = false;
  for (const ring of rings) {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) hit = !hit;
    }
    if (hit) inside = !inside;
  }
  return inside;
}
