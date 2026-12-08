/**
 * "Is this point actually on water?" — answered from the same OSM tile pyramid
 * the map uses, so the check agrees with what the map draws.
 *
 * Used by the review checks: a coordinate that falls outside every mapped water
 * polygon is not proof of a lie (shorelines are generalised), but it is a reason
 * for a person to look, so the result carries how far the nearest polygon was.
 */
import Pbf from "pbf";
import { VectorTile } from "@mapbox/vector-tile";
import { bboxOfRings, growBBox, tilePointToLonLat, tileRangeForBBox, zoomForBBox } from "@/lib/water/bbox";
import { OPENFREEMAP, resolveTileSource } from "@/lib/water/osm-tiles";

export interface WaterLookup {
  inWater: boolean;
  bodyId: string | null;
  bodyName: string | null;
  waterClass: string | null;
  /** Straight-line metres to the nearest polygon edge, 0 when inside. */
  nearestEdgeM: number | null;
  polygonsConsidered: number;
  zoom: number;
  tilesFetched: number;
  source: string;
  note: string;
}

const R = 6_371_000;
function metres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function inside(lon: number, lat: number, rings: [number, number][]): boolean {
  let hit = false;
  for (let i = 0, j = rings.length - 1; i < rings.length; j = i, i += 1) {
    const [xi, yi] = rings[i];
    const [xj, yj] = rings[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

export async function locateWater(lat: number, lon: number): Promise<WaterLookup> {
  const source = await resolveTileSource(OPENFREEMAP);
  // A ~4 km box: big enough to contain the shoreline, small enough to stay at a
  // zoom where polygons are still stored (z14) instead of the generalised view.
  const bbox = growBBox({ west: lon, south: lat, east: lon, north: lat }, 2_000);
  const zoom = Math.min(source.maxZoom, Math.max(0, zoomForBBox(bbox, 2, source.maxZoom, source.minZoom)));
  const range = tileRangeForBBox(bbox, zoom);

  let tilesFetched = 0;
  let polygonsConsidered = 0;
  let nearest: number | null = null;
  let hit: { id: string | null; waterClass: string | null } | null = null;
  const names: { name: string; lon: number; lat: number }[] = [];

  for (let x = range.x0; x <= range.x1 && x < range.x0 + 2; x += 1) {
    for (let y = range.y0; y <= range.y1 && y < range.y0 + 2; y += 1) {
      const url = source.tiles.replace("{z}", String(zoom)).replace("{x}", String(x)).replace("{y}", String(y)).replace("{ratio}", "@1x");
      let buf: ArrayBuffer;
      try {
        const res = await fetch(url, { headers: { "user-agent": "PhycoLens/1.0 water locate" } });
        if (res.status === 404 || res.status === 204) continue;
        if (!res.ok) continue;
        buf = await res.arrayBuffer();
      } catch {
        continue;
      }
      tilesFetched += 1;
      const tile = new VectorTile(new Pbf(new Uint8Array(buf)));
      const layer = tile.layers[source.config?.layers?.polygons ?? "water"] ?? tile.layers["water"];
      if (layer) {
        for (let i = 0; i < layer.length; i += 1) {
          const feature = layer.feature(i);
          polygonsConsidered += 1;
          const props: Record<string, any> = feature.properties;
          const rings: [number, number][][] = [];
          for (const ring of feature.loadGeometry()) {
            if (ring.length < 3) continue;
            rings.push(
              ring.map((p: any) => {
                const ll = tilePointToLonLat(p.x, p.y, zoom, x, y, layer.extent);
                return [ll.lon, ll.lat] as [number, number];
              }),
            );
          }
          if (!rings.length) continue;
          const box = bboxOfRings(rings);
          if (lat < box.south - 0.05 || lat > box.north + 0.05 || lon < box.west - 0.05 || lon > box.east + 0.05) continue;

          let inThis = false;
          for (const ring of rings) {
            if (inside(lon, lat, ring)) inThis = !inThis;
            for (let k = 1; k < ring.length; k += 1) {
              const d = pointSegmentMetres(lat, lon, ring[k - 1], ring[k]);
              if (nearest == null || d < nearest) nearest = d;
            }
          }
          if (inThis && !hit) hit = { id: props.id != null ? String(props.id) : null, waterClass: props.class ?? null };
        }
      }
      const labels = tile.layers[source.config?.layers?.labels ?? "water_name"] ?? tile.layers["water_name"];
      if (labels && hit) {
        for (let i = 0; i < labels.length; i += 1) {
          const feature = labels.feature(i);
          const props: Record<string, any> = feature.properties;
          const name = props.name ?? props["name:en"] ?? null;
          if (!name) continue;
          for (const part of feature.loadGeometry()) {
            for (const p of part) {
              const ll = tilePointToLonLat((p as any).x, (p as any).y, zoom, x, y, labels.extent);
              names.push({ name: String(name), lon: ll.lon, lat: ll.lat });
            }
          }
        }
      }
    }
  }

  let bodyName: string | null = null;
  let bestD = Infinity;
  for (const nm of names) {
    const d = metres(lat, lon, nm.lat, nm.lon);
    if (d < bestD) {
      bestD = d;
      bodyName = nm.name;
    }
  }

  return {
    inWater: Boolean(hit),
    bodyId: hit?.id ?? null,
    waterClass: hit?.waterClass ?? null,
    bodyName,
    nearestEdgeM: hit ? 0 : nearest,
    polygonsConsidered,
    zoom,
    tilesFetched,
    source: source.config.name,
    note: hit
      ? `The point falls inside a mapped ${hit.waterClass ?? "water"} polygon (z${zoom}, ${source.config.name}).`
      : nearest != null
        ? `The point is not inside any mapped water polygon; the nearest edge is ${Math.round(nearest)} m away at z${zoom}. Shorelines are generalised, so this is a reason to look, not proof.`
        : `No water polygon was found within the search box at z${zoom}.`,
  };
}

function pointSegmentMetres(lat: number, lon: number, a: [number, number], b: [number, number]): number {
  // Local equirectangular projection is plenty over a few hundred metres.
  const kx = Math.cos((lat * Math.PI) / 180) * 111_320;
  const ky = 110_574;
  const px = (lon - lon) * kx;
  const py = 0;
  const ax = (a[0] - lon) * kx;
  const ay = (a[1] - lat) * ky;
  const bx = (b[0] - lon) * kx;
  const by = (b[1] - lat) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(cx, cy);
}
