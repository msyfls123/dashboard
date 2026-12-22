-- Huawei Health connection (tokens are used on the server only)
CREATE TABLE IF NOT EXISTS health_connections (
  user_id       TEXT PRIMARY KEY,
  provider      TEXT NOT NULL DEFAULT 'huawei',
  access_token  TEXT NOT NULL,
  refresh_token TEXT,
  expires_at    INTEGER NOT NULL,        -- Unix seconds
  scope         TEXT,
  status        TEXT NOT NULL DEFAULT 'active', -- active | invalid
  connected_at  TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- Daily steps / heart rate summary (date is a GMT+8 calendar day)
CREATE TABLE IF NOT EXISTS health_daily_metrics (
  user_id        TEXT NOT NULL,
  date           TEXT NOT NULL,          -- YYYY-MM-DD (GMT+8)
  steps          INTEGER,
  heart_rate_avg REAL,
  heart_rate_min INTEGER,
  heart_rate_max INTEGER,
  synced_at      TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);

-- Sync logs
CREATE TABLE IF NOT EXISTS health_sync_logs (
  id        TEXT PRIMARY KEY,
  user_id   TEXT NOT NULL,
  trigger   TEXT NOT NULL,               -- manual | schedule
  status    TEXT NOT NULL,               -- success | failed
  message   TEXT,
  synced_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_health_sync_logs_user_time
  ON health_sync_logs (user_id, synced_at);

-- Height / weight profile
CREATE TABLE IF NOT EXISTS health_profiles (
  user_id    TEXT PRIMARY KEY,
  height_cm  REAL NOT NULL,
  weight_kg  REAL NOT NULL,
  updated_at TEXT NOT NULL
);

-- Exercise records
CREATE TABLE IF NOT EXISTS health_exercise_records (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  type        TEXT NOT NULL,             -- running | squat | barbell_curl | pushup | situp | plank
  metric_type TEXT NOT NULL,             -- duration | reps
  amount      REAL NOT NULL,
  recorded_at TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_health_exercise_user_time
  ON health_exercise_records (user_id, recorded_at);
