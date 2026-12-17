-- D1 schema for stock-strategies-only (0-cost Cloudflare deployment)

CREATE TABLE IF NOT EXISTS auth_tokens (
  token TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires
  ON auth_tokens (expires_at);

CREATE TABLE IF NOT EXISTS strategies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  params_json TEXT NOT NULL,
  auto_sync INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  strategy_id TEXT NOT NULL,
  strategy_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL, -- queued | running | completed | failed
  trigger_source TEXT NOT NULL DEFAULT 'web', -- web | schedule | telegram
  market_json TEXT,
  night_json TEXT,
  summary_json TEXT,
  downgraded INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  result_json TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_status_created
  ON runs (status, created_at DESC);

CREATE TABLE IF NOT EXISTS market_state (
  id TEXT PRIMARY KEY, -- 'current'
  market_json TEXT NOT NULL,
  night_json TEXT,
  watchlist_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snapshots (
  key TEXT PRIMARY KEY, -- 'premarket' | 'chips_streak' | 'performance'
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
