import { sha256TimingSafeEqual } from "./crypto";
import { ensureSchema } from "./db";
import { getStrategyById } from "./strategies_api";

type DbRunRow = {
  run_id: string;
  strategy_id: string;
  strategy_name: string;
  status: "queued" | "running" | "completed" | "failed";
  trigger_source: string;
  market_json: string | null;
  night_json: string | null;
  summary_json: string | null;
  downgraded: number;
  error: string | null;
  result_json: string | null;
  created_at: string;
  completed_at: string | null;
};

type DbMarketRow = {
  market_json: string;
  night_json: string | null;
  watchlist_json: string;
  updated_at: string;
};

export async function dispatchGitHubRun(
  env: Env,
  options: {
    strategyId: string;
    runId: string;
    limit?: number;
    triggerSource: "web" | "telegram";
  }
): Promise<void> {
  if (!env.GITHUB_OWNER || !env.GITHUB_REPO || !env.GITHUB_TOKEN) {
    throw new Error("尚未設定 GITHUB_OWNER / GITHUB_REPO / GITHUB_TOKEN");
  }
  const workflow = env.GITHUB_WORKFLOW_FILE || "web-run.yml";
  const ref = env.GITHUB_REF || "main";
  const url = `https://api.github.com/repos/${encodeURIComponent(
    env.GITHUB_OWNER
  )}/${encodeURIComponent(env.GITHUB_REPO)}/actions/workflows/${encodeURIComponent(
    workflow
  )}/dispatches`;

  const inputs: Record<string, string> = {
    strategy_id: options.strategyId,
    run_id: options.runId,
    trigger_source: options.triggerSource,
  };
  if (options.limit && options.limit > 0) {
    inputs.limit = String(options.limit);
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "stock-strategies-cf-worker",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref, inputs }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub workflow_dispatch 失敗 (${res.status}): ${errText.slice(0, 200)}`);
  }
}

export async function queueStrategyRun(
  env: Env,
  options: { strategyId: string; limit?: number; triggerSource: "web" | "telegram" }
): Promise<{ runId: string; strategyName: string }> {
  await ensureSchema(env.DB);
  const strategy = await getStrategyById(env.DB, options.strategyId);
  if (!strategy) {
    throw new Error(`找不到策略 ${options.strategyId}`);
  }

  const runId = `run-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO runs (run_id, strategy_id, strategy_name, status, trigger_source, created_at)
     VALUES (?, ?, ?, 'queued', ?, ?)`
  )
    .bind(runId, strategy.id, strategy.name, options.triggerSource, nowIso)
    .run();

  try {
    await dispatchGitHubRun(env, {
      strategyId: strategy.id,
      runId,
      limit: options.limit,
      triggerSource: options.triggerSource,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await env.DB.prepare(
      "UPDATE runs SET status = 'failed', error = ?, completed_at = ? WHERE run_id = ?"
    )
      .bind(msg, new Date().toISOString(), runId)
      .run();
    throw err;
  }

  return { runId, strategyName: strategy.name };
}

export async function handleTriggerRun(request: Request, env: Env): Promise<Response> {
  let body: { strategy_id?: string; limit?: number };
  try {
    body = (await request.json()) as { strategy_id?: string; limit?: number };
  } catch {
    return Response.json({ detail: "JSON 格式錯誤" }, { status: 400 });
  }

  const strategyId = (body.strategy_id || "").trim();
  if (!strategyId) {
    return Response.json({ detail: "缺少 strategy_id" }, { status: 400 });
  }

  try {
    const { runId, strategyName } = await queueStrategyRun(env, {
      strategyId,
      limit: body.limit,
      triggerSource: "web",
    });
    return Response.json(
      {
        run_id: runId,
        status: "queued",
        strategy: { id: strategyId, name: strategyName },
      },
      { status: 202 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.startsWith("找不到策略") ? 404 : 500;
    return Response.json({ detail: msg }, { status });
  }
}

export async function handleGetMarket(env: Env): Promise<Response> {
  await ensureSchema(env.DB);
  const row = await env.DB.prepare(
    "SELECT market_json, night_json, watchlist_json, updated_at FROM market_state WHERE id = 'current'"
  ).first<DbMarketRow>();

  if (!row) {
    return Response.json({
      bullish: true,
      close: null,
      ma20: null,
      note: "尚未同步大盤資料（等待下次 GitHub Actions 排程或手動執行）",
    });
  }
  return Response.json(JSON.parse(row.market_json));
}

export async function handleGetWatchlist(env: Env): Promise<Response> {
  await ensureSchema(env.DB);
  const row = await env.DB.prepare(
    "SELECT market_json, night_json, watchlist_json, updated_at FROM market_state WHERE id = 'current'"
  ).first<DbMarketRow>();

  if (!row) {
    return Response.json({ items: [] });
  }
  return Response.json({ items: JSON.parse(row.watchlist_json || "[]") });
}

function loadRunPayload(row: DbRunRow): unknown | null {
  if (!row.result_json) return null;
  try {
    return JSON.parse(row.result_json);
  } catch {
    return null;
  }
}

export async function getLatestCompletedRun(
  env: Env,
  strategyId?: string
): Promise<{
  row: DbRunRow;
  result: unknown | null;
} | null> {
  await ensureSchema(env.DB);
  const stmt = strategyId
    ? env.DB.prepare(
        `SELECT run_id, strategy_id, strategy_name, status, trigger_source,
                market_json, night_json, summary_json, downgraded, error, result_json,
                created_at, completed_at
         FROM runs
         WHERE status = 'completed' AND strategy_id = ?
         ORDER BY completed_at DESC, created_at DESC
         LIMIT 1`
      ).bind(strategyId)
    : env.DB.prepare(
        `SELECT run_id, strategy_id, strategy_name, status, trigger_source,
                market_json, night_json, summary_json, downgraded, error, result_json,
                created_at, completed_at
         FROM runs
         WHERE status = 'completed'
         ORDER BY completed_at DESC, created_at DESC
         LIMIT 1`
      );
  const row = await stmt.first<DbRunRow>();

  if (!row) return null;
  const result = loadRunPayload(row);
  return { row, result };
}

export async function handleGetLatestRun(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const strategyId = url.searchParams.get("strategy_id")?.trim() || undefined;
  const latest = await getLatestCompletedRun(env, strategyId);
  return Response.json({ run: latest?.result ?? null });
}

export async function handleGetRunStatus(env: Env, runId: string): Promise<Response> {
  await ensureSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT run_id, strategy_id, strategy_name, status, trigger_source,
            market_json, night_json, summary_json, downgraded, error, result_json,
            created_at, completed_at
     FROM runs WHERE run_id = ?`
  )
    .bind(runId)
    .first<DbRunRow>();

  if (!row) {
    return Response.json({ detail: `找不到執行紀錄 ${runId}` }, { status: 404 });
  }

  let result: unknown | undefined;
  if (row.status === "completed") {
    const loaded = loadRunPayload(row);
    if (loaded) result = loaded;
  }

  return Response.json({
    run_id: row.run_id,
    status: row.status,
    strategy: { id: row.strategy_id, name: row.strategy_name },
    result,
    error: row.error ?? undefined,
    created_at: row.created_at,
    completed_at: row.completed_at ?? undefined,
  });
}

async function authorizeIngest(request: Request, env: Env): Promise<boolean> {
  if (!env.CI_INGEST_SECRET) return false;
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const token = auth.slice(7).trim();
  return sha256TimingSafeEqual(token, env.CI_INGEST_SECRET);
}

export async function handleIngestGetStrategy(
  request: Request,
  env: Env,
  strategyId: string
): Promise<Response> {
  if (!(await authorizeIngest(request, env))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const strategy = await getStrategyById(env.DB, strategyId);
  if (!strategy) {
    return Response.json({ detail: `找不到策略 ${strategyId}` }, { status: 404 });
  }
  return Response.json(strategy);
}

export async function handleIngestRun(request: Request, env: Env): Promise<Response> {
  if (!(await authorizeIngest(request, env))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: {
    run_id?: string;
    status?: "running" | "completed" | "failed";
    trigger_source?: string;
    strategy?: { id: string; name: string };
    market?: Record<string, unknown>;
    night?: Record<string, unknown> | null;
    watchlist?: unknown[];
    downgraded?: number;
    summary?: Record<string, unknown>;
    results?: unknown[];
    night_note?: string;
    generated_at?: string;
    error?: string;
  };
  try {
    payload = await request.json();
  } catch {
    return Response.json({ detail: "JSON 格式錯誤" }, { status: 400 });
  }

  await ensureSchema(env.DB);
  const nowIso = new Date().toISOString();
  const runId = (payload.run_id || "").trim() || `ci-${Date.now()}`;
  const status = payload.status || "completed";
  const strategyId = payload.strategy?.id || "default";
  const strategyName = payload.strategy?.name || strategyId;
  const triggerSource = payload.trigger_source || "schedule";

  let resultJson: string | null = null;
  if (status === "completed" && Array.isArray(payload.results)) {
    const runResultObj = {
      strategy: { id: strategyId, name: strategyName },
      market: payload.market || { bullish: true, close: null, ma20: null, note: "" },
      downgraded: payload.downgraded ?? 0,
      summary: payload.summary || {
        total: payload.results.length,
        buy: 0,
        watch: 0,
        skip: 0,
        error: 0,
      },
      results: payload.results,
      night_note: payload.night_note,
      generated_at: payload.generated_at || nowIso,
    };
    resultJson = JSON.stringify(runResultObj);
  }

  await env.DB.prepare(
    `INSERT INTO runs (
       run_id, strategy_id, strategy_name, status, trigger_source,
       market_json, night_json, summary_json, downgraded, error, result_json,
       created_at, completed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       strategy_id = excluded.strategy_id,
       strategy_name = excluded.strategy_name,
       status = excluded.status,
       market_json = COALESCE(excluded.market_json, runs.market_json),
       night_json = COALESCE(excluded.night_json, runs.night_json),
       summary_json = COALESCE(excluded.summary_json, runs.summary_json),
       downgraded = excluded.downgraded,
       error = excluded.error,
       result_json = COALESCE(excluded.result_json, runs.result_json),
       completed_at = CASE
         WHEN excluded.status IN ('completed', 'failed') THEN excluded.completed_at
         ELSE runs.completed_at
       END`
  )
    .bind(
      runId,
      strategyId,
      strategyName,
      status,
      triggerSource,
      payload.market ? JSON.stringify(payload.market) : null,
      payload.night ? JSON.stringify(payload.night) : null,
      payload.summary ? JSON.stringify(payload.summary) : null,
      payload.downgraded ?? 0,
      payload.error ?? null,
      resultJson,
      nowIso,
      status === "completed" || status === "failed" ? nowIso : null
    )
    .run();

  if (resultJson) {
    // 每個策略至少保留最新 1 筆 + 全系統最近 50 筆完整 results JSON
    await env.DB.prepare(
      `UPDATE runs SET result_json = NULL
       WHERE result_json IS NOT NULL
         AND run_id NOT IN (
           SELECT run_id FROM runs
           WHERE status = 'completed'
           ORDER BY completed_at DESC, created_at DESC
           LIMIT 50
         )
         AND run_id NOT IN (
           SELECT r1.run_id FROM runs r1
           WHERE r1.status = 'completed'
             AND r1.completed_at = (
               SELECT MAX(r2.completed_at) FROM runs r2
               WHERE r2.status = 'completed' AND r2.strategy_id = r1.strategy_id
             )
         )`
    ).run();
  }

  if (payload.market) {
    const existingMarket = await env.DB.prepare(
      "SELECT watchlist_json, night_json FROM market_state WHERE id = 'current'"
    ).first<{ watchlist_json: string; night_json: string | null }>();

    const watchlistJson = payload.watchlist
      ? JSON.stringify(payload.watchlist)
      : existingMarket?.watchlist_json || "[]";
    const nightJson = payload.night
      ? JSON.stringify(payload.night)
      : existingMarket?.night_json || null;

    await env.DB.prepare(
      `INSERT INTO market_state (id, market_json, night_json, watchlist_json, updated_at)
       VALUES ('current', ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         market_json = excluded.market_json,
         night_json = excluded.night_json,
         watchlist_json = excluded.watchlist_json,
         updated_at = excluded.updated_at`
    )
      .bind(JSON.stringify(payload.market), nightJson, watchlistJson, nowIso)
      .run();
  }

  return Response.json({ ok: true, run_id: runId });
}
