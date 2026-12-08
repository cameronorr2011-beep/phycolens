/**
 * THREE-BAND, 8-BIT COG WINDOWS — the Sentinel-2 true-colour (TCI) reader.
 *
 * `lib/cog.ts` deliberately supports one unsigned band at a time, because that
 * is all the NDWI/NDCI reader needs and a narrow guarantee is easier to trust.
 * The map layer needs something different: TCI.tif is uint8 with three samples
 * per pixel, PlanarConfiguration 1 (pixel-interleaved), DEFLATE with TIFF
 * predictor 2, nodata 0. That decode path lives here instead of widening the
 * single-band module.
 *
 * Only the IFD parsing is shared (`readCogHeader` from lib/cog.ts); range
 * requests and inflation are small enough to keep local, so this file has no
 * hidden coupling to the indices code.
 */

import { CogError, pickIfd, readCogHeader } from "./cog";
import type { CogIfd } from "./cog";

const HOST_IS_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

async function fetchRange(href: string, start: number, endInclusive: number, timeoutMs: number): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(href, {
      headers: { Range: `bytes=${start}-${endInclusive}`, "accept-encoding": "identity" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const aborted = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new CogError("fetch", aborted ? `range request timed out (${href})` : `range request failed (${href})`);
  }
  if (res.status === 206) return new Uint8Array(await res.arrayBuffer());
  if (res.status === 200) {
    const length = Number(res.headers.get("content-length") ?? "0");
    if (length > 2_000_000) {
      throw new CogError("range", `the host ignored the Range header and started sending ${length} bytes; refusing to download a whole scene`);
    }
    const whole = new Uint8Array(await res.arrayBuffer());
    return whole.slice(start, Math.min(endInclusive + 1, whole.length));
  }
  throw new CogError("fetch", `range request returned HTTP ${res.status} (${href})`);
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new CogError("unsupported", "this runtime has no DecompressionStream, so DEFLATE tiles cannot be read");
  }
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const body = new Response(buffer).body;
  if (!body) throw new CogError("unsupported", "could not create a byte stream to decompress");
  const inflated = await new Response(body.pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
  return new Uint8Array(inflated);
}

async function decodeRgbTile(bytes: Uint8Array, ifd: CogIfd): Promise<Uint8Array> {
  if (ifd.samplesPerPixel !== 3) {
    throw new CogError("unsupported", `expected 3 samples per pixel in a true-colour COG, found ${ifd.samplesPerPixel}`);
  }
  if (ifd.bitsPerSample !== 8) {
    throw new CogError("unsupported", `true-colour COGs must be 8-bit; this one is ${ifd.bitsPerSample}-bit`);
  }

  let raw = bytes;
  if (ifd.compression === 8) raw = await inflate(bytes);
  else if (ifd.compression !== 1) {
    throw new CogError("unsupported", `compression ${ifd.compression} is not supported (only none and DEFLATE)`);
  }

  const rowBytes = ifd.tileWidth * 3;
  const needed = rowBytes * ifd.tileHeight;
  if (raw.length < needed) throw new CogError("format", `decoded RGB tile is ${raw.length} bytes, expected ${needed}`);
  const out = raw.slice(0, needed);

  if (ifd.predictor === 2) {
    // Horizontal differencing with stride 3 for pixel-interleaved samples.
    for (let row = 0; row < ifd.tileHeight; row += 1) {
      const base = row * rowBytes;
      for (let i = 3; i < rowBytes; i += 1) out[base + i] = (out[base + i] + out[base + i - 3]) & 0xff;
    }
  } else if (ifd.predictor !== 1) {
    throw new CogError("unsupported", `TIFF predictor ${ifd.predictor} is not supported`);
  }
  return out;
}

export interface CogRgbWindowRequest {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Desired pixel size in CRS units; the nearest overview at or above it is read. */
  targetRes: number;
  /** Guard against accidentally asking for a continent. */
  maxSamples?: number;
  timeoutMs?: number;
}

export interface CogRgbWindow {
  href: string;
  ifdIndex: number;
  resX: number;
  resY: number;
  originX: number;
  originY: number;
  width: number;
  height: number;
  /** Pixel-interleaved RGB, width*height*3 bytes. */
  rgb: Uint8Array;
  /** 1 where the pixel is real data, 0 for nodata or a sparse tile. */
  valid: Uint8Array;
  clipped: boolean;
}

export async function readCogRgbWindow(href: string, req: CogRgbWindowRequest): Promise<CogRgbWindow> {
  if (!HOST_IS_LE) throw new CogError("unsupported", "this runtime is big-endian, which the tile decoder does not handle");

  const timeoutMs = req.timeoutMs ?? 20_000;
  const maxSamples = req.maxSamples ?? 700;
  const header = await readCogHeader(href, { timeoutMs });
  const ifd = pickIfd(header.ifds, req.targetRes);

  const colStart = Math.max(0, Math.floor((req.minX - ifd.originX) / ifd.resX));
  const colEnd = Math.min(ifd.width, Math.ceil((req.maxX - ifd.originX) / ifd.resX));
  const rowStart = Math.max(0, Math.floor((ifd.originY - req.maxY) / ifd.resY));
  const rowEnd = Math.min(ifd.height, Math.ceil((ifd.originY - req.minY) / ifd.resY));

  if (colEnd <= colStart || rowEnd <= rowStart) throw new CogError("range", "the requested window does not intersect this raster");
  const width = colEnd - colStart;
  const height = rowEnd - rowStart;
  if (width > maxSamples * 2 || height > maxSamples * 2) {
    throw new CogError("range", `window ${width}×${height} px is larger than the ${maxSamples} px sample cap`);
  }

  const rgb = new Uint8Array(width * height * 3);
  const valid = new Uint8Array(width * height);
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
      if (!offset || !length) continue; // sparse tile: stays transparent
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
        const tile = await decodeRgbTile(await fetchRange(href, task.offset, task.offset + task.length - 1, timeoutMs), ifd);
        const tileX0 = task.tx * ifd.tileWidth;
        const tileY0 = task.ty * ifd.tileHeight;
        const xFrom = Math.max(colStart, tileX0);
        const xTo = Math.min(colEnd, tileX0 + ifd.tileWidth);
        const yFrom = Math.max(rowStart, tileY0);
        const yTo = Math.min(rowEnd, tileY0 + ifd.tileHeight);
        for (let row = yFrom; row < yTo; row += 1) {
          for (let col = xFrom; col < xTo; col += 1) {
            const src = ((row - tileY0) * ifd.tileWidth + (col - tileX0)) * 3;
            const r = tile[src];
            const g = tile[src + 1];
            const b = tile[src + 2];
            const target = (row - rowStart) * width + (col - colStart);
            const nodata = ifd.nodata;
            if (nodata != null && r === nodata && g === nodata && b === nodata) continue;
            rgb[target * 3] = r;
            rgb[target * 3 + 1] = g;
            rgb[target * 3 + 2] = b;
            valid[target] = 1;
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
    rgb,
    valid,
    clipped,
  };
}
