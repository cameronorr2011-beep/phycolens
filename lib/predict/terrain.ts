/**
 * Terrain at a point from the public AWS Terrarium elevation tiles.
 *
 * The same keyless tiles the map already proxies. This reads one 256 px tile in
 * the Worker, takes the pixel under the point, and derives a local slope from
 * its immediate neighbours. Terrarium encodes metres as
 * (R * 256 + G + B / 256) - 32768.
 *
 * The DEM is a fixed mosaic with no acquisition date per tile, so the freshness
 * reported is the tile's static release, not a measurement time.
 */
import { decodePng } from "./jrc";

const UPSTREAM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const ZOOM = 12;

export interface TerrainReading {
  ok: true;
  elevationM: number;
  slopeDeg: number | null;
  /** Ground size of one pixel at this latitude, in metres. */
  pixelMetres: number;
  tile: string;
  source: string;
  url: string;
  observedAt: string | null;
  note: string;
}

export interface TerrainFailure {
  ok: false;
  reason: string;
}

export type TerrainResult = TerrainReading | TerrainFailure;

const CACHE_TTL_MS = 60 * 60 * 1000;
const store = globalThis as unknown as { __phycoTerrainCache?: Map<string, { expires: number; value: TerrainResult }> };
const cache = store.__phycoTerrainCache ?? new Map<string, { expires: number; value: TerrainResult }>();
store.__phycoTerrainCache = cache;

function elevationAt(data: Uint8Array, width: number, channels: number, px: number, py: number): number {
  const offset = (py * width + px) * channels;
  const r = data[offset] ?? 0;
  const g = data[offset + 1] ?? 0;
  const b = data[offset + 2] ?? 0;
  return r * 256 + g + b / 256 - 32768;
}

export async function readTerrain(lat: number, lon: number): Promise<TerrainResult> {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const span = 2 ** ZOOM;
  const latRad = (lat * Math.PI) / 180;
  const xf = ((lon + 180) / 360) * span;
  const yf = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * span;
  const x = Math.floor(xf);
  const y = Math.floor(yf);
  const px = Math.min(255, Math.max(1, Math.floor((xf - x) * 256)));
  const py = Math.min(255, Math.max(1, Math.floor((yf - y) * 256)));
  const url = `${UPSTREAM}/${ZOOM}/${x}/${y}.png`;

  let value: TerrainResult;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(7000), headers: { accept: "image/png" } });
    if (!response.ok) {
      value = { ok: false, reason: `Terrain tile answered HTTP ${response.status}` };
    } else {
      const png = decodePng(new Uint8Array(await response.arrayBuffer()));
      const elevationM = Math.round(elevationAt(png.data, png.width, png.channels, px, py));
      const east = elevationAt(png.data, png.width, png.channels, Math.min(255, px + 1), py);
      const south = elevationAt(png.data, png.width, png.channels, px, Math.min(255, py + 1));
      const pixelMetres = (156543.03392 * Math.cos(latRad)) / span;
      const grade = Math.hypot((east - elevationM) / pixelMetres, (south - elevationM) / pixelMetres);
      value = {
        ok: true,
        elevationM,
        slopeDeg: Number((Math.atan(grade) * (180 / Math.PI)).toFixed(1)),
        pixelMetres: Math.round(pixelMetres),
        tile: `${ZOOM}/${x}/${y}`,
        source: "AWS Terrain Tiles (Mapzen/NASA/USGS terrarium mosaic)",
        url,
        observedAt: null,
        note: "A static DEM mosaic has no per-tile acquisition date, so no measurement time is claimed for elevation.",
      };
    }
  } catch (error) {
    value = { ok: false, reason: (error as Error).name === "TimeoutError" ? "Terrain tile timed out" : (error as Error).message };
  }

  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}
