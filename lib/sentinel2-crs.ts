/**
 * WGS 84 ↔ UTM (northern/southern hemisphere) for the Sentinel-2 reader.
 *
 * Sentinel-2 L2A COGs are always in a UTM zone, so a bbox searched in lon/lat
 * has to be converted before any window can be read. Standard Transverse
 * Mercator series (Snyder, USGS PP 1395), accurate to well under a pixel at the
 * scales used here. Kept separate from lib/sentinel2.ts so the projection maths
 * can be tested on its own.
 */

const WGS84_A = 6_378_137;
const WGS84_E2 = 0.0066943799901413165;
const UTM_K0 = 0.9996;

export function latLonToUtm(
  lat: number,
  lon: number,
  zoneOverride?: number,
): { easting: number; northing: number; zone: number; hemisphere: "N" | "S" } {
  const zone = zoneOverride ?? Math.floor((lon + 180) / 6) + 1;
  const lonOrigin = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
  const latRad = lat * (Math.PI / 180);
  const lonRad = lon * (Math.PI / 180);
  const e2 = WGS84_E2;
  const ep2 = e2 / (1 - e2);
  const sin = Math.sin(latRad);
  const cos = Math.cos(latRad);
  const tan = Math.tan(latRad);
  const N = WGS84_A / Math.sqrt(1 - e2 * sin * sin);
  const T = tan * tan;
  const C = ep2 * cos * cos;
  const A = cos * (lonRad - lonOrigin);
  const M =
    WGS84_A *
    ((1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * latRad -
      ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * latRad) +
      ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * latRad) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * latRad));
  const easting =
    UTM_K0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120) + 500_000;
  let northing =
    UTM_K0 *
    (M +
      N *
        tan *
        (A ** 2 / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
  const hemisphere: "N" | "S" = lat >= 0 ? "N" : "S";
  if (hemisphere === "S") northing += 10_000_000;
  return { easting, northing, zone, hemisphere };
}

export function utmToLatLon(easting: number, northing: number, zone: number, hemisphere: "N" | "S"): { lat: number; lon: number } {
  const x = easting - 500_000;
  const y = hemisphere === "S" ? northing - 10_000_000 : northing;
  const e2 = WGS84_E2;
  const ep2 = e2 / (1 - e2);
  const lonOrigin = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
  const M = y / UTM_K0;
  const mu = M / (WGS84_A * (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sin1 = Math.sin(phi1);
  const cos1 = Math.cos(phi1);
  const tan1 = Math.tan(phi1);
  const N1 = WGS84_A / Math.sqrt(1 - e2 * sin1 * sin1);
  const T1 = tan1 * tan1;
  const C1 = ep2 * cos1 * cos1;
  const R1 = (WGS84_A * (1 - e2)) / (1 - e2 * sin1 * sin1) ** 1.5;
  const D = x / (N1 * UTM_K0);
  const lat =
    phi1 -
    ((N1 * tan1) / R1) *
      (D ** 2 / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6) / 720);
  const lon =
    (D - ((1 + 2 * T1 + C1) * D ** 3) / 6 + ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5) / 120) /
    cos1;
  return { lat: lat * (180 / Math.PI), lon: lonOrigin * (180 / Math.PI) + lon * (180 / Math.PI) };
}
