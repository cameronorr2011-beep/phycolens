import { GENERA } from "./genera";
import type { SitePayload, SourceRef } from "./types";

const GENUS_IDS = new Set(GENERA.map((g) => g.id));

export function clientIp(request: Request): string {
  const h = request.headers;
  return (
    h.get("cf-connecting-ip") ||
    h.get("x-real-ip") ||
    (h.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "127.0.0.1"
  );
}

export async function fingerprint(request: Request, salt: string): Promise<string> {
  const agent = request.headers.get("user-agent") || "unknown";
  const data = new TextEncoder().encode(`${clientIp(request)}|${agent}|${salt}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

export function moderatorConfigured(): boolean {
  return Boolean(process.env.PHYCOLENS_MODERATOR_KEY);
}

/**
 * One place that decides the review state of a new revision: a request that
 * presents the moderator key is trusted, everything else queues for review.
 */
export function reviewState(request: Request, revision: number, at: string): Partial<SitePayload> {
  const trusted = moderatorConfigured() && moderatorKeyMatches(request);
  return trusted
    ? { reviewPending: false, reviewPendingRevision: null, reviewPendingAt: null }
    : { reviewPending: true, reviewPendingRevision: revision, reviewPendingAt: at };
}

export function moderatorKeyMatches(request: Request): boolean {
  const expected = process.env.PHYCOLENS_MODERATOR_KEY;
  if (!expected) return false;
  const given = request.headers.get("x-moderator-key") || "";
  if (!given || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

// Simple in-memory token bucket. Per isolate: a best-effort guard, not a
// distributed rate limiter. Documented in the README.
const buckets = new Map<string, { count: number; reset: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.reset < now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return { ok: true, retryAfter: 0 };
  }
  if (bucket.count >= limit) return { ok: false, retryAfter: Math.ceil((bucket.reset - now) / 1000) };
  bucket.count += 1;
  return { ok: true, retryAfter: 0 };
}

const clean = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "");

function cleanUrl(v: unknown): string | null {
  const s = clean(v, 500);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function cleanSources(v: unknown): SourceRef[] {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, 12)
    .map((item: any) => {
      const url = cleanUrl(item?.url);
      const label = clean(item?.label, 240);
      return url && label ? { label, url } : null;
    })
    .filter((x): x is SourceRef => x != null);
}

function cleanNumber(v: unknown, min: number, max: number): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 100) / 100;
}

export interface SanitiseResult {
  ok: boolean;
  error?: string;
  value?: Partial<SitePayload>;
}

/** Whitelist-based sanitiser for community create/edit payloads. */
export function sanitiseSiteInput(body: any, opts: { requireName: boolean }): SanitiseResult {
  if (!body || typeof body !== "object") return { ok: false, error: "Expected a JSON object." };
  const out: Partial<SitePayload> = {};

  if (opts.requireName || body.name !== undefined) {
    const name = clean(body.name, 120);
    if (name.length < 3) return { ok: false, error: "Name must be at least 3 characters." };
    out.name = name;
  }

  if (body.lat !== undefined || body.lon !== undefined) {
    const lat = cleanNumber(body.lat, -85, 85);
    const lon = cleanNumber(body.lon, -180, 180);
    if (lat == null || lon == null) return { ok: false, error: "Latitude must be within ±85 and longitude within ±180." };
    out.lat = lat;
    out.lon = lon;
  } else if (opts.requireName) {
    return { ok: false, error: "Coordinates are required." };
  }

  if (body.habitat !== undefined) out.habitat = clean(body.habitat, 300);
  if (body.description !== undefined) out.description = clean(body.description, 4000);
  if (body.speciesObserved !== undefined) out.speciesObserved = clean(body.speciesObserved, 600);

  if (body.waterType !== undefined) {
    const allowed = ["marine", "brackish", "hypersaline", "alkaline", "freshwater", "hot spring", "meltwater", "unknown"];
    const wt = clean(body.waterType, 30).toLowerCase();
    if (!allowed.includes(wt)) return { ok: false, error: `waterType must be one of: ${allowed.join(", ")}` };
    out.waterType = wt;
  }

  if (body.genera !== undefined) {
    if (typeof body.genera !== "object" || body.genera == null) return { ok: false, error: "genera must be an object of genus → count." };
    const genera: Record<string, number> = {};
    for (const [k, v] of Object.entries(body.genera)) {
      if (!GENUS_IDS.has(k)) continue;
      const n = cleanNumber(v, 0, 1_000_000);
      if (n != null && n > 0) genera[k] = n;
    }
    out.genera = genera;
  }

  const numeric: [keyof SitePayload, number, number][] = [
    ["salinityMinPsu", 0, 400],
    ["salinityMaxPsu", 0, 400],
    ["salinityTypicalPsu", 0, 400],
    ["observedSalinityPsu", 0, 400],
    ["tempMinC", -60, 120],
    ["tempMaxC", -60, 120],
    ["observedTempC", -60, 120],
    ["phMin", 0, 14],
    ["phMax", 0, 14],
  ];
  for (const [key, min, max] of numeric) {
    if (body[key] !== undefined) {
      const v = cleanNumber(body[key], min, max);
      if (v === null && body[key] !== null && body[key] !== "") return { ok: false, error: `${String(key)} is out of range (${min}–${max}).` };
      (out as any)[key] = v;
    }
  }

  if (out.salinityMinPsu != null && out.salinityMaxPsu != null && out.salinityMinPsu > out.salinityMaxPsu) {
    return { ok: false, error: "salinityMinPsu cannot exceed salinityMaxPsu." };
  }
  if (out.tempMinC != null && out.tempMaxC != null && out.tempMinC > out.tempMaxC) {
    return { ok: false, error: "tempMinC cannot exceed tempMaxC." };
  }
  if (out.phMin != null && out.phMax != null && out.phMin > out.phMax) {
    return { ok: false, error: "phMin cannot exceed phMax." };
  }

  if (body.sources !== undefined) out.sources = cleanSources(body.sources);
  if (body.links !== undefined) out.links = cleanSources(body.links);
  if (body.photos !== undefined) {
    out.photos = Array.isArray(body.photos)
      ? body.photos
          .slice(0, 8)
          .map(cleanUrl)
          .filter((x: string | null): x is string => x != null)
      : [];
  }

  return { ok: true, value: out };
}

export function slugifyName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);
}

export function editorName(v: unknown): string {
  const name = clean(v, 60);
  return name || "Anonymous";
}
