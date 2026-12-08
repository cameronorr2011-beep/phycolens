-- PhycoLens observations migration, 2026-12-08.
--
-- Apply with:
--   wrangler d1 execute phycolens --remote --file db/migrations/0001-observations.sql
-- or, in local development, simply open the app: ensureObservationStore() runs
-- exactly this SQL (CREATE TABLE IF NOT EXISTS) on first use, against D1 when a
-- binding exists and against .local-data/phycolens.db otherwise. Running it by
-- hand is safe; it is idempotent.
--
-- Nothing here modifies the existing sites/revisions/ratings/moderation_log
-- tables. moderation_log is reused for review actions.

-- One person, one date, one place. Append-only: no UPDATE ever touches note,
-- measurements or observed_at, so history cannot be rewritten retroactively.
CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  water_id TEXT,                       -- OSM water polygon id when the point landed inside one
  water_name TEXT,                     -- name from the water_name layer, if any
  place_key TEXT NOT NULL,             -- rounded lat,lon: ~110 m cell used for per-place history
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  observed_at TEXT NOT NULL,           -- when the person saw it (client clock, ISO 8601)
  timezone TEXT,                       -- declared zone or a UTC offset
  submitted_at TEXT NOT NULL,          -- server clock
  note TEXT NOT NULL,
  appearance TEXT,                     -- clear|green|brown|foamy|scummy|opaque|other
  bloom_visible INTEGER,               -- 1 yes / 0 no / NULL not stated
  severity INTEGER,                    -- 1..5 or NULL
  measurements TEXT NOT NULL,          -- JSON {waterTempC, airTempC, clarityM, chlorophyllUgL}
  quoted TEXT NOT NULL,                -- JSON [{label,url}] sources they cite for their numbers
  weather TEXT,                        -- JSON Open-Meteo snapshot for that hour (what the check used)
  chlorophyll TEXT,                    -- JSON CoastWatch value for that day, or why there is none
  photo_id TEXT,
  photo_hash TEXT,                     -- SHA-256 of the stripped bytes
  submitter_hash TEXT NOT NULL,        -- salted IP hash, never the IP
  review_state TEXT NOT NULL,          -- auto-checked|queued|approved|rejected
  review_reasons TEXT NOT NULL,        -- JSON array of human-readable reasons
  evidence TEXT NOT NULL,              -- JSON array of {check,verdict,detail,source,date}
  reviewed_at TEXT,
  reviewed_by TEXT
);
CREATE INDEX IF NOT EXISTS observations_place_idx ON observations(place_key, observed_at DESC);
CREATE INDEX IF NOT EXISTS observations_water_idx ON observations(water_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS observations_queue_idx ON observations(review_state, submitted_at DESC);
CREATE INDEX IF NOT EXISTS observations_photo_idx ON observations(photo_hash);

-- Photos after metadata removal, stored once per content hash. Base64 TEXT
-- because the app runs on D1 with no object store; the 4 MB upload cap keeps a
-- row well inside D1's limits.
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

-- Single-use proof-of-work challenges. Only the token hash is stored.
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

-- Durable rate limits (per client, per place). In the database rather than in
-- memory so a second Worker or a restart cannot reset the window.
CREATE TABLE IF NOT EXISTS submission_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start TEXT NOT NULL
);
