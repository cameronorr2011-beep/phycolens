/**
 * Colour ramps and cell geometry for the environmental heatmaps.
 *
 * The ramps are sequential and perceptually ordered: magma for sea-surface
 * temperature and cividis for the suitability field. Chlorophyll-a uses a fixed
 * set of classes in mg/m³, so the same green means the same concentration in
 * every view and on every day. None of them is a rainbow, and each stays
 * readable for the common forms of colour blindness.
 *
 * The map and the legend read the same table, so a colour on the map means the
 * same number in the legend.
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
  /** Values printed under the smooth ramp in the key. */
  ticks?: number[];
  source: string;
  caveat: string;
}

export const HEATMAP_RAMPS: Record<HeatmapFieldLayer, HeatmapRamp> = {
  sst: {
    label: "Sea-surface temperature",
    unit: "°C",
    domain: [-2, 34],
    // Five stops, so the key prints a readable row of numbers on a phone.
    ticks: [-2, 6, 14, 22, 34],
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
    // The map paints this layer with the fixed CHLOROPHYLL_BANDS below, not
    // with this smooth ramp. The stops mirror those classes so any caller that
    // still asks for a gradient gets the same colours in the same order.
    domain: [0, 50],
    stops: [
      { value: 0, color: "#440154" },
      { value: 0.5, color: "#46327e" },
      { value: 1, color: "#365c8d" },
      { value: 2, color: "#277f8e" },
      { value: 5, color: "#1fa187" },
      { value: 10, color: "#4ac16d" },
      { value: 20, color: "#a0da39" },
      { value: 50, color: "#fde725" },
    ],
    source: "NOAA CoastWatch ERDDAP, VIIRS daily chlorophyll-a (NRT, 4 km)",
    caveat: "A satellite field from the newest pass, not a measurement at your exact point. Cloud, land and ice stay blank.",
  },
  suitability: {
    label: "Environmental suitability",
    unit: "0–10",
    domain: [0, 10],
    ticks: [0, 5, 10],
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

/**
 * The fixed chlorophyll-a classes, in mg/m³. The lowest class starts at zero,
 * so every valid cell has exactly one colour. The colours are the viridis
 * stops in order; brightness rises with concentration.
 */
export interface HeatmapBand {
  /** The class starts at this value, in the layer's unit. */
  min: number;
  /** What the key prints beside the swatch. */
  label: string;
  color: string;
}

export const CHLOROPHYLL_BANDS: HeatmapBand[] = [
  { min: 0, label: "under 0.5", color: "#440154" },
  { min: 0.5, label: "0.5–1", color: "#46327e" },
  { min: 1, label: "1–2", color: "#365c8d" },
  { min: 2, label: "2–5", color: "#277f8e" },
  { min: 5, label: "5–10", color: "#1fa187" },
  { min: 10, label: "10–20", color: "#4ac16d" },
  { min: 20, label: "20–50", color: "#a0da39" },
  { min: 50, label: "50 and over", color: "#fde725" },
];

/** The colour of one chlorophyll-a value, in mg/m³. */
export function chlorophyllBandColor(value: number): string {
  if (!Number.isFinite(value)) return CHLOROPHYLL_BANDS[0].color;
  let color = CHLOROPHYLL_BANDS[0].color;
  for (const band of CHLOROPHYLL_BANDS) {
    if (value >= band.min) color = band.color;
  }
  return color;
}

/**
 * The swatches for a key. Chlorophyll has fixed classes; the other layers keep
 * their smooth ramp and print tick numbers under the gradient instead.
 */
export function heatmapLegendBands(layer: HeatmapFieldLayer): HeatmapBand[] | null {
  return layer === "chlorophyll" ? CHLOROPHYLL_BANDS : null;
}

/**
 * The MapLibre paint expression for a heatmap. Chlorophyll is a `step`, so a
 * cell is coloured by its own mg/m³ value and never by its rank in the view.
 * SST and suitability stay smooth and interpolate between their stops.
 */
export function heatmapPaintExpression(layer: HeatmapFieldLayer): any[] {
  if (layer === "chlorophyll") {
    const expression: any[] = ["step", ["get", "value"], CHLOROPHYLL_BANDS[0].color];
    for (const band of CHLOROPHYLL_BANDS.slice(1)) expression.push(band.min, band.color);
    return expression;
  }
  const stops = HEATMAP_RAMPS[layer].stops.flatMap((stop) => [stop.value, stop.color]);
  return ["interpolate", ["linear"], ["get", "value"], ...stops];
}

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

/** The colour of a value. Chlorophyll uses its fixed classes; the rest interpolate. */
export function rampColor(layer: HeatmapFieldLayer, value: number): string {
  const ramp = HEATMAP_RAMPS[layer];
  if (!Number.isFinite(value)) return ramp.stops[0].color;
  if (layer === "chlorophyll") return chlorophyllBandColor(value);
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
