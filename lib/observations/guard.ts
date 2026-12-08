/**
 * Submission guards: proof of work, honeypot, minimum time on the form, durable
 * rate limits and near-duplicate detection.
 *
 * All of it is server-side. The browser is given a challenge and nothing else;
 * every decision about whether a submission is allowed is taken here, against
 * the database, so restarting a Worker or opening a second tab changes nothing.
 */
import { getDb } from "@/lib/db";
import { clientIp } from "@/lib/api";

export const POW = {
  /** Leading hex zeroes the client must find. 4 ≈ 65k hashes, under a second. */
  difficulty: 4,
  ttlMs: 10 * 60 * 1000,
  /** The form must have been open at least this long before submitting. */
  minFormMs: 2500,
  maxFormMs: 2 * 60 * 60 * 1000,
} as const;

export const LIMITS = {
  perIpPerHour: 5,
  perPlacePerHour: 10,
  /** Same 25 m cell + same appearance inside this window is a duplicate. */
  nearDuplicateMetres: 25,
  nearDuplicateHours: 12,
} as const;

export async function hashIp(request: Request): Promise<string> {
  const data = new TextEncoder().encode(`phycolens-ip:${clientIp(request)}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 40);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export const POW_SCHEMA = `
CREATE TABLE IF NOT EXISTS pow_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  challenge TEXT NOT NULL,
  difficulty INTEGER NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  ip_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pow_expiry_idx ON pow_tokens(expires_at);

CREATE TABLE IF NOT EXISTS submission_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start TEXT NOT NULL
);
`;

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface Challenge {
  token: string;
  challenge: string;
  difficulty: number;
  issuedAt: string;
  expiresAt: string;
  minFormMs: number;
}

/** Issues a single-use challenge. The token is only ever stored as a hash. */
export async function issueChallenge(request: Request): Promise<Challenge> {
  const db = await getDb();
  const token = randomHex(24);
  const challenge = randomHex(16);
  const now = Date.now();
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + POW.ttlMs).toISOString();
  await db.run(
    `INSERT INTO pow_tokens (id, token_hash, challenge, difficulty, issued_at, expires_at, used_at, ip_hash)
     VALUES (?,?,?,?,?,?,NULL,?)`,
    [randomHex(8), await sha256Hex(token), challenge, POW.difficulty, issuedAt, expiresAt, await hashIp(request)],
  );
  // Opportunistic cleanup; cheap and keeps the table from growing forever.
  await db.run("DELETE FROM pow_tokens WHERE expires_at < ?", [new Date(now - 86_400_000).toISOString()]);
  return { token, challenge, difficulty: POW.difficulty, issuedAt, expiresAt, minFormMs: POW.minFormMs };
}

export interface PowCheck {
  ok: boolean;
  error?: string;
  /** Server-measured milliseconds since the challenge was issued. */
  ageMs?: number;
}

/**
 * Verifies the work AND burns the token. Single use is enforced with a
 * conditional UPDATE, so two concurrent submissions cannot both spend it.
 */
export async function spendChallenge(request: Request, token: unknown, nonce: unknown): Promise<PowCheck> {
  if (typeof token !== "string" || !token) return { ok: false, error: "Missing proof-of-work token. Reload the form and try again." };
  if (typeof nonce !== "string" || !/^\d{1,20}$/.test(nonce)) return { ok: false, error: "Missing or malformed proof-of-work nonce." };

  const db = await getDb();
  const tokenHash = await sha256Hex(token);
  const rows = await db.all<{ id: string; challenge: string; difficulty: number; issued_at: string; expires_at: string; used_at: string | null; ip_hash: string }>(
    "SELECT * FROM pow_tokens WHERE token_hash = ?",
    [tokenHash],
  );
  const row = rows[0];
  if (!row) return { ok: false, error: "That proof-of-work token was never issued by this server." };
  if (row.used_at) return { ok: false, error: "That proof-of-work token has already been used. Reload the form and try again." };
  const now = Date.now();
  if (Date.parse(row.expires_at) < now) return { ok: false, error: "The proof-of-work token expired. Reload the form and try again." };
  if (row.ip_hash !== (await hashIp(request))) {
    return { ok: false, error: "That token was issued to a different client, so it cannot be reused here." };
  }

  const digest = await sha256Hex(`${row.challenge}:${nonce}`);
  if (!digest.startsWith("0".repeat(row.difficulty))) {
    return { ok: false, error: "The proof-of-work answer does not solve the challenge." };
  }

  const burned = await db.run("UPDATE pow_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL", [new Date(now).toISOString(), row.id]);
  if (burned.changes !== 1) return { ok: false, error: "That proof-of-work token was spent by another request." };

  const ageMs = now - Date.parse(row.issued_at);
  if (ageMs < POW.minFormMs) {
    return { ok: false, error: "That form was submitted faster than a person can fill it in. Please try again." };
  }
  if (ageMs > POW.maxFormMs) {
    return { ok: false, error: "That form was open for over two hours. Reload it and try again." };
  }
  return { ok: true, ageMs };
}

/** Honeypot: a field hidden from people, so any content is a bot. */
export function honeypotTripped(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const value = (body as Record<string, unknown>).website;
  return typeof value === "string" ? value.trim().length > 0 : value != null;
}

export interface LimitCheck {
  ok: boolean;
  error?: string;
  retryAfter?: number;
}

async function bump(db: Awaited<ReturnType<typeof getDb>>, bucket: string, limit: number, windowMs: number): Promise<LimitCheck> {
  const now = Date.now();
  const rows = await db.all<{ count: number; window_start: string }>("SELECT count, window_start FROM submission_limits WHERE bucket = ?", [bucket]);
  const row = rows[0];
  if (!row) {
    await db.run("INSERT INTO submission_limits (bucket, count, window_start) VALUES (?,?,?)", [bucket, 1, new Date(now).toISOString()]);
    return { ok: true };
  }
  const start = Date.parse(row.window_start);
  if (!Number.isFinite(start) || now - start > windowMs) {
    await db.run("UPDATE submission_limits SET count = 1, window_start = ? WHERE bucket = ?", [new Date(now).toISOString(), bucket]);
    return { ok: true };
  }
  if (Number(row.count) >= limit) {
    return {
      ok: false,
      error: "Too many observations from this place or client in the last hour. The site keeps history, so your earlier one is still there.",
      retryAfter: Math.ceil((start + windowMs - now) / 1000),
    };
  }
  await db.run("UPDATE submission_limits SET count = count + 1 WHERE bucket = ?", [bucket]);
  return { ok: true };
}

/** Durable per-IP and per-place limits. Runs inside the DB, not in memory. */
export async function checkLimits(request: Request, placeKey: string): Promise<LimitCheck> {
  const db = await getDb();
  const ip = await hashIp(request);
  const hour = 60 * 60 * 1000;
  const byIp = await bump(db, `ip:${ip}`, LIMITS.perIpPerHour, hour);
  if (!byIp.ok) return byIp;
  const byPlace = await bump(db, `place:${placeKey}`, LIMITS.perPlacePerHour, hour);
  if (!byPlace.ok) return byPlace;
  return { ok: true };
}

/** Metres between two points (haversine), for near-duplicate detection. */
export function metresBetween(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6_371_000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
