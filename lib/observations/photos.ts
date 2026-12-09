/**
 * Photo intake: prove it is an image, remove every piece of metadata, cap size,
 * hash what is left.
 *
 * Why container surgery instead of a decoder: a Worker has no canvas and this
 * project refuses to add an image codec it cannot run on Workers. So we walk the
 * file's own segment/chunk structure and rewrite it without the metadata
 * segments — that is a real re-encode of the container, and the pixels are
 * carried over untouched. EXIF (including GPS), XMP, IPTC, comments and
 * PNG text chunks are dropped; a file that would need re-sampling is rejected
 * with a clear message rather than quietly stored at the wrong size.
 */
import { OBSERVATION_LIMITS } from "./model";

export interface PhotoResult {
  ok: true;
  mime: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  bytes: number;
  data: Uint8Array;
  hash: string;
  removed: string[];
}

export type PhotoError = { ok: false; error: string };

const EXIF_NAMES: Record<number, string> = {
  0xe0: "JFIF (APP0, kept only as a header we rewrite)",
  0xe1: "Exif/XMP (APP1)",
  0xe2: "ICC profile (APP2)",
  0xe3: "APP3",
  0xe4: "APP4",
  0xe5: "APP5",
  0xe6: "APP6",
  0xe7: "APP7",
  0xe8: "APP8",
  0xe9: "APP9",
  0xea: "APP10",
  0xeb: "APP11",
  0xec: "APP12",
  0xed: "APP13 (IPTC)",
  0xee: "APP14 (Adobe)",
  0xef: "APP15",
  0xfe: "JPEG comment",
};

function sniff(head: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (
    head.length >= 8 &&
    head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 &&
    head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    head.length >= 12 &&
    head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 &&
    head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** JPEG: keep SOI + the frames/scans, drop every APPn and COM segment. */
function stripJpeg(bytes: Uint8Array): { out: Uint8Array; width: number; height: number; removed: string[] } | PhotoError {
  const parts: Uint8Array[] = [];
  const removed: string[] = [];
  let width = 0;
  let height = 0;
  let i = 0;
  // SOI
  parts.push(bytes.subarray(0, 2));
  i = 2;

  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return { ok: false, error: "Corrupt JPEG: expected a marker where the next segment starts." };
    let marker = bytes[i + 1];
    while (marker === 0xff) {
      i += 1;
      marker = bytes[i + 1];
    }
    // Start of scan and later: copy the rest of the stream verbatim.
    if (marker === 0xda) {
      parts.push(bytes.subarray(i));
      i = bytes.length;
      break;
    }
    if (marker === 0xd9) {
      parts.push(bytes.subarray(i, i + 2));
      i += 2;
      break;
    }
    // Standalone markers (RSTn, TEM) carry no length.
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(bytes.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > bytes.length) return { ok: false, error: "Corrupt JPEG: truncated segment length." };
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (length < 2 || i + 2 + length > bytes.length) return { ok: false, error: "Corrupt JPEG: segment runs past the end of the file." };
    const segment = bytes.subarray(i, i + 2 + length);
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const isComment = marker === 0xfe;

    if (isApp || isComment) {
      removed.push(EXIF_NAMES[marker] ?? `APP${marker - 0xe0}`);
      // APP0's density fields are harmless but it also carries a thumbnail in
      // JFIF extensions; dropping it entirely is safer and still valid.
    } else {
      parts.push(segment);
      // SOF0..SOF15 (excluding DHT=C4, JPG=C8, DAC=CC) carry the dimensions.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (length >= 7) {
          height = (bytes[i + 5] << 8) | bytes[i + 6];
          width = (bytes[i + 7] << 8) | bytes[i + 8];
        }
      }
    }
    i += 2 + length;
  }

  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return { out, width, height, removed };
}

/** PNG: keep the critical chunks and transparency, drop every ancillary one. */
function stripPng(bytes: Uint8Array): { out: Uint8Array; width: number; height: number; removed: string[] } | PhotoError {
  const KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS"]);
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  const removed: string[] = [];
  let width = 0;
  let height = 0;
  let i = 8;
  while (i + 8 <= bytes.length) {
    const length = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
    const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
    const end = i + 12 + length;
    if (end > bytes.length) return { ok: false, error: "Corrupt PNG: chunk runs past the end of the file." };
    if (type === "IHDR" && length >= 8) {
      width = ((bytes[i + 8] << 24) | (bytes[i + 9] << 16) | (bytes[i + 10] << 8) | bytes[i + 11]) >>> 0;
      height = ((bytes[i + 12] << 24) | (bytes[i + 13] << 16) | (bytes[i + 14] << 8) | bytes[i + 15]) >>> 0;
    }
    if (KEEP.has(type)) {
      parts.push(bytes.subarray(i, end));
    } else {
      removed.push(`PNG ${type}`);
    }
    i = end;
    if (type === "IEND") break;
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return { out, width, height, removed };
}

/** WebP: rebuild the RIFF so EXIF/XMP/ICCP chunks are gone. */
function stripWebp(bytes: Uint8Array): { out: Uint8Array; width: number; height: number; removed: string[] } | PhotoError {
  const KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"]);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept: { id: string; data: Uint8Array }[] = [];
  const removed: string[] = [];
  let width = 0;
  let height = 0;
  let i = 12;
  const declared = dv.getUint32(4, true) + 8;
  const limit = Math.min(bytes.length, declared || bytes.length);
  while (i + 8 <= limit) {
    const id = String.fromCharCode(bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]);
    const size = dv.getUint32(i + 4, true);
    const end = i + 8 + size + (size % 2);
    if (end > bytes.length) return { ok: false, error: "Corrupt WebP: chunk runs past the end of the file." };
    const body = bytes.subarray(i, Math.min(end, bytes.length));
    if (!KEEP.has(id)) {
      removed.push(id === "EXIF" ? "WebP EXIF (GPS)" : id === "XMP " ? "WebP XMP" : `WebP ${id}`);
    } else {
      kept.push({ id, data: body });
      if (id === "VP8X" && size >= 10) {
        width = 1 + (bytes[i + 12] | (bytes[i + 13] << 8) | (bytes[i + 14] << 16));
        height = 1 + (bytes[i + 15] | (bytes[i + 16] << 8) | (bytes[i + 17] << 16));
      }
      if (id === "VP8 " && size >= 10) {
        width = (bytes[i + 14] | (bytes[i + 15] << 8)) & 0x3fff;
        height = (bytes[i + 16] | (bytes[i + 17] << 8)) & 0x3fff;
      }
      if (id === "VP8L" && size >= 5) {
        const b = [bytes[i + 9], bytes[i + 10], bytes[i + 11], bytes[i + 12]];
        const bits = b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24);
        width = (bits & 0x3fff) + 1;
        height = ((bits >> 14) & 0x3fff) + 1;
      }
    }
    i = end;
  }
  if (!kept.length) return { ok: false, error: "WebP contains no image chunk this server can store." };
  const bodyLen = kept.reduce((n, k) => n + k.data.length, 0);
  const out = new Uint8Array(12 + bodyLen);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  new DataView(out.buffer).setUint32(4, 4 + bodyLen, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8);
  let at = 12;
  for (const k of kept) {
    out.set(k.data, at);
    at += k.data.length;
  }
  return { out, width, height, removed };
}

export async function processPhoto(input: ArrayBuffer): Promise<PhotoResult | PhotoError> {
  const bytes = new Uint8Array(input);
  if (!bytes.length) return { ok: false, error: "The photo was empty." };
  if (bytes.length > OBSERVATION_LIMITS.maxPhotoBytes) {
    return {
      ok: false,
      error: `That photo is ${(bytes.length / 1_048_576).toFixed(1)} MB; the limit is ${OBSERVATION_LIMITS.maxPhotoBytes / 1_048_576} MB.`,
    };
  }
  const mime = sniff(bytes);
  if (!mime) {
    return { ok: false, error: "That file is not a JPEG, PNG or WebP image. Renaming a file does not make it one." };
  }

  const res =
    mime === "image/jpeg" ? stripJpeg(bytes) : mime === "image/png" ? stripPng(bytes) : stripWebp(bytes);
  if ("ok" in res && res.ok === false) return res;

  const { out, width, height, removed } = res as { out: Uint8Array; width: number; height: number; removed: string[] };
  if (!width || !height) return { ok: false, error: "Could not read the image dimensions, so the file is probably corrupt." };
  if (width < 64 || height < 64) return { ok: false, error: "That image is too small to show anything useful (minimum 64×64)." };
  if (width > OBSERVATION_LIMITS.maxPhotoPixels || height > OBSERVATION_LIMITS.maxPhotoPixels) {
    return {
      ok: false,
      error: `That image is ${width}×${height}; the limit is ${OBSERVATION_LIMITS.maxPhotoPixels} px on a side. Please shrink it before uploading — this server stores the file as-is rather than resampling it.`,
    };
  }
  if (out.length > OBSERVATION_LIMITS.maxPhotoBytes) {
    return { ok: false, error: `After stripping metadata the photo is still over ${OBSERVATION_LIMITS.maxPhotoBytes / 1_048_576} MB.` };
  }

  const digest = await crypto.subtle.digest("SHA-256", out as unknown as ArrayBuffer);
  const hash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return { ok: true, mime, width, height, bytes: out.length, data: out, hash, removed };
}

/** Independent re-check that a stored blob still looks like the image it claims. */
export function looksLikeImage(bytes: Uint8Array, mime: string): boolean {
  return sniff(bytes) === mime;
}
