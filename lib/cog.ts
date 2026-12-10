/**
 * MINIMAL CLOUD-OPTIMIZED GEOTIFF (COG) WINDOW READER.
 *
 * Sentinel-2 L2A scenes on Element 84 Earth Search point at COGs in the public
 * `sentinel-cogs` S3 bucket: little-endian, tiled (1024 px at 10 m, 512 px in
 * the overviews), DEFLATE-compressed with TIFF predictor 2, uint16, nodata 0.
 * There is no GDAL in the Worker, so this module reads the small window it needs
 * with HTTP range requests instead of downloading a 230 MB scene.
 *
 * Supported on purpose: single-band, little-endian, tiled GeoTIFFs, no
 * compression or DEFLATE, predictor 1 or 2, 8- or 16-bit unsigned samples. That
 * is exactly what Earth Search serves, and anything else raises a typed
 * `CogError` instead of silently returning wrong numbers.
 *
 * The reader never resamples: it returns the pixels of one IFD (the closest
 * overview at or above the requested resolution) plus the geotransform of the
 * window, and callers sample it by coordinate.
 */

export type CogErrorKind = "fetch" | "format" | "unsupported" | "range";

export class CogError extends Error {
  readonly kind: CogErrorKind;

  constructor(kind: CogErrorKind, message: string) {
    super(message);
    this.name = "CogError";
    this.kind = kind;
  }
}

const TYPE_SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8 };

const TAG = {
  imageWidth: 256,
  imageLength: 257,
  bitsPerSample: 258,
  compression: 259,
  samplesPerPixel: 277,
  rowsPerStrip: 278,
  stripOffsets: 273,
  stripByteCounts: 279,
  planarConfig: 284,
  predictor: 317,
  tileWidth: 322,
  tileLength: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  sampleFormat: 339,
  pixelScale: 33550,
  tiepoint: 33922,
  geoKeys: 34735,
  nodata: 42113,
} as const;

const HEADER_BYTES = 262_144;
const HOST_IS_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function readU16(buf: Uint8Array, offset: number, le: boolean): number {
  return le ? buf[offset] | (buf[offset + 1] << 8) : (buf[offset] << 8) | buf[offset + 1];
}

function readU32(buf: Uint8Array, offset: number, le: boolean): number {
  if (le) return (buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16) | (buf[offset + 3] << 24)) >>> 0;
  return ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;
}

async function fetchRange(href: string, start: number, endInclusive: number, timeoutMs: number): Promise<Uint8Array> {
  // A range request is the unit that fails most often on a flaky S3 edge. One
  // quiet retry with a wider timeout turns most of those into a usable scene
  // instead of "the newest image is incomplete" on the panel.
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(href, {
        headers: { Range: `bytes=${start}-${endInclusive}`, "accept-encoding": "identity" },
        signal: AbortSignal.timeout(timeoutMs + attempt * 1200),
      });
      if (res.status === 206) {
        return new Uint8Array(await res.arrayBuffer());
      }
      if (res.status === 200) {
        const length = Number(res.headers.get("content-length") ?? "0");
        if (length > 2_000_000) {
          throw new CogError("range", `the host ignored the Range header and started sending ${length} bytes; refusing to download a whole scene`);
        }
        const whole = new Uint8Array(await res.arrayBuffer());
        return whole.slice(start, Math.min(endInclusive + 1, whole.length));
      }
      if (attempt === 0 && (res.status === 429 || res.status >= 500)) {
        lastError = new CogError("fetch", `range request returned HTTP ${res.status} (${href})`);
        await new Promise((resolve) => setTimeout(resolve, 300));
        continue;
      }
      throw new CogError("fetch", `range request returned HTTP ${res.status} (${href})`);
    } catch (err) {
      // A typed COG error is an answer (404, bad format, ignored Range); only a
      // transport failure is worth one more try.
      if (err instanceof CogError) throw err;
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        continue;
      }
    }
  }
  const aborted = lastError instanceof Error && (lastError.name === "TimeoutError" || lastError.name === "AbortError");
  throw new CogError("fetch", aborted ? `range request timed out (${href})` : `range request failed (${href})`);
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new CogError("unsupported", "this runtime has no DecompressionStream, so DEFLATE tiles cannot be read");
  }
  // Copy into a plain ArrayBuffer so Response accepts it as a BodyInit in every runtime.
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const body = new Response(buffer).body;
  if (!body) throw new CogError("unsupported", "could not create a byte stream to decompress");
  const inflated = await new Response(body.pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
  return new Uint8Array(inflated);
}

export interface CogIfd {
  index: number;
  width: number;
  height: number;
  tileWidth: number;
  tileHeight: number;
  tilesAcross: number;
  tilesDown: number;
  tiled: boolean;
  resX: number;
  /** Positive pixel height in CRS units; row 0 is at originY and grows south. */
  resY: number;
  originX: number;
  originY: number;
  compression: number;
  predictor: number;
  bitsPerSample: number;
  sampleFormat: number;
  samplesPerPixel: number;
  nodata: number | null;
  epsg: number | null;
  tileOffsets: number[];
  tileByteCounts: number[];
}

export interface CogHeader {
  href: string;
  littleEndian: boolean;
  ifds: CogIfd[];
}

interface IfdEntry {
  tag: number;
  type: number;
  count: number;
  size: number;
  inline: boolean;
  fieldOffset: number;
  valueOffset: number;
}

interface HeaderCacheEntry {
  expires: number;
  value: CogHeader;
}

const headerCache = new Map<string, HeaderCacheEntry>();
const HEADER_TTL_MS = 60 * 60 * 1000;

async function numericValues(entry: IfdEntry | undefined, buf: Uint8Array, href: string, timeoutMs: number): Promise<number[]> {
  if (!entry) return [];
  let bytes: Uint8Array;
  if (entry.inline) {
    bytes = buf.subarray(entry.fieldOffset, entry.fieldOffset + 4);
  } else if (entry.valueOffset + entry.size <= buf.length) {
    bytes = buf.subarray(entry.valueOffset, entry.valueOffset + entry.size);
  } else {
    if (entry.valueOffset + entry.size > 8 * 1024 * 1024) throw new CogError("format", `tag ${entry.tag} array is implausibly large`);
    bytes = await fetchRange(href, entry.valueOffset, entry.valueOffset + entry.size - 1, timeoutMs);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: number[] = [];
  for (let i = 0; i < entry.count; i += 1) {
    const at = i * (TYPE_SIZES[entry.type] ?? 1);
    if (at + (TYPE_SIZES[entry.type] ?? 1) > view.byteLength) break;
    switch (entry.type) {
      case 1: // BYTE
      case 6: // SBYTE
      case 7: // UNDEFINED
        out.push(view.getUint8(at));
        break;
      case 3: // SHORT
        out.push(view.getUint16(at, true));
        break;
      case 4: // LONG
        out.push(view.getUint32(at, true));
        break;
      case 12: // DOUBLE
        out.push(view.getFloat64(at, true));
        break;
      case 16: // LONG8 — COG offsets fit comfortably in a double
        out.push(view.getUint32(at, true) + view.getUint32(at + 4, true) * 2 ** 32);
        break;
      case 11: // FLOAT
        out.push(view.getFloat32(at, true));
        break;
      default:
        break;
    }
  }
  return out;
}

async function asciiValue(entry: IfdEntry | undefined, buf: Uint8Array, href: string, timeoutMs: number): Promise<string | null> {
  if (!entry) return null;
  let bytes: Uint8Array;
  if (entry.inline) {
    bytes = buf.subarray(entry.fieldOffset, entry.fieldOffset + entry.count);
  } else if (entry.valueOffset + entry.size <= buf.length) {
    bytes = buf.subarray(entry.valueOffset, entry.valueOffset + entry.size);
  } else {
    bytes = await fetchRange(href, entry.valueOffset, entry.valueOffset + entry.size - 1, timeoutMs);
  }
  let text = "";
  for (const byte of bytes) {
    if (byte === 0) break;
    text += String.fromCharCode(byte);
  }
  return text;
}

function epsgFromGeoKeys(keys: number[]): number | null {
  if (keys.length < 4) return null;
  const count = keys[3];
  for (let i = 0; i < count; i += 1) {
    const at = 4 + i * 4;
    if (at + 3 >= keys.length) break;
    const keyId = keys[at];
    if (keyId === 3072) return keys[at + 3];
  }
  return null;
}

export async function readCogHeader(href: string, opts: { timeoutMs?: number } = {}): Promise<CogHeader> {
  const cached = headerCache.get(href);
  if (cached && cached.expires > Date.now()) return cached.value;

  const timeoutMs = opts.timeoutMs ?? 20_000;
  const buf = await fetchRange(href, 0, HEADER_BYTES - 1, timeoutMs);
  if (buf.length < 16) throw new CogError("format", "response is too short to be a TIFF header");
  const littleEndian = buf[0] === 0x49 && buf[1] === 0x49;
  if (!littleEndian) {
    throw new CogError("unsupported", "only little-endian GeoTIFFs are supported; this file uses the big-endian variant");
  }
  if (!HOST_IS_LE) throw new CogError("unsupported", "this runtime is big-endian, which the tile decoder does not handle");
  const magic = readU16(buf, 2, true);
  if (magic !== 42) throw new CogError("format", `not a classic TIFF (magic ${magic})`);

  const parsed: (Omit<CogIfd, "resX" | "resY" | "originX" | "originY" | "epsg"> & {
    resX: number | null;
    resY: number | null;
    originX: number | null;
    originY: number | null;
    epsg: number | null;
  })[] = [];
  let offset = readU32(buf, 4, true);
  let guard = 0;

  while (offset > 0 && guard < 16) {
    guard += 1;
    if (offset + 2 > buf.length) break;
    const entryCount = readU16(buf, offset, true);
    const entries = new Map<number, IfdEntry>();
    for (let i = 0; i < entryCount; i += 1) {
      const at = offset + 2 + i * 12;
      if (at + 12 > buf.length) throw new CogError("format", "IFD entry lies outside the fetched header");
      const tag = readU16(buf, at, true);
      const type = readU16(buf, at + 2, true);
      const count = readU32(buf, at + 4, true);
      const size = (TYPE_SIZES[type] ?? 1) * count;
      entries.set(tag, {
        tag,
        type,
        count,
        size,
        inline: size <= 4,
        fieldOffset: at + 8,
        valueOffset: readU32(buf, at + 8, true),
      });
    }

    const get = (tag: number): IfdEntry | undefined => entries.get(tag);
    const nums = (tag: number) => numericValues(get(tag), buf, href, timeoutMs);

    const width = (await nums(TAG.imageWidth))[0];
    const height = (await nums(TAG.imageLength))[0];
    if (!width || !height) {
      throw new CogError("format", `IFD at ${offset} has no image dimensions`);
    }
    const compression = (await nums(TAG.compression))[0] ?? 1;
    const predictor = (await nums(TAG.predictor))[0] ?? 1;
    const samplesPerPixel = (await nums(TAG.samplesPerPixel))[0] ?? 1;
    const bitsPerSample = (await nums(TAG.bitsPerSample))[0] ?? 8;
    const sampleFormat = (await nums(TAG.sampleFormat))[0] ?? 1;
    // Sentinel COGs carry the geotransform only on the full-resolution IFD; the
    // overviews inherit the origin and scale by their size ratio, as GDAL writes
    // them. Those fields are therefore optional here and resolved after the loop.
    const scale = await nums(TAG.pixelScale);
    const tie = await nums(TAG.tiepoint);
    const resX = scale.length >= 2 ? scale[0] : null;
    const resY = scale.length >= 2 ? scale[1] : null;
    const originX = tie.length >= 6 && resX != null ? tie[3] - tie[0] * resX : null;
    const originY = tie.length >= 6 && resY != null ? tie[4] + tie[1] * resY : null;
    const nodataText = await asciiValue(get(TAG.nodata), buf, href, timeoutMs);
    const nodata = nodataText != null && Number.isFinite(Number(nodataText)) ? Number(nodataText) : null;
    const epsg = epsgFromGeoKeys(await nums(TAG.geoKeys));

    const tileWidthRaw = (await nums(TAG.tileWidth))[0];
    const tileLengthRaw = (await nums(TAG.tileLength))[0];
    const tiled = Boolean(tileWidthRaw && tileLengthRaw);
    let tileWidth = tileWidthRaw ?? width;
    let tileHeight = tileLengthRaw ?? (await nums(TAG.rowsPerStrip))[0] ?? height;
    const offsets = tiled ? await nums(TAG.tileOffsets) : await nums(TAG.stripOffsets);
    const counts = tiled ? await nums(TAG.tileByteCounts) : await nums(TAG.stripByteCounts);
    if (!tiled) {
      // Strips span the full image width.
      tileWidth = width;
      tileHeight = tileHeight || height;
    }
    const tilesAcross = tiled ? Math.ceil(width / tileWidth) : 1;
    const tilesDown = tiled ? Math.ceil(height / tileHeight) : Math.max(1, Math.ceil(height / tileHeight));
    if (offsets.length < tilesAcross * tilesDown) {
      throw new CogError("format", `IFD has ${offsets.length} tile offsets but needs ${tilesAcross * tilesDown}`);
    }

    parsed.push({
      index: parsed.length,
      width,
      height,
      tileWidth,
      tileHeight,
      tilesAcross,
      tilesDown,
      tiled,
      resX,
      resY,
      originX,
      originY,
      compression,
      predictor,
      bitsPerSample,
      sampleFormat,
      samplesPerPixel,
      nodata,
      epsg,
      tileOffsets: offsets,
      tileByteCounts: counts,
    });

    offset = readU32(buf, offset + 2 + entryCount * 12, true);
  }

  if (!parsed.length) throw new CogError("format", "no IFDs found");

  const base = parsed[0];
  if (base.resX == null || base.resY == null || base.originX == null || base.originY == null) {
    throw new CogError("format", "the full-resolution IFD has no GeoTIFF pixel scale / tiepoint, so the window cannot be located");
  }

  const ifds: CogIfd[] = parsed.map((ifd) => {
    // Overviews inherit the base origin and scale by their own size ratio.
    const resX = ifd.resX ?? (base.resX! * base.width) / ifd.width;
    const resY = ifd.resY ?? (base.resY! * base.height) / ifd.height;
    return {
      ...ifd,
      resX,
      resY,
      originX: ifd.originX ?? base.originX!,
      originY: ifd.originY ?? base.originY!,
      epsg: ifd.epsg ?? base.epsg,
    };
  });

  const header: CogHeader = { href, littleEndian, ifds };
  headerCache.set(href, { expires: Date.now() + HEADER_TTL_MS, value: header });
  return header;
}

/** Pick the IFD whose pixel size is the exact (or next coarser) match for `targetRes`. */
export function pickIfd(ifds: CogIfd[], targetRes: number): CogIfd {
  const sorted = [...ifds].sort((a, b) => a.resX - b.resX);
  const exact = sorted.find((ifd) => Math.abs(ifd.resX - targetRes) / targetRes < 0.02);
  if (exact) return exact;
  const coarser = sorted.find((ifd) => ifd.resX >= targetRes);
  return coarser ?? sorted[sorted.length - 1];
}

async function decodeTile(bytes: Uint8Array, ifd: CogIfd): Promise<Float32Array> {
  if (ifd.samplesPerPixel > 1) throw new CogError("unsupported", "only single-band COGs are supported");
  if (ifd.sampleFormat !== 1 && ifd.sampleFormat !== 0) throw new CogError("unsupported", `sample format ${ifd.sampleFormat} is not unsigned integer`);

  let raw = bytes;
  if (ifd.compression === 8) raw = await inflate(bytes);
  else if (ifd.compression !== 1) throw new CogError("unsupported", `compression ${ifd.compression} is not supported (only none and DEFLATE)`);

  const pixels = ifd.tileWidth * ifd.tileHeight;
  const out = new Float32Array(pixels);

  if (ifd.bitsPerSample === 16) {
    if (raw.length < pixels * 2) throw new CogError("format", `decoded tile is ${raw.length} bytes, expected ${pixels * 2}`);
    const copy = raw.slice(0, pixels * 2);
    const view = new Uint16Array(copy.buffer, 0, pixels);
    if (ifd.predictor === 2) {
      for (let row = 0; row < ifd.tileHeight; row += 1) {
        const base = row * ifd.tileWidth;
        for (let col = 1; col < ifd.tileWidth; col += 1) {
          view[base + col] = (view[base + col] + view[base + col - 1]) & 0xffff;
        }
      }
    } else if (ifd.predictor !== 1) {
      throw new CogError("unsupported", `TIFF predictor ${ifd.predictor} is not supported`);
    }
    for (let i = 0; i < pixels; i += 1) out[i] = view[i];
    return out;
  }

  if (ifd.bitsPerSample === 8) {
    if (raw.length < pixels) throw new CogError("format", `decoded tile is ${raw.length} bytes, expected ${pixels}`);
    const copy = raw.slice(0, pixels);
    if (ifd.predictor === 2) {
      for (let row = 0; row < ifd.tileHeight; row += 1) {
        const base = row * ifd.tileWidth;
        for (let col = 1; col < ifd.tileWidth; col += 1) copy[base + col] = (copy[base + col] + copy[base + col - 1]) & 0xff;
      }
    } else if (ifd.predictor !== 1) {
      throw new CogError("unsupported", `TIFF predictor ${ifd.predictor} is not supported`);
    }
    for (let i = 0; i < pixels; i += 1) out[i] = copy[i];
    return out;
  }

  throw new CogError("unsupported", `${ifd.bitsPerSample}-bit samples are not supported (only 8 and 16)`);
}

export interface CogWindowRequest {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Desired pixel size in CRS units. An overview at or above it is used. */
  targetRes: number;
  /** Guard against accidentally asking for a continent. */
  maxSamples?: number;
  timeoutMs?: number;
}

export interface CogWindow {
  href: string;
  ifdIndex: number;
  /** Pixel size of the IFD actually read. */
  resX: number;
  resY: number;
  /** CRS coordinate of the top-left corner of pixel (0,0) of this window. */
  originX: number;
  originY: number;
  width: number;
  height: number;
  /** NaN marks nodata or a tile that does not exist. */
  data: Float32Array;
  /** True when the requested box extended past the raster and was clipped. */
  clipped: boolean;
}

export async function readCogWindow(href: string, req: CogWindowRequest): Promise<CogWindow> {
  const timeoutMs = req.timeoutMs ?? 20_000;
  const maxSamples = req.maxSamples ?? 700;
  const header = await readCogHeader(href, { timeoutMs });
  const ifd = pickIfd(header.ifds, req.targetRes);

  const colStart = Math.max(0, Math.floor((req.minX - ifd.originX) / ifd.resX));
  const colEnd = Math.min(ifd.width, Math.ceil((req.maxX - ifd.originX) / ifd.resX));
  const rowStart = Math.max(0, Math.floor((ifd.originY - req.maxY) / ifd.resY));
  const rowEnd = Math.min(ifd.height, Math.ceil((ifd.originY - req.minY) / ifd.resY));

  if (colEnd <= colStart || rowEnd <= rowStart) {
    throw new CogError("range", "the requested window does not intersect this raster");
  }
  const width = colEnd - colStart;
  const height = rowEnd - rowStart;
  if (width > maxSamples * 2 || height > maxSamples * 2) {
    throw new CogError("range", `window ${width}×${height} px is larger than the ${maxSamples} px sample cap`);
  }

  const data = new Float32Array(width * height).fill(Number.NaN);
  const tx0 = Math.floor(colStart / ifd.tileWidth);
  const tx1 = Math.floor((colEnd - 1) / ifd.tileWidth);
  const ty0 = Math.floor(rowStart / ifd.tileHeight);
  const ty1 = Math.floor((rowEnd - 1) / ifd.tileHeight);

  const tasks: { tx: number; ty: number; offset: number; length: number }[] = [];
  for (let ty = ty0; ty <= ty1; ty += 1) {
    for (let tx = tx0; tx <= tx1; tx += 1) {
      const index = ty * ifd.tilesAcross + tx;
      const offset = ifd.tileOffsets[index];
      const length = ifd.tileByteCounts[index];
      if (!offset || !length) continue; // sparse tile: leave as NaN
      tasks.push({ tx, ty, offset, length });
    }
  }

  let cursor = 0;
  const workers = Math.max(1, Math.min(4, tasks.length));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const task = tasks[cursor];
        cursor += 1;
        if (!task) return;
        const bytes = await fetchRange(href, task.offset, task.offset + task.length - 1, timeoutMs);
        const tile = await decodeTile(bytes, ifd);
        const tileX0 = task.tx * ifd.tileWidth;
        const tileY0 = task.ty * ifd.tileHeight;
        const xFrom = Math.max(colStart, tileX0);
        const xTo = Math.min(colEnd, tileX0 + ifd.tileWidth);
        const yFrom = Math.max(rowStart, tileY0);
        const yTo = Math.min(rowEnd, tileY0 + ifd.tileHeight);
        for (let row = yFrom; row < yTo; row += 1) {
          for (let col = xFrom; col < xTo; col += 1) {
            const value = tile[(row - tileY0) * ifd.tileWidth + (col - tileX0)];
            const target = (row - rowStart) * width + (col - colStart);
            data[target] = ifd.nodata != null && value === ifd.nodata ? Number.NaN : value;
          }
        }
      }
    }),
  );

  const clipped =
    req.minX < ifd.originX ||
    req.maxX > ifd.originX + ifd.width * ifd.resX ||
    req.minY < ifd.originY - ifd.height * ifd.resY ||
    req.maxY > ifd.originY;

  return {
    href,
    ifdIndex: ifd.index,
    resX: ifd.resX,
    resY: ifd.resY,
    originX: ifd.originX + colStart * ifd.resX,
    originY: ifd.originY - rowStart * ifd.resY,
    width,
    height,
    data,
    clipped,
  };
}

/** Nearest-neighbour sampler over a window, in the window's CRS coordinates. */
export function windowSampler(win: CogWindow): (x: number, y: number) => number {
  return (x: number, y: number): number => {
    const col = Math.floor((x - win.originX) / win.resX);
    const row = Math.floor((win.originY - y) / win.resY);
    if (col < 0 || row < 0 || col >= win.width || row >= win.height) return Number.NaN;
    return win.data[row * win.width + col];
  };
}
