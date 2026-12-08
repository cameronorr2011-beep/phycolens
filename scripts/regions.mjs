#!/usr/bin/env node
/**
 * The regions the snapshot and the precompute pass cover.
 *
 * Chosen to spread the target genera across continents and water types rather
 * than to flatter them: two freshwater lakes with documented cyanobacterial
 * blooms (Mendota, Taihu), a large temperate lake (Erie), a tropical lake
 * (Victoria), two saline/hypersaline lakes where Dunaliella is expected
 * (Salton Sea, Great Salt Lake), three brackish/marine coastal sites (Wadden
 * Sea, Gulf of Finland, Monterey Bay) and one ancient oligotrophic lake
 * (Baikal). Boxes are deliberately small (10–120 km) so a count means "here",
 * not "this continent".
 *
 * Every script that touches regions imports this list, so the snapshot, the
 * precompute files and the report always describe the same places.
 */

export const REGIONS = [
  {
    key: "mendota",
    name: "Lake Mendota, Wisconsin, USA",
    water: "freshwater lake, temperate, eutrophic",
    lat: 43.1055,
    lon: -89.3953,
    halfDeg: 0.12,
  },
  {
    key: "erie",
    name: "Lake Erie, western basin, USA/Canada",
    water: "freshwater lake, large, annual cyanobacterial blooms",
    lat: 41.75,
    lon: -82.95,
    halfDeg: 0.35,
  },
  {
    key: "taihu",
    name: "Lake Taihu, Jiangsu, China",
    water: "freshwater lake, subtropical, eutrophic",
    lat: 31.2,
    lon: 120.2,
    halfDeg: 0.35,
  },
  {
    key: "victoria",
    name: "Lake Victoria, Kenya/Uganda/Tanzania",
    water: "freshwater lake, tropical, large",
    lat: -0.45,
    lon: 33.15,
    halfDeg: 0.4,
  },
  {
    key: "salton",
    name: "Salton Sea, California, USA",
    water: "saline lake, hypersaline trend",
    lat: 33.33,
    lon: -115.85,
    halfDeg: 0.2,
  },
  {
    key: "greatsalt",
    name: "Great Salt Lake, Utah, USA",
    water: "hypersaline lake",
    lat: 41.1,
    lon: -112.5,
    halfDeg: 0.35,
  },
  {
    key: "wadden",
    name: "Wadden Sea, Netherlands/Germany",
    water: "coastal marine, tidal flats, phytoplankton monitoring",
    lat: 53.4,
    lon: 5.0,
    halfDeg: 0.4,
  },
  {
    key: "baltic",
    name: "Gulf of Finland, Baltic Sea",
    water: "brackish sea, annual cyanobacterial blooms",
    lat: 59.85,
    lon: 25.0,
    halfDeg: 0.5,
  },
  {
    key: "monterey",
    name: "Monterey Bay, California, USA",
    water: "coastal marine, upwelling",
    lat: 36.62,
    lon: -121.9,
    halfDeg: 0.3,
  },
  {
    key: "baikal",
    name: "Lake Baikal, Russia",
    water: "freshwater lake, ancient, oligotrophic",
    lat: 53.5,
    lon: 108.0,
    halfDeg: 0.4,
  },
];

/** Bounding box for a region, clamped to valid lon/lat. */
export function regionBbox(region) {
  const h = region.halfDeg;
  return {
    west: Math.max(-180, region.lon - h),
    south: Math.max(-85, region.lat - h),
    east: Math.min(180, region.lon + h),
    north: Math.min(85, region.lat + h),
  };
}

/** "w,s,e,n" as the API routes accept it. */
export function bboxParam(region) {
  const b = regionBbox(region);
  return [b.west, b.south, b.east, b.north].map((v) => v.toFixed(4)).join(",");
}
