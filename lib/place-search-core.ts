/**
 * The pure half of place search: what a typed query is, and what a hit means.
 *
 * No imports here, so `node scripts/test-place-search.mjs` runs this file
 * directly. The network half is lib/place-search.ts.
 *
 * The rule this file exists to keep: a point on the map is either a measured
 * place (an address, a building) or the centre of an area (a ZIP, a town, a
 * lake). An area gets a sentence that says so. Nothing here invents a location.
 */

export type PlaceSource = "zippopotam" | "nominatim";

export interface PlaceHit {
  lat: number;
  lon: number;
  /** Short name for the pin, the input and the toast. */
  label: string;
  /** The fuller name, shown under the label in the match list. */
  detail: string;
  /** A street address or building; a named place or area; a US ZIP. */
  kind: "address" | "place" | "zip";
  /** The zoom the map should fly to. */
  zoom: number;
  /** Width of the area in km, when the source gives a box. Null when unknown. */
  spanKm: number | null;
  /** The area in map order [west, south, east, north], when the source has one. */
  bbox: [number, number, number, number] | null;
  /** Printed in the panel when the point is an area's centre. Null for a point. */
  centreNote: string | null;
  source: PlaceSource;
}

/** Trim and collapse spaces. "  Los   Angeles, CA " becomes "Los Angeles, CA". */
export function normaliseQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** A bare 5-digit United States ZIP, and nothing else. */
export function isUsZip(raw: string): boolean {
  return /^\d{5}$/.test(normaliseQuery(raw));
}

/**
 * The largest side of a Nominatim boundingbox, in km.
 * Nominatim orders the box south, north, west, east.
 */
export function spanKmOfBbox(bbox: [number, number, number, number] | null): number | null {
  if (!bbox) return null;
  const [south, north, west, east] = bbox;
  const latKm = Math.abs(north - south) * 110.574;
  const midLat = (((north + south) / 2) * Math.PI) / 180;
  const lonKm = Math.abs(east - west) * 111.32 * Math.cos(midLat);
  if (!Number.isFinite(latKm) || !Number.isFinite(lonKm)) return null;
  return Math.max(latKm, lonKm, 0);
}

/** The zoom that shows an area of this width. No box means a point: address zoom. */
export function zoomForSpanKm(spanKm: number | null): number {
  if (spanKm == null) return 16;
  if (spanKm <= 0.5) return 16;
  if (spanKm <= 2) return 14.5;
  if (spanKm <= 8) return 13;
  if (spanKm <= 30) return 11;
  if (spanKm <= 100) return 9;
  if (spanKm <= 400) return 7;
  return 5;
}

/**
 * One plain sentence for the panel. A ZIP or a wide place is an area, and the
 * score is for its centre, not for one measured point inside it.
 */
export function centreNoteFor(kind: PlaceHit["kind"], label: string, spanKm: number | null): string | null {
  if (kind === "zip") {
    return `${label} covers an area. The score is for the centre of that area, not a measurement at one point.`;
  }
  if (spanKm != null && spanKm >= 2) {
    const width = Math.round(spanKm).toLocaleString("en-US");
    return `${label} covers an area about ${width} km across. The score is for the centre of that area, not a measurement at one point.`;
  }
  return null;
}

export interface ZippopotamBody {
  "post code"?: string;
  places?: Array<{
    "place name"?: string;
    latitude?: string;
    longitude?: string;
    state?: string;
    "state abbreviation"?: string;
  }>;
}

/**
 * A hit from a Zippopotam.us body. The service returns one centre point per ZIP,
 * so the note always says "centre". Null when the body carries no usable place.
 */
export function hitFromZip(zip: string, body: ZippopotamBody): PlaceHit | null {
  const place = body.places?.[0];
  const lat = Number(place?.latitude);
  const lon = Number(place?.longitude);
  if (!place || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const town = [place["place name"], place.state ?? place["state abbreviation"]].filter(Boolean).join(", ");
  const label = `ZIP ${zip}${town ? ` (${town})` : ""}`;
  return {
    lat,
    lon,
    label,
    detail: `centre of ${label}`,
    kind: "zip",
    zoom: 12,
    spanKm: null,
    bbox: null,
    centreNote: centreNoteFor("zip", label, null),
    source: "zippopotam",
  };
}

/** The shape this module needs from lib/nominatim's GeocodeResult. */
export interface NominatimPlace {
  name?: string | null;
  displayName: string;
  lat: number;
  lon: number;
  type?: string | null;
  bbox: [number, number, number, number] | null;
}

// A named physical or administrative place. Anything else (house, road, shop)
// is treated as an address and gets the closer zoom with no centre sentence.
const AREA_TYPES = new Set([
  "administrative",
  "city",
  "town",
  "village",
  "hamlet",
  "municipality",
  "suburb",
  "borough",
  "county",
  "state",
  "region",
  "province",
  "district",
  "country",
  "postcode",
  "locality",
  "water",
  "lake",
  "reservoir",
  "river",
  "bay",
  "sea",
  "ocean",
  "wetland",
  "island",
  "park",
  "protected_area",
]);

/**
 * A hit from one Nominatim search result. A place with a wide box is flown to
 * at a zoom that shows the area, and its centre note names the width.
 */
export function hitFromNominatim(place: NominatimPlace): PlaceHit | null {
  const { lat, lon } = place;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const label = (place.name || place.displayName.split(",")[0] || "").trim() || place.displayName;
  const spanKm = spanKmOfBbox(place.bbox);
  const isArea = AREA_TYPES.has(place.type ?? "") || (spanKm != null && spanKm >= 2);
  const kind: PlaceHit["kind"] = isArea ? "place" : "address";
  return {
    lat,
    lon,
    label,
    detail: place.displayName,
    kind,
    zoom: isArea ? zoomForSpanKm(spanKm) : 16.5,
    spanKm,
    bbox: place.bbox ? [place.bbox[2], place.bbox[0], place.bbox[3], place.bbox[1]] : null,
    centreNote: centreNoteFor(kind, label, spanKm),
    source: "nominatim",
  };
}
