import { getCloudflareContext } from "@opennextjs/cloudflare";
import { SEED_SITES, SEED_VERSION } from "./seed-data";

export type Param = string | number | null;

export interface Db {
  all<T = Record<string, unknown>>(sql: string, params?: Param[]): Promise<T[]>;
  run(sql: string, params?: Param[]): Promise<{ changes: number }>;
  batch(statements: { sql: string; params?: Param[] }[]): Promise<void>;
}

export interface SiteRow {
  id: string;
  slug: string;
  payload: string;
  name: string;
  kind: string;
  lat: number;
  lon: number;
  records: number;
  status: string;
  current_revision: number;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  seed_key: string | null;
}

export interface RevisionRow {
  id: string;
  site_id: string;
  rev: number;
  editor: string;
  summary: string | null;
  snapshot_json: string;
  status: string;
  created_at: string;
}

export interface RatingRow {
  id: string;
  site_id: string;
  rater: string | null;
  rater_key: string;
  plausibility: number | null;
  strain_interest: number | null;
  habitat_note: string | null;
  created_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  records INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'published',
  current_revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT,
  seed_key TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS sites_kind_idx ON sites(kind);
CREATE INDEX IF NOT EXISTS sites_status_idx ON sites(status);

CREATE TABLE IF NOT EXISTS revisions (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  editor TEXT NOT NULL,
  summary TEXT,
  snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'current',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS revisions_site_rev_idx ON revisions(site_id, rev);
CREATE INDEX IF NOT EXISTS revisions_site_idx ON revisions(site_id);

CREATE TABLE IF NOT EXISTS ratings (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  rater TEXT,
  rater_key TEXT NOT NULL,
  plausibility INTEGER,
  strain_interest INTEGER,
  habitat_note TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ratings_site_rater_idx ON ratings(site_id, rater_key);

CREATE TABLE IF NOT EXISTS moderation_log (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  actor TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

-- Every automatic review of a community edit, accepted or not. The verdict and
-- the per-rule reasons are kept with the edit so the queue can show them.
CREATE TABLE IF NOT EXISTS edit_reviews (
  id TEXT PRIMARY KEY,
  site_slug TEXT NOT NULL,
  revision INTEGER,
  base_revision INTEGER,
  editor TEXT,
  summary TEXT,
  verdict TEXT NOT NULL,
  review_json TEXT NOT NULL,
  proposed_json TEXT,
  text_key TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS edit_reviews_site_idx ON edit_reviews(site_slug);
CREATE INDEX IF NOT EXISTS edit_reviews_created_idx ON edit_reviews(created_at);
CREATE INDEX IF NOT EXISTS edit_reviews_verdict_idx ON edit_reviews(verdict);
`;

function d1Driver(db: any): Db {
  return {
    async all<T>(sql: string, params: Param[] = []): Promise<T[]> {
      const res = await db.prepare(sql).bind(...params).all();
      return (res?.results ?? []) as T[];
    },
    async run(sql: string, params: Param[] = []): Promise<{ changes: number }> {
      const res = await db.prepare(sql).bind(...params).run();
      return { changes: Number(res?.meta?.changes ?? res?.changes ?? 0) };
    },
    async batch(statements: { sql: string; params?: Param[] }[]): Promise<void> {
      for (let i = 0; i < statements.length; i += 40) {
        const chunk = statements.slice(i, i + 40).map((s) => db.prepare(s.sql).bind(...(s.params ?? [])));
        await db.batch(chunk);
      }
    },
  };
}

function sqliteDriver(db: any): Db {
  return {
    async all<T>(sql: string, params: Param[] = []): Promise<T[]> {
      return db.prepare(sql).all(...params) as T[];
    },
    async run(sql: string, params: Param[] = []): Promise<{ changes: number }> {
      const res = db.prepare(sql).run(...params);
      return { changes: Number(res?.changes ?? 0) };
    },
    async batch(statements: { sql: string; params?: Param[] }[]): Promise<void> {
      db.exec("BEGIN");
      try {
        for (const s of statements) db.prepare(s.sql).run(...(s.params ?? []));
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

/**
 * Local development driver. Specifiers are assembled at runtime so that a
 * Worker build never tries to bundle node:sqlite / node:fs.
 */
async function resolveLocalDb(): Promise<Db> {
  const sqliteSpec = ["node", "sqlite"].join(":");
  const fsSpec = ["node", "fs"].join(":");
  const pathSpec = ["node", "path"].join(":");
  const { DatabaseSync } = await import(/* webpackIgnore: true */ sqliteSpec);
  const { mkdirSync } = await import(/* webpackIgnore: true */ fsSpec);
  const path = await import(/* webpackIgnore: true */ pathSpec);
  const file = process.env.PHYCOLENS_SQLITE_PATH || path.join(process.cwd(), ".local-data", "phycolens.db");
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  return sqliteDriver(db);
}

async function resolveDb(): Promise<Db> {
  if (process.env.PHYCOLENS_DB !== "local") {
    try {
      const ctx: any = await getCloudflareContext();
      const binding = ctx?.env?.DB;
      if (binding && typeof binding.prepare === "function") return d1Driver(binding);
    } catch {
      // No Cloudflare context (plain `next dev`): fall through to SQLite.
    }
  }
  return resolveLocalDb();
}

let dbPromise: Promise<Db> | null = null;
let readyPromise: Promise<void> | null = null;

export function getDb(): Promise<Db> {
  if (!dbPromise) dbPromise = resolveDb();
  return dbPromise;
}

async function seed(db: Db): Promise<void> {
  const rows = await db.all<{ v: string }>("SELECT v FROM meta WHERE k = 'seed_version'");
  const current = rows[0]?.v ?? null;
  if (current === SEED_VERSION) return;

  if (current) {
    // Dataset changed: drop seeded rows (community sites and ratings are kept).
    const seeded = await db.all<{ id: string }>("SELECT id FROM sites WHERE seed_key IS NOT NULL");
    const statements: { sql: string; params?: Param[] }[] = [];
    for (const s of seeded) {
      statements.push({ sql: "DELETE FROM revisions WHERE site_id = ?", params: [s.id] });
      statements.push({ sql: "DELETE FROM sites WHERE id = ?", params: [s.id] });
    }
    await db.batch(statements);
  }

  const now = new Date().toISOString();
  const statements: { sql: string; params?: Param[] }[] = [];
  for (const site of SEED_SITES) {
    const id = `seed-${site.slug}`;
    const payload = {
      ...site,
      editor: site.editor ?? "GBIF + OBIS harvest",
    };
    statements.push({
      sql: `INSERT OR IGNORE INTO sites (id, slug, payload, name, kind, lat, lon, records, status, current_revision, created_at, updated_at, created_by, seed_key)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        id,
        site.slug,
        JSON.stringify(payload),
        site.name,
        site.kind,
        site.lat,
        site.lon,
        site.records ?? 0,
        "published",
        1,
        now,
        now,
        site.editor ?? "GBIF + OBIS harvest",
        site.seedKey,
      ],
    });
    statements.push({
      sql: `INSERT OR IGNORE INTO revisions (id, site_id, rev, editor, summary, snapshot_json, status, created_at)
            VALUES (?,?,?,?,?,?,?,?)`,
      params: [
        `${id}-r1`,
        id,
        1,
        site.editor ?? "GBIF + OBIS harvest",
        site.kind === "data" ? "Imported from GBIF/OBIS occurrence harvest" : "Editorial entry with cited sources",
        JSON.stringify(payload),
        "current",
        now,
      ],
    });
  }
  statements.push({ sql: "INSERT OR REPLACE INTO meta (k, v) VALUES ('seed_version', ?)", params: [SEED_VERSION] });
  await db.batch(statements);
}

export function ensureDb(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      const db = await getDb();
      const statements = SCHEMA.split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      await db.batch(statements.map((sql) => ({ sql })));
      await seed(db);
    })();
  }
  return readyPromise;
}
