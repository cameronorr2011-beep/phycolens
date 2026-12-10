/**
 * Browser-side field cache. One view asks once per active layer, and the same
 * view is reused for 30 minutes. The server also caches each grid point.
 */
import type { FieldAnswer, FieldBbox, FieldLayer } from "./field";

const VIEW_TTL_MS = 30 * 60 * 1000;
const store = globalThis as unknown as { __phycoFieldViews?: Map<string, { at: number; value: FieldAnswer }> };
const views = store.__phycoFieldViews ?? new Map<string, { at: number; value: FieldAnswer }>();
store.__phycoFieldViews = views;

function viewKey(layer: FieldLayer, bbox: FieldBbox, zoom: number, width: number): string {
  return `${layer}:${bbox.map((value) => value.toFixed(2)).join(",")}:${zoom.toFixed(1)}:${width < 700 ? "narrow" : "wide"}`;
}

export async function fetchField(
  layer: FieldLayer,
  bbox: FieldBbox,
  zoom: number,
  signal: AbortSignal,
  width = 1280,
): Promise<FieldAnswer> {
  const key = viewKey(layer, bbox, zoom, width);
  const hit = views.get(key);
  if (hit && Date.now() - hit.at < VIEW_TTL_MS) return hit.value;

  const query = `/api/weather/field?layer=${layer}&bbox=${bbox.map((value) => value.toFixed(3)).join(",")}&zoom=${zoom.toFixed(1)}&width=${Math.round(width)}`;
  const response = await fetch(query, {
    signal,
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`field HTTP ${response.status}`);
  const body = (await response.json()) as FieldAnswer;
  if (!body || body.ok !== true || !Array.isArray(body.points)) throw new Error("field answer was not readable");
  if (views.size >= 24) {
    const oldest = views.keys().next().value;
    if (oldest) views.delete(oldest);
  }
  views.set(key, { at: Date.now(), value: body });
  return body;
}
