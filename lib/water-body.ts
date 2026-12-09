/**
 * Water-body geometry from a Nominatim reverse lookup.
 *
 * The point of this module is the area: a lake's area is computed from its real
 * OSM polygon with a spherical-excess formula, not a shoelace in degrees (which
 * overstates area by 1/cos(lat)). Tags are shown as OSM facts, never turned into
 * an assessment.
 */
export type LonLat = [number, number];

const EARTH_RADIUS_KM = 6371.0088;
const rad = (deg: number) => (deg * Math.PI) / 180;

export function ringAreaKm2(ring: LonLat[]): number {
  if (ring.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    total += rad(b[0] - a[0]) * (2 + Math.sin(rad(a[1])) + Math.sin(rad(b[1])));
  }
  return Math.abs((total * EARTH_RADIUS_KM * EARTH_RADIUS_KM) / 2);
}

export function polygonAreaKm2(outer: LonLat[][], holes: LonLat[][] = []): number {
  const outside = outer.reduce((sum, ring) => sum + ringAreaKm2(ring), 0);
  const inside = holes.reduce((sum, ring) => sum + ringAreaKm2(ring), 0);
  return Math.max(0, outside - inside);
}

function ringCentroid(ring: LonLat[]): LonLat {
  if (!ring.length) return [0, 0];
  const meanLat = ring.reduce((sum, point) => sum + point[1], 0) / ring.length;
  const k = Math.max(1e-6, Math.cos(rad(meanLat)));
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = [ring[i][0] * k, ring[i][1]];
    const [x2, y2] = [ring[(i + 1) % ring.length][0] * k, ring[(i + 1) % ring.length][1]];
    const cross = x1 * y2 - x2 * y1;
    area += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  area *= 0.5;
  if (Math.abs(area) < 1e-12) {
    return [
      ring.reduce((sum, point) => sum + point[0] / ring.length, 0),
      ring.reduce((sum, point) => sum + point[1] / ring.length, 0),
    ];
  }
  return [cx / (6 * area) / k, cy / (6 * area)];
}

export function polygonCentroid(outer: LonLat[][], holes: LonLat[][] = []): LonLat {
  const parts: { c: LonLat; w: number }[] = [];
  for (const ring of outer) parts.push({ c: ringCentroid(ring), w: ringAreaKm2(ring) });
  for (const ring of holes) parts.push({ c: ringCentroid(ring), w: -ringAreaKm2(ring) });
  const weight = parts.reduce((sum, part) => sum + part.w, 0);
  if (Math.abs(weight) < 1e-12) return parts[0]?.c ?? [0, 0];
  return [
    parts.reduce((sum, part) => sum + part.c[0] * part.w, 0) / weight,
    parts.reduce((sum, part) => sum + part.c[1] * part.w, 0) / weight,
  ];
}

export function bboxOf(rings: LonLat[][]): [number, number, number, number] {
  let w = 180;
  let s = 90;
  let e = -180;
  let n = -90;
  for (const ring of rings) {
    for (const [lon, lat] of ring) {
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  }
  return [w, s, e, n];
}

export function formatArea(km2: number): string {
  if (!Number.isFinite(km2) || km2 <= 0) return "—";
  if (km2 < 0.001) return `${Math.max(1, Math.round(km2 * 1e6)).toLocaleString("en-US")} m²`;
  if (km2 < 1) return `${(km2 * 100).toFixed(km2 < 0.1 ? 1 : 0)} ha`;
  if (km2 < 100) return `${km2.toFixed(2)} km²`;
  if (km2 < 10_000) return `${Math.round(km2).toLocaleString("en-US")} km²`;
  return `${(km2 / 1000).toFixed(1)}k km²`;
}

export type NominatimWaterKind = "lake" | "pond" | "reservoir" | "lagoon" | "river" | "wetland" | "basin" | "canal" | "water";

export interface WaterBody {
  id: string;
  osmType: "way" | "relation";
  osmId: number | null;
  name: string | null;
  displayName: string | null;
  kind: NominatimWaterKind;
  kindLabel: string;
  areaKm2: number;
  centroid: LonLat;
  bbox: [number, number, number, number];
  tags: Record<string, string>;
  osmUrl: string;
  source: string;
}

export interface NominatimWaterPayload {
  osmType: string | null;
  osmId: number | null;
  name: string | null;
  displayName: string | null;
  kind: string | null;
  tags: Record<string, string>;
  geojson: {
    type: "Polygon" | "MultiPolygon";
    coordinates: number[][][] | number[][][][];
  };
}

const KINDS: { test: (tags: Record<string, string>) => boolean; kind: NominatimWaterKind; label: string }[] = [
  { test: (t) => t.water === "reservoir" || t.landuse === "reservoir", kind: "reservoir", label: "Reservoir" },
  { test: (t) => t.water === "lagoon", kind: "lagoon", label: "Lagoon" },
  { test: (t) => t.water === "oxbow", kind: "lake", label: "Oxbow lake" },
  { test: (t) => t.water === "pond" || t.natural === "pond", kind: "pond", label: "Pond" },
  { test: (t) => t.water === "basin", kind: "basin", label: "Basin" },
  { test: (t) => t.water === "canal" || t.waterway === "canal", kind: "canal", label: "Canal" },
  { test: (t) => t.water === "river" || t.waterway === "riverbank", kind: "river", label: "River / riverbank" },
  { test: (t) => t.water === "stream_pool", kind: "water", label: "Stream pool" },
  { test: (t) => t.natural === "wetland" || t.water === "wetland", kind: "wetland", label: "Wetland" },
  { test: (t) => t.water === "lake", kind: "lake", label: "Lake" },
  { test: (t) => t.natural === "water", kind: "water", label: "Water body" },
];

export function classifyWater(tags: Record<string, string>): { kind: NominatimWaterKind; label: string } {
  for (const rule of KINDS) if (rule.test(tags)) return { kind: rule.kind, label: rule.label };
  return { kind: "water", label: "Water body" };
}

/** OSM tags that are facts, not an assessment of the habitat. */
export function osmFacts(tags: Record<string, string>): { label: string; value: string }[] {
  const facts: { label: string; value: string }[] = [];
  if (tags.intermittent === "yes" || tags.seasonal === "yes") facts.push({ label: "Intermittent", value: "Tagged seasonal or intermittent" });
  if (tags.salt === "yes") facts.push({ label: "Saline", value: "Tagged salt=yes" });
  if (tags.tidal === "yes") facts.push({ label: "Tidal", value: "Tagged tidal=yes" });
  if (tags.brackish === "yes") facts.push({ label: "Brackish", value: "Tagged brackish=yes" });
  if (tags.waterway === "riverbank") facts.push({ label: "Riverbank polygon", value: "Mapped as a widened river channel" });
  if (tags.protected === "yes") facts.push({ label: "Protected", value: "Tagged protected=yes" });
  if (tags.ele) facts.push({ label: "Elevation tag", value: `${tags.ele} (OSM), not a survey` });
  return facts;
}

export function waterBodyFromNominatim(payload: NominatimWaterPayload): WaterBody | null {
  const geometry = payload.geojson;
  if (!geometry) return null;

  const toRings = (polygon: number[][][]): LonLat[][] =>
    polygon.map((ring) => ring.map(([lon, lat]) => [lon, lat] as LonLat));

  const outer: LonLat[][] = [];
  const holes: LonLat[][] = [];

  if (geometry.type === "Polygon") {
    const [first, ...rest] = toRings(geometry.coordinates as number[][][]);
    if (!first || first.length < 3) return null;
    outer.push(first);
    holes.push(...rest);
  } else if (geometry.type === "MultiPolygon") {
    for (const polygon of geometry.coordinates as number[][][][]) {
      const [first, ...rest] = toRings(polygon);
      if (!first || first.length < 3) continue;
      outer.push(first);
      holes.push(...rest);
    }
  }

  if (!outer.length) return null;
  const areaKm2 = polygonAreaKm2(outer, holes);
  if (!Number.isFinite(areaKm2) || areaKm2 <= 0) return null;

  const tags = { ...payload.tags, natural: payload.tags.natural ?? "water" };
  const classified = classifyWater(tags);
  const osmType = payload.osmType === "relation" ? "relation" : "way";
  const osmId = payload.osmId ?? null;
  const centroid = polygonCentroid(outer, holes);

  return {
    id: `osm/${osmType}/${osmId ?? "unknown"}`,
    osmType,
    osmId,
    name: payload.name ?? payload.displayName?.split(",")[0] ?? null,
    displayName: payload.displayName,
    kind: classified.kind,
    kindLabel: classified.label,
    areaKm2,
    centroid,
    bbox: bboxOf(outer),
    tags,
    osmUrl:
      osmId != null
        ? `https://www.openstreetmap.org/${osmType}/${osmId}`
        : `https://www.openstreetmap.org/#map=14/${centroid[1].toFixed(3)}/${centroid[0].toFixed(3)}`,
    source: "OpenStreetMap via Nominatim reverse geocoding",
  };
}
