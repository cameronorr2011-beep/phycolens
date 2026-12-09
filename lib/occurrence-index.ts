/**
 * Shared types and helpers for the world-wide GBIF occurrence index.
 *
 * The index is a static file (public/occurrence-index.json) built by
 * scripts/build-occurrence-index.mjs. It holds:
 *   - one 0.5° grid cell per place with at least one record with coordinates;
 *   - a country table, where records without coordinates are counted but never
 *     become a dot;
 *   - country bounding boxes so the panel can name the country at the map
 *     centre without a geocoding service.
 *
 * A dot is presence evidence only. No dot means no georeferenced GBIF record in
 * that cell for a target taxon, not that the organism is absent.
 */

export interface OccurrenceTaxon {
  key: string;
  label: string;
  name: string;
  usageKey: number;
}

export interface OccurrenceCountry {
  code: string;
  name: string;
  records: number;
  withCoordinates: number;
  taxa: number;
}

export interface CountryExtent {
  code: string;
  name: string;
  /** [west, south, east, north] */
  b: [number, number, number, number];
}

/** [cellLatIndex, cellLonIndex, recordCount, topTaxonIndex, topCountryIndex] */
export type OccurrenceCell = [number, number, number, number, number];

export interface OccurrenceIndex {
  v: number;
  generatedAt: string;
  cellDeg: number;
  note: string;
  taxa: OccurrenceTaxon[];
  countries: OccurrenceCountry[];
  extents: CountryExtent[];
  cells: OccurrenceCell[];
}

export interface CameraView {
  lat: number;
  lon: number;
  zoom: number;
}

export function cellCentre(cell: OccurrenceCell, cellDeg: number): [number, number] {
  return [(cell[0] + 0.5) * cellDeg - 90, (cell[1] + 0.5) * cellDeg - 180];
}

/**
 * Country whose bounding box contains the point, smallest box first. Good
 * enough to label a map centre; it is not a border survey.
 */
export function countryAt(index: OccurrenceIndex, lat: number, lon: number): CountryExtent | null {
  let best: CountryExtent | null = null;
  let bestArea = Infinity;
  for (const e of index.extents) {
    const [w, s, east, n] = e.b;
    if (lat < s || lat > n) continue;
    const lonIn = w <= east ? lon >= w && lon <= east : lon >= w || lon <= east;
    if (!lonIn) continue;
    const area = (east - w) * (n - s);
    if (area < bestArea) {
      bestArea = area;
      best = e;
    }
  }
  return best;
}

export interface OccurrenceGridFeatureCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: { n: number; t: string; c: string | null };
  }[];
}

/**
 * Cells inside the current view, thinned to a top-N set at low zoom so the
 * browser never draws every cell at once. The payload stays a single static
 * file; only what is drawn changes with zoom.
 */
export function viewportGrid(
  index: OccurrenceIndex,
  camera: CameraView,
  width: number,
  height: number,
): OccurrenceGridFeatureCollection {
  const dpp = 360 / (256 * 2 ** camera.zoom);
  const halfLon = Math.min(180, Math.max(0.05, (width / 2) * dpp * 1.25));
  const halfLat = Math.min(90, Math.max(0.05, (height / 2) * dpp * 1.25));
  const cap = camera.zoom < 3.5 ? 900 : camera.zoom < 5 ? 3000 : 12000;

  const inView: OccurrenceCell[] = [];
  for (const cell of index.cells) {
    const [lat, lon] = cellCentre(cell, index.cellDeg);
    if (lat < camera.lat - halfLat || lat > camera.lat + halfLat) continue;
    const dLon = Math.abs(((lon - camera.lon + 540) % 360) - 180);
    if (dLon > halfLon) continue;
    inView.push(cell);
  }
  inView.sort((a, b) => b[2] - a[2]);
  const chosen = inView.slice(0, cap);

  return {
    type: "FeatureCollection",
    features: chosen.map((cell) => {
      const [lat, lon] = cellCentre(cell, index.cellDeg);
      const t = index.taxa[cell[3]];
      const c = cell[4] >= 0 ? index.countries[cell[4]] : null;
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [lon, lat] },
        properties: {
          n: cell[2],
          t: t?.label ?? "target taxa",
          c: c?.name ?? null,
        },
      };
    }),
  };
}
