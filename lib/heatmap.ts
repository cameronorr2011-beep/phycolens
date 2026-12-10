/**
 * Colour ramps and cell geometry for the environmental heatmaps.
 *
 * The ramps are sequential and perceptually ordered: magma for sea-surface
 * temperature, viridis for chlorophyll and cividis for the suitability field.
 * None is a rainbow, and each stays readable for the common forms of colour
 * blindness. The map and the legend read the same stops, so a colour on the
 * map means the same number in the legend.
 *
 * A missing value is never given a colour. The server omits the point, and
 * `heatmapFeatures` also drops a non-finite value, so a blank cell stays blank
 * rather than becoming zero.
 */
import type { FieldAnswer, HeatmapFieldLayer } from "./live/field";

export interface RampStop {
  value: number;
  color: string;
}

export interface HeatmapRamp {
  label: string;
  unit: string;
  domain: [number, number];
  stops: RampStop[];
  source: string;
  caveat: string;
}

export const HEATMAP_RAMPS: Record<HeatmapFieldLayer, HeatmapRamp> = {
  sst: {
    label: "Sea-surface temperature",
    unit: "°C",
    domain: [-2, 34],
    stops: [
      { value: -2, color: "#000004" },
      { value: 2, color: "#1b0c41" },
      { value: 6, color: "#4a0c6b" },
      { value: 10, color: "#781c6d" },
      { value: 14, color: "#a52c60" },
      { value: 18, color: "#cf4446" },
      { value: 22, color: "#ed6925" },
      { value: 26, color: "#fb9b06" },
      { value: 30, color: "#f7d13d" },
      { value: 34, color: "#fcffa4" },
    ],
    source: "Open-Meteo Marine API, sea-surface temperature",
    caveat: "A modelled marine field at the forecast hour, not a measurement at your exact point.",
  },
  chlorophyll: {
    label: "Chlorophyll-a",
    unit: "mg/m³",
    domain: [0.01, 30],
    stops: [
      { value: 0.01, color: "#440154" },
      { value: 0.03, color: "#46327e" },
      { value: 0.1, color: "#365c8d" },
      { value: 0.3, color: "#277f8e" },
      { value: 1, color: "#1fa187" },
      { value: 3, color: "#4ac16d" },
      { value: 10, color: "#a0da39" },
      { value: 30, color: "#fde725" },
    ],
    source: "NOAA CoastWatch ERDDAP, VIIRS daily chlorophyll-a (NRT, 4 km)",
    caveat: "A satellite field from the newest pass, not a measurement at your exact point. Cloud, land and ice stay blank.",
  },
  suitability: {
    label: "Environmental suitability",
    unit: "0–10",
    domain: [0, 10],
    stops: [
      { value: 0, color: "#00224e" },
      { value: 1.4, color: "#123570" },
      { value: 2.9, color: "#3b4d8a" },
      { value: 4.3, color: "#666970" },
      { value: 5.7, color: "#8f8a5f" },
      { value: 7.1, color: "#b8a94a" },
      { value: 8.6, color: "#e1c63a" },
      { value: 10, color: "#fee838" },
    ],
    source: "PhycoLens field from Open-Meteo temperature, shortwave and rain, Open-Meteo Flood discharge and the cached GBIF/OBIS prior",
    caveat: "A coarse field from the same density formula as the environmental index, not the point score. Water type is inferred; a cell with no water signal stays blank.",
  },
};

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function parseHex(hex: string): [number, number, number] {
  const text = hex.replace("#", "");
  return [parseInt(text.slice(0, 2), 16), parseInt(text.slice(2, 4), 16), parseInt(text.slice(4, 6), 16)];
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((value) => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, "0")).join("")}`;
}

/** Interpolate a ramp at a value. Values outside the domain clamp to its ends. */
export function rampColor(layer: HeatmapFieldLayer, value: number): string {
  const ramp = HEATMAP_RAMPS[layer];
  if (!Number.isFinite(value)) return ramp.stops[0].color;
  const v = clamp(value, ramp.domain[0], ramp.domain[1]);
  const stops = ramp.stops;
  for (let index = 1; index < stops.length; index += 1) {
    const right = stops[index];
    if (v <= right.value) {
      const left = stops[index - 1];
      const span = right.value - left.value;
      const t = span <= 0 ? 0 : (v - left.value) / span;
      const a = parseHex(left.color);
      const b = parseHex(right.color);
      return toHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  return stops[stops.length - 1].color;
}

/** WCAG relative luminance, used by the ramp test to prove the order is monotonic. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** A CSS gradient for the legend, with the same stops as the map. */
export function heatmapGradient(layer: HeatmapFieldLayer): string {
  const ramp = HEATMAP_RAMPS[layer];
  const span = ramp.domain[1] - ramp.domain[0];
  const stops = ramp.stops.map((stop) => {
    const percent = span <= 0 ? 0 : ((stop.value - ramp.domain[0]) / span) * 100;
    return `${stop.color} ${percent.toFixed(1)}%`;
  });
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

export interface HeatmapFeature {
  type: "Feature";
  geometry: { type: "Polygon"; coordinates: number[][][] };
  properties: { value: number; time: string | null };
}

/**
 * One rectangle per valid cell. A cell with no value is not in the answer, and
 * a non-finite value is dropped here too. The rectangle is centred on the grid
 * point and uses the answer's own cell size, so the legend and the paint agree.
 */
export function heatmapFeatures(answer: FieldAnswer): HeatmapFeature[] {
  const halfLat = answer.cellLatDeg / 2;
  const halfLon = answer.cellLonDeg / 2;
  if (!(halfLat > 0) || !(halfLon > 0)) return [];
  const features: HeatmapFeature[] = [];
  for (const point of answer.points) {
    if (!Number.isFinite(point.value)) continue;
    const west = Math.max(-180, point.lon - halfLon);
    const east = Math.min(180, point.lon + halfLon);
    const south = Math.max(-85, point.lat - halfLat);
    const north = Math.min(85, point.lat + halfLat);
    if (!(east > west) || !(north > south)) continue;
    features.push({
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [[
          [west, south],
          [east, south],
          [east, north],
          [west, north],
          [west, south],
        ]],
      },
      properties: { value: point.value, time: point.time },
    });
  }
  return features;
}

/** "1.25° ≈ 139 km", for the legend. */
export function heatmapCellLabel(cellDeg: number): string {
  if (!Number.isFinite(cellDeg) || cellDeg <= 0) return "cell size unavailable";
  return `${cellDeg.toFixed(2)}° ≈ ${Math.round(cellDeg * 111)} km`;
}
