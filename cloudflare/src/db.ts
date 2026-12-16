import { BUILTIN_STRATEGIES } from "./strategies_schema";

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS auth_tokens (
    token TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires ON auth_tokens (expires_at)`,
  `CREATE TABLE IF NOT EXISTS strategies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual',
    params_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    strategy_id TEXT NOT NULL,
    strategy_name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    trigger_source TEXT NOT NULL DEFAULT 'web',
    market_json TEXT,
    night_json TEXT,
    summary_json TEXT,
    downgraded INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    result_json TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_runs_status_created ON runs (status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS market_state (
    id TEXT PRIMARY KEY,
    market_json TEXT NOT NULL,
    night_json TEXT,
    watchlist_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  )`,
];

export async function ensureSchema(db: D1Database): Promise<void> {
  const check = await db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='strategies'")
    .first<{ name: string }>();

  if (!check) {
    await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
  } else {
    const cols = await db.prepare("PRAGMA table_info(runs)").all<{ name: string }>();
    if (!cols.results.some((c) => c.name === "result_json")) {
      await db.prepare("ALTER TABLE runs ADD COLUMN result_json TEXT").run();
    }
  }

  const countRow = await db
    .prepare("SELECT COUNT(*) AS cnt FROM strategies")
    .first<{ cnt: number }>();

  if ((countRow?.cnt ?? 0) === 0) {
    const stmts = BUILTIN_STRATEGIES.map((s) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO strategies (id, name, description, source, params_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          s.id,
          s.name,
          s.description,
          s.source,
          JSON.stringify(s.params),
          s.created_at,
          s.updated_at
        )
    );
    await db.batch(stmts);
  }
}
