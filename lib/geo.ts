export const clamp = (v: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, v));

export const round = (v: number, digits = 2): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

const toRad = (deg: number) => (deg * Math.PI) / 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

export function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Astronomical day length in hours (declination + hour angle, no refraction correction). */
export function dayLengthHours(lat: number, dayOfYear: number): number {
  const decl = 23.44 * Math.sin(toRad((360 / 365) * (dayOfYear - 81)));
  const latR = toRad(Math.max(-89.5, Math.min(89.5, lat)));
  const declR = toRad(decl);
  const cosH = -Math.tan(latR) * Math.tan(declR);
  if (cosH <= -1) return 24;
  if (cosH >= 1) return 0;
  const H = Math.acos(cosH);
  return (2 * toDeg(H)) / 15;
}

/** Days per year with at least 10 h of daylight — a documented proxy for photosynthetic season. */
export function seasonDays(lat: number): number {
  let n = 0;
  for (let d = 1; d <= 365; d += 1) if (dayLengthHours(lat, d) >= 10) n += 1;
  return n;
}

export function offsetPoint(lat: number, lon: number, northM: number, eastM: number): [number, number] {
  const dLat = northM / 111_320;
  const dLon = eastM / (111_320 * Math.max(0.15, Math.cos(toRad(lat))));
  return [lat + dLat, lon + dLon];
}

export function bearingToCompass(deg: number): string {
  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

export function formatCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(3)}° ${ns}, ${Math.abs(lon).toFixed(3)}° ${ew}`;
}

export function validLatLon(lat: unknown, lon: unknown): { lat: number; lon: number } | null {
  const la = typeof lat === "string" ? Number(lat) : lat;
  const lo = typeof lon === "string" ? Number(lon) : lon;
  if (typeof la !== "number" || typeof lo !== "number") return null;
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (Math.abs(la) > 85 || Math.abs(lo) > 180) return null;
  return { lat: la, lon: lo };
}
