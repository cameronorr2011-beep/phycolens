/**
 * One file format for every public export.
 *
 * The rule is simple and the same in all four routes: the file carries its own
 * provenance, so a file on a student's laptop still says where it came from and
 * what it does not mean. CSV puts that in `#` lines before the header; GeoJSON
 * puts it in a `properties` block on the FeatureCollection (a foreign member,
 * allowed by RFC 7946 §6.1, ignored by tools that do not want it).
 *
 * No export adds a value the site does not show. Numbers are rounded here, once,
 * so a CSV and a GeoJSON made from the same rows agree.
 */

export interface ExportPoint {
  lat: number;
  lon: number;
}

export interface ExportProvenance {
  title: string;
  source: string;
  /** When the source data itself was pulled or built. */
  sourcePulledAt: string;
  /** When this file was built. */
  exportedAt: string;
  /** What was removed or kept, in plain words. */
  cleaning: string;
  /** The one sentence every file must carry: the index is not a probability. */
  caveat: string;
  /** Rows written, after any cap. */
  rows: number;
  /** True when a cap removed rows. */
  truncated?: boolean;
  /** Rows before the cap, when truncated. */
  totalRows?: number;
  point?: ExportPoint;
  notes?: string[];
}

export type CsvValue = string | number | boolean | null | undefined;

export interface GeoFeature {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: Record<string, string | number | boolean>;
}

/** Round to a sensible precision. A non-finite value is null, never NaN. */
export function round(value: number | null | undefined, digits: number): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** RFC 4180 quoting, with an empty cell for a missing value. */
export function csvCell(value: CsvValue): string {
  if (value == null) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function provenanceLines(p: ExportProvenance): string[] {
  const lines = [
    `PhycoLens export: ${p.title}`,
    `Source: ${p.source}`,
    `Source pulled: ${p.sourcePulledAt}`,
    `Export built: ${p.exportedAt}`,
    `Cleaning: ${p.cleaning}`,
    `Rows: ${p.rows}${p.truncated && p.totalRows != null ? ` (capped at ${p.rows} of ${p.totalRows})` : ""}`,
  ];
  if (p.point) {
    lines.push(`Point: lat ${round(p.point.lat, 5)}, lon ${round(p.point.lon, 5)}`);
  }
  for (const note of p.notes ?? []) lines.push(`Note: ${note}`);
  // Keep the caveat last, immediately above the header, so it is hard to miss.
  lines.push(`Caveat: ${p.caveat}`);
  return lines;
}

/** Comment lines, then a header, then one line per row. */
export function csvFile(p: ExportProvenance, header: readonly string[], rows: readonly (readonly CsvValue[])[]): string {
  const lines: string[] = provenanceLines(p).map((line) => `# ${line}`);
  lines.push(header.map(csvCell).join(","));
  for (const row of rows) lines.push(row.map(csvCell).join(","));
  return `${lines.join("\n")}\n`;
}

function geojsonProvenance(p: ExportProvenance): Record<string, string | number | boolean | string[] | ExportPoint> {
  const properties: Record<string, string | number | boolean | string[] | ExportPoint> = {
    title: p.title,
    source: p.source,
    sourcePulledAt: p.sourcePulledAt,
    exportedAt: p.exportedAt,
    cleaning: p.cleaning,
    caveat: p.caveat,
    rows: p.rows,
  };
  if (p.truncated) {
    properties.truncated = true;
    if (p.totalRows != null) properties.totalRows = p.totalRows;
  }
  if (p.point) properties.point = { lat: round(p.point.lat, 5) as number, lon: round(p.point.lon, 5) as number };
  if (p.notes?.length) properties.notes = p.notes;
  return properties;
}

/** A valid RFC 7946 FeatureCollection. Every geometry is a Point, lon first. */
export function geojsonFile(p: ExportProvenance, features: readonly GeoFeature[]): string {
  return JSON.stringify(
    {
      type: "FeatureCollection",
      properties: geojsonProvenance(p),
      features,
    },
    null,
    0,
  );
}

/** Drop null and undefined properties from a feature. Empty fields are omitted. */
export function compactProperties(
  values: Record<string, string | number | boolean | null | undefined>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value == null) continue;
    if (typeof value === "string" && value.trim() === "") continue;
    out[key] = value;
  }
  return out;
}

export function safeFilename(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

export function exportDate(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function slug(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function fileHeaders(contentType: string, filename: string, cache: "public" | "live"): Record<string, string> {
  return {
    "content-type": contentType,
    "content-disposition": `attachment; filename="${safeFilename(filename)}"`,
    "cache-control": cache === "public" ? "public, max-age=600, s-maxage=3600" : "no-store",
    "x-content-type-options": "nosniff",
  };
}

export function csvResponse(body: string, filename: string, cache: "public" | "live" = "public"): Response {
  return new Response(body, { status: 200, headers: fileHeaders("text/csv; charset=utf-8", filename, cache) });
}

export function geojsonResponse(body: string, filename: string, cache: "public" | "live" = "public"): Response {
  return new Response(body, {
    status: 200,
    headers: fileHeaders("application/geo+json; charset=utf-8", filename, cache),
  });
}

export function jsonResponse(body: unknown, filename: string, cache: "public" | "live" = "live"): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      ...fileHeaders("application/json; charset=utf-8", filename, cache),
    },
  });
}

/** A plain JSON refusal, with the status the route chose. */
export function exportError(status: number, error: string): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
