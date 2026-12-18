import { sha256TimingSafeEqual } from "./crypto";
import { ensureSchema } from "./db";
import { getStrategyById, listAutoSyncStrategies } from "./strategies_api";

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

type StoredRunResult = {
  strategy: { id: string; name: string };
  market: Record<string, unknown>;
  downgraded: number;
  summary: { total: number; buy: number; watch: number; skip: number; error: number };
  results: Array<{
    stock_id: string;
    name?: string;
    action?: string;
    signal_score?: number;
    entry_price?: number;
    stop_loss_price?: number;
    target_price?: number;
    risk_reward_ratio?: number;
    data_date?: string;
    [k: string]: unknown;
  }>;
  night_note?: string;
  data_date?: string;
  generated_at?: string;
};

export async function dispatchGitHubRun(
  env: Env,
  options: {
    jobType?: "strategy" | "watchlist_add" | "watchlist_remove";
    strategyId?: string;
    runId?: string;
    limit?: number;
    stockId?: string;
    stockName?: string;
    stockCategory?: string;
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
    job_type: options.jobType || "strategy",
    strategy_id: options.strategyId || "default",
    run_id: options.runId || `wl-${Date.now()}`,
    trigger_source: options.triggerSource,
  };
  if (options.limit && options.limit > 0) {
    inputs.limit = String(options.limit);
  }
  if (options.stockId) {
    inputs.stock_id = options.stockId;
  }
  if (options.stockName) {
    inputs.stock_name = options.stockName;
  }
  if (options.stockCategory) {
    inputs.stock_category = options.stockCategory;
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
      jobType: "strategy",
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

export async function mutateWatchlist(
  env: Env,
  options: {
    op: "add" | "remove";
    stockId: string;
    name?: string;
    category?: string;
    triggerSource: "web" | "telegram";
  }
): Promise<{ status: string; items: Array<Record<string, unknown>> }> {
  await ensureSchema(env.DB);
  const stockId = options.stockId.trim();
  if (!/^[0-9A-Za-z]{4,8}$/.test(stockId)) {
    throw new Error(`無效的股票代號: ${stockId}`);
  }

  const row = await env.DB.prepare(
    "SELECT market_json, night_json, watchlist_json, updated_at FROM market_state WHERE id = 'current'"
  ).first<DbMarketRow>();

  const items: Array<Record<string, unknown>> = row
    ? (JSON.parse(row.watchlist_json || "[]") as Array<Record<string, unknown>>)
    : [];

  let status = "";
  const idx = items.findIndex((it) => String(it.stock_id || "").trim() === stockId);
  if (options.op === "add") {
    if (idx >= 0) {
      status = "exists";
      if (options.name?.trim() && !items[idx].name) {
        items[idx].name = options.name.trim();
      }
      if (options.category?.trim()) {
        items[idx].category = options.category.trim();
      }
      items[idx].enabled = "TRUE";
    } else {
      items.push({
        stock_id: stockId,
        name: (options.name || "").trim(),
        category: (options.category || "").trim(),
        enabled: "TRUE",
      });
      status = "added";
    }
  } else {
    if (idx >= 0) {
      items.splice(idx, 1);
      status = "disabled";
    } else {
      status = "not_found";
    }
  }

  const nowIso = new Date().toISOString();
  const marketJson =
    row?.market_json ||
    JSON.stringify({ bullish: true, close: null, ma20: null, note: "等待同步" });

  await env.DB.prepare(
    `INSERT INTO market_state (id, market_json, night_json, watchlist_json, updated_at)
     VALUES ('current', ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       watchlist_json = excluded.watchlist_json,
       updated_at = excluded.updated_at`
  )
    .bind(marketJson, row?.night_json ?? null, JSON.stringify(items), nowIso)
    .run();

  await dispatchGitHubRun(env, {
    jobType: options.op === "add" ? "watchlist_add" : "watchlist_remove",
    stockId,
    stockName: options.name?.trim() || "",
    stockCategory: options.category?.trim() || "",
    triggerSource: options.triggerSource,
  });

  return { status, items };
}

export async function handleWatchlistAdd(request: Request, env: Env): Promise<Response> {
  let body: { stock_id?: string; name?: string; category?: string };
  try {
    body = (await request.json()) as { stock_id?: string; name?: string; category?: string };
  } catch {
    return Response.json({ detail: "JSON 格式錯誤" }, { status: 400 });
  }
  const stockId = (body.stock_id || "").trim();
  if (!stockId) {
    return Response.json({ detail: "缺少 stock_id" }, { status: 400 });
  }
  try {
    const res = await mutateWatchlist(env, {
      op: "add",
      stockId,
      name: body.name,
      category: body.category,
      triggerSource: "web",
    });
    return Response.json(res);
  } catch (err) {
    return Response.json(
      { detail: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}

export async function handleWatchlistRemove(request: Request, env: Env): Promise<Response> {
  let body: { stock_id?: string };
  try {
    body = (await request.json()) as { stock_id?: string };
  } catch {
    return Response.json({ detail: "JSON 格式錯誤" }, { status: 400 });
  }
  const stockId = (body.stock_id || "").trim();
  if (!stockId) {
    return Response.json({ detail: "缺少 stock_id" }, { status: 400 });
  }
  try {
    const res = await mutateWatchlist(env, {
      op: "remove",
      stockId,
      triggerSource: "web",
    });
    return Response.json(res);
  } catch (err) {
    return Response.json(
      { detail: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}

function loadRunPayload(row: DbRunRow): StoredRunResult | null {
  if (!row.result_json) return null;
  try {
    return JSON.parse(row.result_json) as StoredRunResult;
  } catch {
    return null;
  }
}

export async function getLatestCompletedRun(
  env: Env,
  strategyId?: string
): Promise<{
  row: DbRunRow;
  result: StoredRunResult | null;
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

export async function handleGetConsensus(env: Env): Promise<Response> {
  await ensureSchema(env.DB);
  const { results: stratRows } = await env.DB.prepare(
    "SELECT id, name, source, auto_sync FROM strategies ORDER BY id ASC"
  ).all<{ id: string; name: string; source: string; auto_sync: number }>();

  const { results: latestRows } = await env.DB.prepare(
    `SELECT r.strategy_id, r.strategy_name, r.result_json, r.completed_at
     FROM runs r
     WHERE r.status = 'completed'
       AND r.result_json IS NOT NULL
       AND r.run_id = (
         SELECT r2.run_id FROM runs r2
         WHERE r2.status = 'completed'
           AND r2.result_json IS NOT NULL
           AND r2.strategy_id = r.strategy_id
         ORDER BY r2.completed_at DESC, r2.created_at DESC
         LIMIT 1
       )`
  ).all<{
    strategy_id: string;
    strategy_name: string;
    result_json: string;
    completed_at: string | null;
  }>();

  const rowMap = new Map<string, (typeof latestRows)[number]>();
  for (const r of latestRows) rowMap.set(r.strategy_id, r);

  const strategiesMeta: Array<{
    id: string;
    name: string;
    data_date?: string;
    completed_at?: string | null;
  }> = [];

  type StockAgg = {
    stock_id: string;
    name: string;
    buy_count: number;
    watch_count: number;
    skip_count: number;
    score_sum: number;
    score_cnt: number;
    entry_price: number | null;
    stop_loss_price: number | null;
    target_price: number | null;
    by_strategy: Record<
      string,
      { action: string; signal_score: number | null; data_date?: string }
    >;
  };

  const stockMap = new Map<string, StockAgg>();

  for (const s of stratRows) {
    const runRow = rowMap.get(s.id);
    if (!runRow) continue;
    let parsed: StoredRunResult | null = null;
    try {
      parsed = JSON.parse(runRow.result_json) as StoredRunResult;
    } catch {
      continue;
    }
    if (!parsed?.results) continue;

    strategiesMeta.push({
      id: s.id,
      name: s.name,
      data_date: parsed.data_date,
      completed_at: runRow.completed_at,
    });

    for (const item of parsed.results) {
      if (!item.stock_id || item.action === "ERROR") continue;
      const sid = String(item.stock_id);
      let agg = stockMap.get(sid);
      if (!agg) {
        agg = {
          stock_id: sid,
          name: item.name || "",
          buy_count: 0,
          watch_count: 0,
          skip_count: 0,
          score_sum: 0,
          score_cnt: 0,
          entry_price: item.entry_price ?? null,
          stop_loss_price: item.stop_loss_price ?? null,
          target_price: item.target_price ?? null,
          by_strategy: {},
        };
        stockMap.set(sid, agg);
      }
      if (!agg.name && item.name) agg.name = item.name;
      if (agg.entry_price === null && item.entry_price != null) {
        agg.entry_price = item.entry_price;
        agg.stop_loss_price = item.stop_loss_price ?? null;
        agg.target_price = item.target_price ?? null;
      }

      const action = item.action || "SKIP";
      if (action === "BUY") agg.buy_count += 1;
      else if (action === "WATCH") agg.watch_count += 1;
      else agg.skip_count += 1;

      const sc = typeof item.signal_score === "number" ? item.signal_score : null;
      if (sc !== null) {
        agg.score_sum += sc;
        agg.score_cnt += 1;
      }
      agg.by_strategy[s.id] = {
        action,
        signal_score: sc,
        data_date: item.data_date,
      };
    }
  }

  const stocks = Array.from(stockMap.values())
    .map((a) => ({
      stock_id: a.stock_id,
      name: a.name,
      buy_count: a.buy_count,
      watch_count: a.watch_count,
      skip_count: a.skip_count,
      avg_score: a.score_cnt > 0 ? Math.round((a.score_sum / a.score_cnt) * 10) / 10 : 0,
      entry_price: a.entry_price,
      stop_loss_price: a.stop_loss_price,
      target_price: a.target_price,
      by_strategy: a.by_strategy,
    }))
    .sort(
      (a, b) =>
        b.buy_count - a.buy_count ||
        b.watch_count - a.watch_count ||
        b.avg_score - a.avg_score
    );

  return Response.json({ strategies: strategiesMeta, stocks });
}

export async function handleGetSnapshots(env: Env): Promise<Response> {
  await ensureSchema(env.DB);
  const { results } = await env.DB.prepare(
    "SELECT key, data_json, updated_at FROM snapshots"
  ).all<{ key: string; data_json: string; updated_at: string }>();

  const out: Record<string, unknown> = {
    premarket: null,
    chips_streak: null,
    performance: null,
  };
  for (const row of results) {
    try {
      out[row.key] = {
        ...(JSON.parse(row.data_json) as Record<string, unknown>),
        updated_at: row.updated_at,
      };
    } catch {
      // ignore malformed snapshot
    }
  }
  return Response.json(out);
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

  // 防護：若 GitHub Actions 中斷未回報且超過 15 分鐘，標記為 failed 避免僵屍狀態
  const RUN_TIMEOUT_MS = 15 * 60 * 1000;
  let status = row.status;
  let error = row.error ?? undefined;
  let completedAt = row.completed_at ?? undefined;
  if (
    (status === "queued" || status === "running") &&
    Date.now() - Date.parse(row.created_at) > RUN_TIMEOUT_MS
  ) {
    status = "failed";
    error = "執行逾時（超過 15 分鐘未收到 GitHub Actions 回報）";
    completedAt = new Date().toISOString();
    await env.DB.prepare(
      "UPDATE runs SET status = 'failed', error = ?, completed_at = ? WHERE run_id = ?"
    )
      .bind(error, completedAt, row.run_id)
      .run();
  }

  let result: unknown | undefined;
  if (status === "completed") {
    const loaded = loadRunPayload(row);
    if (loaded) result = loaded;
  }

  return Response.json({
    run_id: row.run_id,
    status,
    strategy: { id: row.strategy_id, name: row.strategy_name },
    result,
    error,
    created_at: row.created_at,
    completed_at: completedAt,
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

const PROXY_ALLOWED_HOSTS = new Set([
  "www.twse.com.tw",
  "openapi.twse.com.tw",
  "www.tpex.org.tw",
]);

export async function handleIngestProxy(
  request: Request,
  env: Env
): Promise<Response> {
  if (!(await authorizeIngest(request, env))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const urlParam = new URL(request.url).searchParams.get("url") || "";
  let target: URL;
  try {
    target = new URL(urlParam);
  } catch {
    return Response.json({ detail: "無效的 url 參數" }, { status: 400 });
  }
  if (target.protocol !== "https:" || !PROXY_ALLOWED_HOSTS.has(target.hostname)) {
    return Response.json({ detail: "不允許代理該網域" }, { status: 403 });
  }

  try {
    const upstream = await fetch(target.toString(), {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
        Referer:
          target.hostname === "www.tpex.org.tw"
            ? "https://www.tpex.org.tw/"
            : "https://www.twse.com.tw/",
      },
    });
    const bodyText = await upstream.text();
    if (!upstream.ok) {
      return Response.json(
        { detail: `Upstream HTTP ${upstream.status}` },
        { status: upstream.status >= 400 ? upstream.status : 502 }
      );
    }
    return new Response(bodyText, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ detail: `Proxy fetch failed: ${msg}` }, { status: 502 });
  }
}

export async function handleIngestAutoStrategies(
  request: Request,
  env: Env
): Promise<Response> {
  if (!(await authorizeIngest(request, env))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const strategies = await listAutoSyncStrategies(env.DB);
  return Response.json({ strategies });
}

export async function handleIngestSnapshot(
  request: Request,
  env: Env
): Promise<Response> {
  if (!(await authorizeIngest(request, env))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { key?: string; data?: unknown };
  try {
    body = (await request.json()) as { key?: string; data?: unknown };
  } catch {
    return Response.json({ detail: "JSON 格式錯誤" }, { status: 400 });
  }

  const key = (body.key || "").trim();
  if (!key || !["premarket", "chips_streak", "performance", "watchlist"].includes(key)) {
    return Response.json({ detail: "無效的 snapshot key" }, { status: 400 });
  }

  await ensureSchema(env.DB);
  const nowIso = new Date().toISOString();

  if (key === "watchlist") {
    const existing = await env.DB.prepare(
      "SELECT market_json, night_json FROM market_state WHERE id = 'current'"
    ).first<{ market_json: string; night_json: string | null }>();
    const marketJson =
      existing?.market_json ||
      JSON.stringify({ bullish: true, close: null, ma20: null, note: "等待同步" });

    await env.DB.prepare(
      `INSERT INTO market_state (id, market_json, night_json, watchlist_json, updated_at)
       VALUES ('current', ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         watchlist_json = excluded.watchlist_json,
         updated_at = excluded.updated_at`
    )
      .bind(marketJson, existing?.night_json ?? null, JSON.stringify(body.data ?? []), nowIso)
      .run();
    return Response.json({ ok: true, key });
  }

  await env.DB.prepare(
    `INSERT INTO snapshots (key, data_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       data_json = excluded.data_json,
       updated_at = excluded.updated_at`
  )
    .bind(key, JSON.stringify(body.data ?? {}), nowIso)
    .run();

  return Response.json({ ok: true, key });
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
    data_date?: string;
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
      data_date: payload.data_date,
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
