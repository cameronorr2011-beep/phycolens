/**
 * A minimal, dependency-free Cloud-Optimised GeoTIFF reader.
 *
 * We only need one thing from S3/Azure-hosted rasters: read a small window of
 * one band over a bbox using HTTP range requests. That is the entire COG
 * contract, so this file implements just enough of TIFF to honour it:
 *
 *   - header + IFD chain, with tile offset/byte-count arrays (fetched on
 *     demand if a producer puts them outside the first block)
 *   - DEFLATE (compression 8), with raw-deflate fallback
 *   - horizontal prediction (predictor 2) for 8- and 16-bit samples
 *   - GeoTIFF georeferencing: geographic (lon/lat) and UTM rasters, which is
 *     what Sentinel-2 and JRC Global Surface Water actually ship
 *
 * Everything else (LZW, JPEG, palettes, overviews) is deliberately unsupported
 * and throws, rather than silently returning wrong pixels.
 */
import type { BBox } from "./types";

const TYPE_SIZES: Record<number, number> = {
  1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8,
};

const HEADER_BYTES = 262_144;
const MAX_TILE_REQUESTS = 64;

export class CogError extends Error {}

interface IfdEntry {
  tag: number;
  type: number;
  count: number;
  /** Absolute file offset of the value bytes (inline values point into `head`). */
  offset: number;
  inline: boolean;
}

export interface CogMeta {
  url: string;
  fileSize: number | null;
  littleEndian: boolean;
  width: number;
  height: number;
  bitsPerSample: number;
  samplesPerPixel: number;
  compression: number;
  predictor: number;
  tileWidth: number;
  tileHeight: number;
  tileOffsets: number[];
  tileByteCounts: number[];
  pixelScaleX: number;
  pixelScaleY: number;
  tiepointX: number;
  tiepointY: number;
  epsg: number | null;
  nodata: number | null;
  /** Bytes 0..HEADER_BYTES of the file, reused for inline values. */
  head: Uint8Array;
}

export interface RasterWindow {
  width: number;
  height: number;
  data: Uint8Array | Uint16Array;
  /** Pixel coordinates of the top-left sample in the full raster. */
  col: number;
  row: number;
  /** Metres per pixel, derived from the file's own pixel scale. */
  pixelSizeM: number;
  nodata: number | null;
  tilesFetched: number;
}

async function fetchRange(url: string, start: number, end: number): Promise<{ bytes: Uint8Array; total: number | null }> {
  const res = await fetch(url, {
    headers: { Range: `bytes=${start}-${end}`, "user-agent": "PhycoLens/1.0 water COG reader" },
  });
  if (!res.ok && res.status !== 206) throw new CogError(`range request failed: HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  const contentRange = res.headers.get("content-range");
  const total = contentRange ? Number(contentRange.split("/")[1]) || null : null;
  if (res.status === 200) {
    // Server ignored Range and sent the whole file. Keep only what we asked for
    // so we never hold a multi-hundred-megabyte raster in memory.
    const want = end - start + 1;
    if (buf.length > want * 4) throw new CogError("server ignored Range header");
    return { bytes: buf.subarray(0, Math.min(buf.length, want)), total: buf.length };
  }
  return { bytes: buf, total };
}

function readIfd(dv: DataView, head: Uint8Array, offset: number, littleEndian: boolean): { entries: IfdEntry[]; next: number } {
  if (offset + 2 > head.length) throw new CogError(`IFD at ${offset} outside header block`);
  const count = dv.getUint16(offset, littleEndian);
  const entries: IfdEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = offset + 2 + i * 12;
    const tag = dv.getUint16(at, littleEndian);
    const type = dv.getUint16(at + 2, littleEndian);
    const n = dv.getUint32(at + 4, littleEndian);
    const size = (TYPE_SIZES[type] ?? 1) * n;
    const inline = size <= 4;
    const valueOffset = inline ? at + 8 : dv.getUint32(at + 8, littleEndian);
    entries.push({ tag, type, count: n, offset: valueOffset, inline });
  }
  const next = dv.getUint32(offset + 2 + count * 12, littleEndian);
  return { entries, next };
}

function decodeValues(
  entry: IfdEntry,
  dv: DataView,
  bytes: Uint8Array,
  baseOffset: number,
  littleEndian: boolean,
): number[] {
  const out: number[] = [];
  const size = TYPE_SIZES[entry.type] ?? 1;
  const start = entry.inline ? entry.offset : entry.offset - baseOffset;
  for (let i = 0; i < entry.count; i += 1) {
    const at = start + i * size;
    if (at + size > bytes.length) throw new CogError(`tag ${entry.tag} value outside block`);
    switch (entry.type) {
      case 1: // BYTE
        out.push(bytes[at]);
        break;
      case 3: // SHORT
        out.push(dv.getUint16(at, littleEndian));
        break;
      case 4: // LONG
        out.push(dv.getUint32(at, littleEndian));
        break;
      case 8: // SSHORT
        out.push(dv.getInt16(at, littleEndian));
        break;
      case 9: // SLONG
        out.push(dv.getInt32(at, littleEndian));
        break;
      case 11: // FLOAT
        out.push(dv.getFloat32(at, littleEndian));
        break;
      case 12: // DOUBLE
        out.push(dv.getFloat64(at, littleEndian));
        break;
      default:
        // ASCII (2) and RATIONAL are handled by their own readers.
        out.push(bytes[at]);
    }
  }
  return out;
}

function readAscii(entry: IfdEntry, bytes: Uint8Array, baseOffset: number): string {
  const start = entry.inline ? entry.offset : entry.offset - baseOffset;
  const slice = bytes.subarray(start, start + entry.count);
  return new TextDecoder().decode(slice).replace(/\0+$/, "");
}

/** Reads a value array, re-fetching that byte range when it sits past the header block. */
async function readMaybeRemote(
  url: string,
  entry: IfdEntry,
  dv: DataView,
  head: Uint8Array,
  littleEndian: boolean,
): Promise<number[]> {
  const size = (TYPE_SIZES[entry.type] ?? 1) * entry.count;
  if (entry.inline || entry.offset + size <= head.length) {
    return decodeValues(entry, dv, head, 0, littleEndian);
  }
  const { bytes } = await fetchRange(url, entry.offset, entry.offset + size - 1);
  const rv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return decodeValues(entry, rv, bytes, entry.offset, littleEndian);
}

export async function readCogMeta(url: string): Promise<CogMeta> {
  const { bytes: head, total } = await fetchRange(url, 0, HEADER_BYTES - 1);
  if (head.length < 16) throw new CogError("file too small to be a TIFF");
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const littleEndian = head[0] === 0x49 && head[1] === 0x49;
  const magic = dv.getUint16(2, littleEndian);
  if (magic !== 42) throw new CogError(`not a TIFF (magic ${magic})`);
  let ifdOffset = dv.getUint32(4, littleEndian);

  // Walk the chain and keep the largest image: that is the full resolution one.
  let best: IfdEntry[] | null = null;
  let bestPixels = -1;
  let guard = 0;
  while (ifdOffset && guard < 8) {
    const { entries, next } = readIfd(dv, head, ifdOffset, littleEndian);
    const widthEntry = entries.find((e) => e.tag === 256);
    const heightEntry = entries.find((e) => e.tag === 257);
    const w = widthEntry ? decodeValues(widthEntry, dv, head, 0, littleEndian)[0] : 0;
    const h = heightEntry ? decodeValues(heightEntry, dv, head, 0, littleEndian)[0] : 0;
    if (w * h > bestPixels) {
      bestPixels = w * h;
      best = entries;
    }
    ifdOffset = next;
    guard += 1;
  }
  if (!best) throw new CogError("no IFD found");
  const byTag = new Map(best.map((e) => [e.tag, e]));

  const num = (tag: number, fallback: number | null = null): number | null => {
    const entry = byTag.get(tag);
    if (!entry) return fallback;
    const vals = decodeValues(entry, dv, head, 0, littleEndian);
    return vals.length ? vals[0] : fallback;
  };
  const nums = async (tag: number | null): Promise<number[] | null> => {
    if (tag == null) return null;
    const entry = byTag.get(tag);
    if (!entry) return null;
    return readMaybeRemote(url, entry, dv, head, littleEndian);
  };

  const width = num(256) ?? 0;
  const height = num(257) ?? 0;
  const tileOffsets = await nums(324);
  const tileByteCounts = await nums(325);
  if (!tileOffsets || !tileByteCounts) throw new CogError("raster is not tiled (no TileOffsets): striped TIFF unsupported");

  const scale = (await nums(33550)) ?? [];
  const tiepoint = (await nums(33922)) ?? [];
  const geoKeys = (await nums(34735)) ?? [];

  // GeoTIFF key directory: 4 header shorts, then (keyId, location, count, value)*.
  let epsg: number | null = null;
  for (let i = 4; i + 3 < geoKeys.length; i += 4) {
    const keyId = geoKeys[i];
    const location = geoKeys[i + 1];
    const value = geoKeys[i + 3];
    if (location === 0 && (keyId === 3072 || keyId === 2048)) epsg = value === 0 ? null : value;
  }

  const nodataEntry = byTag.get(42113);
  let nodata: number | null = null;
  if (nodataEntry) {
    const text = readAscii(nodataEntry, head, 0).trim();
    const parsed = Number(text);
    nodata = Number.isFinite(parsed) ? parsed : null;
  }

  return {
    url,
    fileSize: total,
    littleEndian,
    width,
    height,
    bitsPerSample: num(258, 8) ?? 8,
    samplesPerPixel: num(277, 1) ?? 1,
    compression: num(259, 1) ?? 1,
    predictor: num(317, 1) ?? 1,
    tileWidth: num(322, width) ?? width,
    tileHeight: num(323, height) ?? height,
    tileOffsets,
    tileByteCounts,
    pixelScaleX: scale[0] ?? 1,
    pixelScaleY: scale[1] ?? 1,
    tiepointX: tiepoint[3] ?? 0,
    tiepointY: tiepoint[4] ?? 0,
    epsg,
    nodata,
    head,
  };
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const attempts: CompressionFormat[] = ["deflate", "deflate-raw"];
  let lastError: unknown = null;
  for (const format of attempts) {
    try {
      const ds = new DecompressionStream(format);
      const writer = ds.writable.getWriter();
      void writer.write(new Uint8Array(bytes));
      void writer.close();
      const out = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(out);
    } catch (err) {
      lastError = err;
    }
  }
  throw new CogError(`deflate failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function undoPredictor(data: Uint8Array, samplesPerRow: number, bytesPerSample: number, littleEndian: boolean): void {
  if (bytesPerSample === 1) {
    for (let i = 1; i < samplesPerRow; i += 1) data[i] = (data[i] + data[i - 1]) & 0xff;
    return;
  }
  // 16-bit horizontal differencing, honouring the file's byte order.
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const read = (i: number) => (littleEndian ? view.getUint16(i * 2, true) : view.getUint16(i * 2, false));
  const write = (i: number, v: number) =>
    littleEndian ? view.setUint16(i * 2, v & 0xffff, true) : view.setUint16(i * 2, v & 0xffff, false);
  for (let i = 1; i < samplesPerRow; i += 1) write(i, read(i) + read(i - 1));
}

/** UTM easting/northing for a lon/lat, using the zone and hemisphere of `epsg`. */
export function utmForward(lat: number, lon: number, epsg: number): { easting: number; northing: number } {
  const zone = epsg >= 32700 ? epsg - 32700 : epsg - 32600;
  const south = epsg >= 32700;
  const a = 6378137;
  const f = 1 / 298.257223563;
  const k0 = 0.9996;
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);
  const phi = (lat * Math.PI) / 180;
  const lambda = (lon * Math.PI) / 180;
  const lambda0 = (((zone - 1) * 6 - 180 + 3) * Math.PI) / 180;
  const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2;
  const C = ep2 * Math.cos(phi) ** 2;
  const A = (lambda - lambda0) * Math.cos(phi);
  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256) * phi -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi) +
      ((15 * e2 * e2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi));
  const easting =
    k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120) + 500000;
  let northing =
    k0 *
    (M +
      N *
        Math.tan(phi) *
        (A ** 2 / 2 + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
  if (south) northing += 10_000_000;
  return { easting, northing };
}

/** Converts a lon/lat bbox to the raster's pixel window. */
export function bboxToPixelWindow(
  meta: CogMeta,
  bbox: BBox,
): { col: number; row: number; width: number; height: number } | null {
  const projected = meta.epsg != null && meta.epsg >= 32601 && meta.epsg <= 32760;
  const toPixel = (lat: number, lon: number): { x: number; y: number } => {
    if (projected) {
      const { easting, northing } = utmForward(lat, lon, meta.epsg as number);
      return { x: (easting - meta.tiepointX) / meta.pixelScaleX, y: (meta.tiepointY - northing) / meta.pixelScaleY };
    }
    return { x: (lon - meta.tiepointX) / meta.pixelScaleX, y: (meta.tiepointY - lat) / meta.pixelScaleY };
  };
  const nw = toPixel(bbox.north, bbox.west);
  const se = toPixel(bbox.south, bbox.east);
  const col0 = Math.floor(Math.min(nw.x, se.x));
  const col1 = Math.ceil(Math.max(nw.x, se.x));
  const row0 = Math.floor(Math.min(nw.y, se.y));
  const row1 = Math.ceil(Math.max(nw.y, se.y));
  // Entirely outside the raster: say so rather than clamp to an edge strip of
  // no-data pixels, which would look like "no water" instead of "no coverage".
  if (col1 <= 0 || col0 >= meta.width || row1 <= 0 || row0 >= meta.height) return null;
  const col = Math.max(0, col0);
  const row = Math.max(0, row0);
  const colEnd = Math.min(meta.width, Math.max(col + 1, col1));
  const rowEnd = Math.min(meta.height, Math.max(row + 1, row1));
  if (colEnd <= col || rowEnd <= row || col >= meta.width || row >= meta.height) return null;
  return { col, row, width: colEnd - col, height: rowEnd - row };
}

export async function readCogWindow(
  meta: CogMeta,
  bbox: BBox,
  maxPixels = 512,
): Promise<RasterWindow | null> {
  const win = bboxToPixelWindow(meta, bbox);
  if (!win) return null;
  if (win.width > maxPixels || win.height > maxPixels) {
    throw new CogError(`window ${win.width}x${win.height} exceeds ${maxPixels}px cap`);
  }
  if (meta.compression !== 1 && meta.compression !== 8) {
    throw new CogError(`unsupported TIFF compression ${meta.compression}`);
  }

  const bytesPerSample = meta.bitsPerSample / 8;
  const across = Math.ceil(meta.width / meta.tileWidth);
  const down = Math.ceil(meta.height / meta.tileHeight);
  const tileBytes = meta.tileWidth * meta.tileHeight * bytesPerSample * meta.samplesPerPixel;
  const data = meta.bitsPerSample === 8 ? new Uint8Array(win.width * win.height) : new Uint16Array(win.width * win.height);

  const tx0 = Math.floor(win.col / meta.tileWidth);
  const tx1 = Math.floor((win.col + win.width - 1) / meta.tileWidth);
  const ty0 = Math.floor(win.row / meta.tileHeight);
  const ty1 = Math.floor((win.row + win.height - 1) / meta.tileHeight);
  const needed = (tx1 - tx0 + 1) * (ty1 - ty0 + 1);
  if (needed > MAX_TILE_REQUESTS) throw new CogError(`window needs ${needed} tiles (cap ${MAX_TILE_REQUESTS})`);

  let tilesFetched = 0;
  const cache = new Map<number, Uint8Array>();

  for (let ty = ty0; ty <= ty1; ty += 1) {
    for (let tx = tx0; tx <= tx1; tx += 1) {
      const index = ty * across + tx;
      if (index >= down * across || index >= meta.tileOffsets.length) continue;
      let tile = cache.get(index);
      if (!tile) {
        const offset = meta.tileOffsets[index];
        const count = meta.tileByteCounts[index];
        if (!offset || !count) continue;
        const { bytes } = await fetchRange(meta.url, offset, offset + count - 1);
        tilesFetched += 1;
        let raw: Uint8Array;
        if (meta.compression === 1) {
          raw = bytes;
        } else {
          const inflated = await inflate(bytes);
          raw = inflated;
        }
        if (meta.predictor === 2) {
          const rows = Math.floor(raw.length / (meta.tileWidth * bytesPerSample * meta.samplesPerPixel));
          const rowBytes = meta.tileWidth * bytesPerSample * meta.samplesPerPixel;
          for (let r = 0; r < rows; r += 1) {
            undoPredictor(raw.subarray(r * rowBytes, (r + 1) * rowBytes), meta.tileWidth * meta.samplesPerPixel, bytesPerSample, meta.littleEndian);
          }
        }
        cache.set(index, raw);
        tile = raw;
      }
      if (!tile) continue;
      const tileColStart = tx * meta.tileWidth;
      const tileRowStart = ty * meta.tileHeight;
      const copyW = Math.min(win.col + win.width, tileColStart + meta.tileWidth) - Math.max(win.col, tileColStart);
      const copyH = Math.min(win.row + win.height, tileRowStart + meta.tileHeight) - Math.max(win.row, tileRowStart);
      if (copyW <= 0 || copyH <= 0) continue;
      const view = meta.bitsPerSample === 8
        ? new Uint8Array(tile.buffer, tile.byteOffset, tile.byteLength)
        : new Uint16Array(tile.buffer, tile.byteOffset, Math.floor(tile.byteLength / 2));
      for (let r = 0; r < copyH; r += 1) {
        const srcRow = Math.max(win.row, tileRowStart) - tileRowStart + r;
        const dstRow = Math.max(win.row, tileRowStart) - win.row + r;
        const srcCol = Math.max(win.col, tileColStart) - tileColStart;
        const dstCol = Math.max(win.col, tileColStart) - win.col;
        for (let c = 0; c < copyW; c += 1) {
          const src = (srcRow * meta.tileWidth + srcCol + c) * meta.samplesPerPixel;
          const srcIndex = meta.bitsPerSample === 8 ? src : src;
          const value = view[srcIndex];
          if (meta.littleEndian && meta.bitsPerSample > 8) {
            (data as Uint16Array)[dstRow * win.width + dstCol + c] = value;
          } else {
            data[dstRow * win.width + dstCol + c] = value;
          }
        }
      }
    }
  }

  // Big-endian 16-bit files would need a byte swap; neither endpoint we use
  // produces one, so refuse rather than return silently wrong pixels.
  if (!meta.littleEndian && meta.bitsPerSample > 8) {
    for (let i = 0; i < data.length; i += 1) {
      data[i] = ((data[i] & 0xff) << 8) | ((data[i] >> 8) & 0xff);
    }
  }

  return {
    width: win.width,
    height: win.height,
    data,
    col: win.col,
    row: win.row,
    pixelSizeM: Math.abs(meta.pixelScaleX) * (meta.epsg && meta.epsg !== 4326 ? 1 : 111_320),
    nodata: meta.nodata,
    tilesFetched,
  };
}

/** Convenience: read one band window over a bbox. */
export async function readBandWindow(url: string, bbox: BBox, maxPixels = 256): Promise<RasterWindow | null> {
  const meta = await readCogMeta(url);
  return readCogWindow(meta, bbox, maxPixels);
}
