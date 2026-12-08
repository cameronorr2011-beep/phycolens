/**
 * PHOTOGRAPHIC GROUND-LEVEL IMAGERY — HOOK ONLY.
 *
 * v1 of the first-person view is terrain-based: MapLibre's terrain, an
 * eye-level pitch and a horizon, with no photographic imagery. Real ground-level
 * photos need a keyed provider and are deliberately not fabricated here.
 *
 * To add a provider:
 *   1. Set a key server-side (never in client code), e.g. MAPILLARY_TOKEN.
 *   2. Expose a tiny server route that takes lat/lon and returns the nearest
 *      image URL plus its heading and capture date, e.g.
 *        GET /api/ground-imagery?lat=..&lon=..
 *        → { url, heading, capturedAt, attribution, provider }
 *   3. Render it in the first-person HUD by replacing the terrain surface with a
 *      photo sphere: either a CSS 360° panorama on a canvas layer synced to
 *      camera bearing, or a MapLibre custom layer that draws the image.
 *   4. Keep the attribution string visible whenever a photo is shown.
 *
 * Providers and what they need:
 *   - Google Street View Static / Metadata API: paid key, coverage is roads only.
 *   - Mapillary: free token, crowdsourced, good coastal coverage in some regions.
 *   - KartaView: free API, sparse.
 * None of them will have imagery at most of these habitats (salt pans, hot
 * springs, sea ice), which is why terrain is the v1 baseline.
 */
export interface GroundImagery {
  url: string;
  heading: number | null;
  capturedAt: string | null;
  attribution: string;
  provider: string;
}

export interface GroundImageryProvider {
  available(): boolean;
  nearest(lat: number, lon: number): Promise<GroundImagery | null>;
}

/** No provider configured: the terrain view is used. */
export const groundImageryProvider: GroundImageryProvider | null = null;

export function groundImageryConfigured(): boolean {
  return groundImageryProvider?.available() ?? false;
}
