-- Developer API Provider system: API keys, manual monthly plans (Pro & Unlimited),
-- real-time minutely & daily usage rollups, and per-key download history.
--
-- Designed for million-request scale on Cloudflare D1:
--   - `api_keys.key_hash` is UNIQUE (O(1) PK/index lookup).
--   - `api_usage_minutely` (PRIMARY KEY (api_key_id, minute_bucket)) gives exact
--     rolling "last 1 hour" stats by scanning at most 60 rows per active key.
--   - `api_usage_daily` (PRIMARY KEY (api_key_id, day_bucket)) gives instant
--     daily success/failed totals with zero table scans.
--   - `api_download_logs` is indexed by (api_key_id, created_at DESC) and
--     (created_at DESC) for fast paginated history views.

CREATE TABLE IF NOT EXISTS api_keys (
  id                TEXT PRIMARY KEY,
  user_id           TEXT REFERENCES users(id) ON DELETE SET NULL,
  name              TEXT NOT NULL,
  email             TEXT NOT NULL,
  app_name          TEXT NOT NULL,
  app_url           TEXT,
  use_case          TEXT,
  plan              TEXT NOT NULL CHECK (plan IN ('pro', 'unlimited')),
  status            TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined', 'suspended', 'expired')),
  key_prefix        TEXT,
  key_hash          TEXT UNIQUE,
  key_ciphertext    TEXT,
  claim_token_hash  TEXT UNIQUE,
  rate_limit_rpm    INTEGER NOT NULL DEFAULT 120,
  monthly_limit     INTEGER,
  monthly_used      INTEGER NOT NULL DEFAULT 0,
  usage_month       TEXT,
  total_requests    INTEGER NOT NULL DEFAULT 0,
  total_success     INTEGER NOT NULL DEFAULT 0,
  total_failed      INTEGER NOT NULL DEFAULT 0,
  last_used_at      INTEGER,
  approved_at       INTEGER,
  expires_at        INTEGER,
  declined_reason   TEXT,
  admin_notes       TEXT,
  allowed_origins   TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_keys_status ON api_keys(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_keys_email ON api_keys(email);
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);

CREATE TABLE IF NOT EXISTS api_usage_minutely (
  api_key_id     TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  minute_bucket  INTEGER NOT NULL,
  total_count    INTEGER NOT NULL DEFAULT 0,
  success_count  INTEGER NOT NULL DEFAULT 0,
  failed_count   INTEGER NOT NULL DEFAULT 0,
  cache_hits     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (api_key_id, minute_bucket)
);

CREATE INDEX IF NOT EXISTS idx_usage_minutely_bucket ON api_usage_minutely(minute_bucket DESC);

CREATE TABLE IF NOT EXISTS api_usage_daily (
  api_key_id     TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  day_bucket     TEXT NOT NULL,
  total_count    INTEGER NOT NULL DEFAULT 0,
  success_count  INTEGER NOT NULL DEFAULT 0,
  failed_count   INTEGER NOT NULL DEFAULT 0,
  cache_hits     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (api_key_id, day_bucket)
);

CREATE INDEX IF NOT EXISTS idx_usage_daily_day ON api_usage_daily(day_bucket DESC);

CREATE TABLE IF NOT EXISTS api_download_logs (
  id             TEXT PRIMARY KEY,
  api_key_id     TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  target_url     TEXT NOT NULL,
  platform       TEXT NOT NULL,
  media_type     TEXT NOT NULL,
  quality        TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('success', 'failed')),
  http_status    INTEGER NOT NULL,
  cache_status   TEXT,
  error_message  TEXT,
  duration_ms    INTEGER,
  country        TEXT,
  ip_hash        TEXT,
  created_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_download_logs_key_time ON api_download_logs(api_key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_download_logs_time ON api_download_logs(created_at DESC);
