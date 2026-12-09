/**
 * The one bloom box used by the map and the Sentinel-2 loader.
 *
 * Kept separate from `lib/sentinel2.ts` so UI code can import the box/place
 * without pulling `geotiff` and `proj4` into the initial client bundle.
 */
export const BLOOM_BBOX: [number, number, number, number] = [-83.4, 41.72, -83.25, 41.84];
export const BLOOM_PLACE = "Western Lake Erie · Maumee Bay, Ohio";
export const BLOOM_COLLECTION = "sentinel-2-l2a";
export const BLOOM_SIZE = 256;
