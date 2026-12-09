/**
 * Storage for observations and their photos.
 *
 * Two rules the schema enforces:
 *  - observations are append-only. There is no UPDATE of note/measurements/
 *    observed_at anywhere, only review fields, so history cannot be rewritten.
 *  - a photo is stored once, keyed by the SHA-256 of the stripped bytes, so a
 *    re-upload is detectable without keeping the original.
 *
 * Photo bytes live in D1 as base64 TEXT: the app already runs on D1 with no
 * object store, and a 3 MB cap keeps a row inside D1's limits. No dependency and
 * no binding change is needed for that.
 */
import { getDb, ensureDb, type Param } from "@/lib/db";
import { POW_SCHEMA } from "./guard";
import type { Appearance, CheckEvidence, Measurements, Observation, QuotedSource, ReviewState } from "./model";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  water_id TEXT,
  water_name TEXT,
  place_key TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  observed_at TEXT NOT NULL,
  timezone TEXT,
  submitted_at TEXT NOT NULL,
  note TEXT NOT NULL,
  appearance TEXT,
  bloom_visible INTEGER,
  severity INTEGER,
  measurements TEXT NOT NULL,
  quoted TEXT NOT NULL,
  weather TEXT,
  chlorophyll TEXT,
  photo_id TEXT,
  photo_hash TEXT,
  submitter_hash TEXT NOT NULL,
  review_state TEXT NOT NULL,
  review_reasons TEXT NOT NULL,
  evidence TEXT NOT NULL,
  reviewed_at TEXT,
  reviewed_by TEXT
);
CREATE INDEX IF NOT EXISTS observations_place_idx ON observations(place_key, observed_at DESC);
CREATE INDEX IF NOT EXISTS observations_water_idx ON observations(water_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS observations_queue_idx ON observations(review_state, submitted_at DESC);
CREATE INDEX IF NOT EXISTS observations_photo_idx ON observations(photo_hash);

CREATE TABLE IF NOT EXISTS observation_photos (
  id TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS observation_photos_hash_idx ON observation_photos(content_hash);
`;

let ready: Promise<void> | null = null;

export function ensureObservationStore(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await ensureDb();
      const db = await getDb();
      const statements = (SCHEMA + POW_SCHEMA)
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      await db.batch(statements.map((sql) => ({ sql })));
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

interface ObservationRow {
  id: string;
  water_id: string | null;
  water_name: string | null;
  place_key: string;
  lat: number;
  lon: number;
  observed_at: string;
  timezone: string | null;
  submitted_at: string;
  note: string;
  appearance: string | null;
  bloom_visible: number | null;
  severity: number | null;
  measurements: string;
  quoted: string;
  weather: string | null;
  chlorophyll: string | null;
  photo_id: string | null;
  photo_hash: string | null;
  submitter_hash: string;
  review_state: string;
  review_reasons: string;
  evidence: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
}

export interface StoredObservation extends Observation {
  weather: unknown;
  chlorophyll: unknown;
  submitterHash: string;
  reviewedBy: string | null;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function rowToObservation(row: ObservationRow): StoredObservation {
  return {
    id: row.id,
    waterId: row.water_id,
    waterName: row.water_name,
    placeKey: row.place_key,
    lat: Number(row.lat),
    lon: Number(row.lon),
    observedAt: row.observed_at,
    timezone: row.timezone,
    submittedAt: row.submitted_at,
    note: row.note,
    appearance: (row.appearance as Appearance | null) ?? null,
    bloomVisible: row.bloom_visible == null ? null : Number(row.bloom_visible) === 1,
    severity: (row.severity as 1 | 2 | 3 | 4 | 5 | null) ?? null,
    measurements: parseJson<Measurements>(row.measurements, { waterTempC: null, airTempC: null, clarityM: null, chlorophyllUgL: null }),
    quoted: parseJson<QuotedSource[]>(row.quoted, []),
    photoId: row.photo_id,
    photoHash: row.photo_hash,
    review: {
      state: row.review_state as ReviewState,
      reasons: parseJson<string[]>(row.review_reasons, []),
      evidence: parseJson<CheckEvidence[]>(row.evidence, []),
      reviewedAt: row.reviewed_at,
    },
    weather: parseJson<unknown>(row.weather, null),
    chlorophyll: parseJson<unknown>(row.chlorophyll, null),
    submitterHash: row.submitter_hash,
    reviewedBy: row.reviewed_by,
  };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export interface PhotoRecord {
  id: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  hash: string;
  data: Uint8Array;
}

/** Stores the stripped bytes, or returns the existing photo for the same hash. */
export async function storePhoto(photo: PhotoRecord): Promise<{ id: string; deduped: boolean }> {
  const db = await getDb();
  const existing = await db.all<{ id: string }>("SELECT id FROM observation_photos WHERE content_hash = ?", [photo.hash]);
  if (existing[0]) return { id: existing[0].id, deduped: true };
  const id = crypto.randomUUID();
  try {
    await db.run(
      `INSERT INTO observation_photos (id, content_hash, mime, width, height, bytes, data, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [id, photo.hash, photo.mime, photo.width, photo.height, photo.bytes, toBase64(photo.data), new Date().toISOString()],
    );
  } catch {
    const again = await db.all<{ id: string }>("SELECT id FROM observation_photos WHERE content_hash = ?", [photo.hash]);
    if (again[0]) return { id: again[0].id, deduped: true };
    throw new Error("Could not store the photo.");
  }
  return { id, deduped: false };
}

export async function getPhoto(id: string): Promise<{ mime: string; data: Uint8Array; hash: string } | null> {
  const db = await getDb();
  const rows = await db.all<{ mime: string; data: string; content_hash: string }>(
    "SELECT mime, data, content_hash FROM observation_photos WHERE id = ?",
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return { mime: row.mime, data: fromBase64(row.data), hash: row.content_hash };
}

export interface NewObservation {
  waterId: string | null;
  waterName: string | null;
  placeKey: string;
  lat: number;
  lon: number;
  observedAt: string;
  timezone: string | null;
  note: string;
  appearance: Appearance | null;
  bloomVisible: boolean | null;
  severity: number | null;
  measurements: Measurements;
  quoted: QuotedSource[];
  photoId: string | null;
  photoHash: string | null;
  submitterHash: string;
  reviewState: ReviewState;
  reviewReasons: string[];
  evidence: CheckEvidence[];
  weather: unknown;
  chlorophyll: unknown;
}

export async function insertObservation(input: NewObservation): Promise<string> {
  const db = await getDb();
  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO observations (id, water_id, water_name, place_key, lat, lon, observed_at, timezone, submitted_at,
       note, appearance, bloom_visible, severity, measurements, quoted, weather, chlorophyll, photo_id, photo_hash,
       submitter_hash, review_state, review_reasons, evidence, reviewed_at, reviewed_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL)`,
    [
      id,
      input.waterId,
      input.waterName,
      input.placeKey,
      input.lat,
      input.lon,
      input.observedAt,
      input.timezone,
      new Date().toISOString(),
      input.note,
      input.appearance,
      input.bloomVisible == null ? null : input.bloomVisible ? 1 : 0,
      input.severity,
      JSON.stringify(input.measurements),
      JSON.stringify(input.quoted),
      JSON.stringify(input.weather ?? null),
      JSON.stringify(input.chlorophyll ?? null),
      input.photoId,
      input.photoHash,
      input.submitterHash,
      input.reviewState,
      JSON.stringify(input.reviewReasons),
      JSON.stringify(input.evidence),
    ],
  );
  return id;
}

export interface ListOptions {
  placeKey?: string;
  waterId?: string;
  lat?: number;
  lon?: number;
  radiusKm?: number;
  limit?: number;
  includeQueued?: boolean;
}

export async function listObservations(opts: ListOptions = {}): Promise<StoredObservation[]> {
  const db = await getDb();
  const limit = Math.max(1, Math.min(200, opts.limit ?? 30));
  const params: Param[] = [];
  const where: string[] = [];
  if (!opts.includeQueued) where.push("review_state != 'rejected'");
  if (opts.placeKey) {
    where.push("place_key = ?");
    params.push(opts.placeKey);
  } else if (opts.waterId) {
    where.push("water_id = ?");
    params.push(opts.waterId);
  } else if (opts.lat != null && opts.lon != null) {
    const radiusKm = Math.min(50, Math.max(0.5, opts.radiusKm ?? 10));
    const dLat = radiusKm / 110.57;
    const dLon = radiusKm / (111.32 * Math.max(0.05, Math.cos((opts.lat * Math.PI) / 180)));
    where.push("lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?");
    params.push(opts.lat - dLat, opts.lat + dLat, opts.lon - dLon, opts.lon + dLon);
  }
  params.push(limit);
  const rows = await db.all<ObservationRow>(
    `SELECT * FROM observations ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY observed_at DESC LIMIT ?`,
    params,
  );
  return rows.map(rowToObservation);
}

export async function getObservation(id: string): Promise<StoredObservation | null> {
  const db = await getDb();
  const rows = await db.all<ObservationRow>("SELECT * FROM observations WHERE id = ?", [id]);
  return rows[0] ? rowToObservation(rows[0]) : null;
}

export async function findPhotoDuplicate(hash: string): Promise<{ id: string; observedAt: string } | null> {
  const db = await getDb();
  const rows = await db.all<{ id: string; observed_at: string }>(
    "SELECT id, observed_at FROM observations WHERE photo_hash = ? ORDER BY submitted_at ASC LIMIT 1",
    [hash],
  );
  return rows[0] ? { id: rows[0].id, observedAt: rows[0].observed_at } : null;
}

export async function findNearDuplicate(
  lat: number,
  lon: number,
  appearance: Appearance | null,
  hours: number,
): Promise<{ id: string; observedAt: string; lat: number; lon: number } | null> {
  const db = await getDb();
  const dLat = 0.001; // ~110 m: the query is a coarse filter, the caller measures exactly
  const dLon = 0.0015;
  const rows = await db.all<{ id: string; observed_at: string; lat: number; lon: number; appearance: string | null }>(
    `SELECT id, observed_at, lat, lon, appearance FROM observations
      WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
        AND submitted_at > ?
      ORDER BY submitted_at DESC LIMIT 20`,
    [lat - dLat, lat + dLat, lon - dLon, lon + dLon, new Date(Date.now() - hours * 3_600_000).toISOString()],
  );
  const match = rows.find((r) => (r.appearance ?? null) === (appearance ?? null));
  return match ? { id: match.id, observedAt: match.observed_at, lat: Number(match.lat), lon: Number(match.lon) } : null;
}

export async function queueObservations(limit = 100): Promise<StoredObservation[]> {
  const db = await getDb();
  const rows = await db.all<ObservationRow>(
    "SELECT * FROM observations WHERE review_state = 'queued' ORDER BY submitted_at ASC LIMIT ?",
    [Math.max(1, Math.min(500, limit))],
  );
  return rows.map(rowToObservation);
}

export async function reviewCounts(): Promise<Record<string, number>> {
  const db = await getDb();
  const rows = await db.all<{ review_state: string; c: number }>("SELECT review_state, COUNT(*) AS c FROM observations GROUP BY review_state");
  const out: Record<string, number> = { "auto-checked": 0, queued: 0, approved: 0, rejected: 0 };
  for (const r of rows) out[r.review_state] = Number(r.c);
  return out;
}

export async function setReviewState(
  id: string,
  state: ReviewState,
  actor: string,
  note: string,
): Promise<boolean> {
  const db = await getDb();
  const now = new Date().toISOString();
  const res = await db.run("UPDATE observations SET review_state = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?", [
    state,
    now,
    actor,
    id,
  ]);
  if (res.changes !== 1) return false;
  await db.run("INSERT INTO moderation_log (id, action, target, actor, note, created_at) VALUES (?,?,?,?,?,?)", [
    crypto.randomUUID(),
    `observation-${state}`,
    id,
    actor,
    note.slice(0, 500),
    now,
  ]);
  return true;
}

export async function allForExport(): Promise<StoredObservation[]> {
  const db = await getDb();
  const rows = await db.all<ObservationRow>("SELECT * FROM observations ORDER BY submitted_at DESC LIMIT 5000");
  return rows.map(rowToObservation);
}
