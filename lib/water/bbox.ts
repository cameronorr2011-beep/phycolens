import type { BBox } from "./types";

const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;
const EARTH_R = 6371008.8;

/** Parses "west,south,east,north" (or the same as four query params). */
export function parseBBox(raw: string | null | undefined): BBox | null {
  if (!raw) return null;
  const parts = raw.split(",").map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  return normalizeBBox({ west: parts[0], south: parts[1], east: parts[2], north: parts[3] });
}

export function normalizeBBox(b: BBox): BBox | null {
  const { west, south, east, north } = b;
  if (![west, south, east, north].every((n) => Number.isFinite(n))) return null;
  if (south < -85 || north > 85 || south >= north) return null;
  if (west < -180 || east > 180 || west >= east) return null;
  return { west, south, east, north };
}

export const bboxSpanDeg = (b: BBox) => Math.max(b.east - b.west, b.north - b.south);

export function bboxCenter(b: BBox): { lat: number; lon: number } {
  return { lat: (b.south + b.north) / 2, lon: (b.west + b.east) / 2 };
}

export function bboxIntersects(a: BBox, b: BBox): boolean {
  return !(a.east < b.west || a.west > b.east || a.north < b.south || a.south > b.north);
}

export function bboxContainsPoint(b: BBox, lat: number, lon: number): boolean {
  return lon >= b.west && lon <= b.east && lat >= b.south && lat <= b.north;
}

export function growBBox(b: BBox, metres: number): BBox {
  const dLat = metres / 111_320;
  const dLon = metres / (111_320 * Math.max(0.15, Math.cos(toRad((b.south + b.north) / 2))));
  return {
    west: Math.max(-180, b.west - dLon),
    south: Math.max(-85, b.south - dLat),
    east: Math.min(180, b.east + dLon),
    north: Math.min(85, b.north + dLat),
  };
}

/* ---------------------------------------------------------------- tiles --- */

export interface TileRange {
  z: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  count: number;
}

export function lonToTileX(lon: number, z: number): number {
  return ((lon + 180) / 360) * 2 ** z;
}

export function latToTileY(lat: number, z: number): number {
  const r = toRad(lat);
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
}

/** Inclusive tile range covering a bbox at zoom z, clamped to the world. */
export function tileRangeForBBox(b: BBox, z: number): TileRange {
  const n = 2 ** z;
  const clamp = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v)));
  const x0 = clamp(lonToTileX(b.west, z));
  const x1 = clamp(lonToTileX(b.east, z));
  const y0 = clamp(latToTileY(b.north, z));
  const y1 = clamp(latToTileY(b.south, z));
  return { z, x0, y0, x1, y1, count: (x1 - x0 + 1) * (y1 - y0 + 1) };
}

/** Picks the highest zoom whose tile count for this bbox stays within a budget. */
export function zoomForBBox(b: BBox, maxTiles: number, maxZoom: number, minZoom = 0): number {
  for (let z = maxZoom; z >= minZoom; z -= 1) {
    if (tileRangeForBBox(b, z).count <= maxTiles) return z;
  }
  return minZoom;
}

/** Tile-local coordinate (0..extent) to lon/lat. */
export function tilePointToLonLat(
  x: number,
  y: number,
  z: number,
  tileX: number,
  tileY: number,
  extent: number,
): { lon: number; lat: number } {
  const size = 2 ** z;
  const lon = ((tileX + x / extent) / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * (tileY + y / extent)) / size;
  const lat = toDeg(Math.atan(Math.sinh(n)));
  return { lon, lat };
}

export function tileBounds(z: number, x: number, y: number): BBox {
  const size = 2 ** z;
  const lonW = (x / size) * 360 - 180;
  const lonE = ((x + 1) / size) * 360 - 180;
  const latN = toDeg(Math.atan(Math.sinh(Math.PI - (2 * Math.PI * y) / size)));
  const latS = toDeg(Math.atan(Math.sinh(Math.PI - (2 * Math.PI * (y + 1)) / size)));
  return { west: lonW, south: latS, east: lonE, north: latN };
}

/* ---------------------------------------------------------------- areas --- */

/** Geodesic ring area in m² (Turf-style spherical excess). Sign is preserved so
 * outer rings and holes can be summed. */
export function ringAreaM2(ring: [number, number][]): number {
  if (ring.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % ring.length];
    total += toRad(p2[0] - p1[0]) * (2 + Math.sin(toRad(p1[1])) + Math.sin(toRad(p2[1])));
  }
  return (total * EARTH_R * EARTH_R) / 2;
}

/** Ray-casting containment test on a lon/lat ring. */
export function pointInRing(lon: number, lat: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** True when the point is inside any outer ring and not inside a hole. */
export function pointInPolygon(lon: number, lat: number, rings: [number, number][][]): boolean {
  let inside = false;
  for (const ring of rings) {
    if (!pointInRing(lon, lat, ring)) continue;
    // Outer rings are the large ones; a hit in a small hole flips back.
    inside = !inside;
  }
  return inside;
}

export function bboxOfRings(rings: [number, number][][]): BBox {
  let west = 180;
  let east = -180;
  let south = 90;
  let north = -90;
  for (const ring of rings) {
    for (const [lon, lat] of ring) {
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }
  return { west, south, east, north };
}
