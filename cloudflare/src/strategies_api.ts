import { ensureSchema } from "./db";
import {
  PARAM_DEFAULTS,
  StrategyValidationError,
  validateStrategy,
  type StrategyParams,
  type StrategyRecord,
} from "./strategies_schema";

const AI_SYSTEM_PROMPT = `你是台股量化選股策略設計師。使用者會用自然語言描述他想要的選股風格，
你的工作是把它翻成一份**符合 schema 的策略 JSON**。

## 嚴格規則
- 你只能回覆一份 JSON，不要 markdown code fence、不要說明文字、不要前後綴
- 必須包含 \`name\`、\`description\`、\`params\` 三個頂層欄位
- \`params\` 內所有鍵都必須來自下方白名單；型別必須正確
- weight_chips + weight_fundamental + weight_technical + weight_backtest 加總應 ≈ 1
- target_return 與 stop_loss 都是小數（例如 0.10 表示 10%）

## params 白名單與型別
{
  "eps_threshold": float,
  "roe_threshold": float,
  "fundamental_pass_required": bool,
  "backtest_years": int,
  "hold_days": int,
  "min_tech_score_for_signal": int,
  "target_return": float,
  "stop_loss": float,
  "weight_chips": float,
  "weight_fundamental": float,
  "weight_technical": float,
  "weight_backtest": float,
  "min_total_score_for_buy": int,
  "min_tech_score_for_buy": int,
  "use_ma_alignment": bool,
  "use_bollinger_bounce": bool,
  "use_kd_golden_cross": bool,
  "use_macd_bullish": bool,
  "use_volume_patterns": bool,
  "use_vcp_breakout": bool,
  "vcp_only_signal": bool,
  "use_bb_trend": bool,
  "bb_only_signal": bool,
  "exit_mode": "fixed" | "ma20_3d",
  "market_filter_enabled": bool,
  "market_filter_ma_period": int
}

## 設計指引
- 偏短線 / 動能 → backtest_years 2-3、hold_days 5-10、target +5~8%、stop -3~5%、技術與籌碼權重高
- 偏存股 / 價值 → EPS/ROE 門檻提高、backtest_years 5、hold_days 60+、基本面權重高
- 偏保守 → 基本面強制要過、min_total_score 75+、停損縮緊到 -3~5%
- 偏激進 / 抓飆股 / 突破 → 量價型態與 VCP 打開、技術權重 0.45+、target 拉到 +15~20%`;

type DbStrategyRow = {
  id: string;
  name: string;
  description: string;
  source: "default" | "manual" | "ai";
  params_json: string;
  auto_sync: number;
  created_at: string;
  updated_at: string;
};

function rowToRecord(row: DbStrategyRow): StrategyRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    source: row.source,
    auto_sync: Boolean(row.auto_sync),
    created_at: row.created_at,
    updated_at: row.updated_at,
    params: JSON.parse(row.params_json) as StrategyParams,
  };
}

export async function getStrategyById(
  db: D1Database,
  id: string
): Promise<StrategyRecord | null> {
  await ensureSchema(db);
  const row = await db
    .prepare(
      "SELECT id, name, description, source, params_json, auto_sync, created_at, updated_at FROM strategies WHERE id = ?"
    )
    .bind(id)
    .first<DbStrategyRow>();
  return row ? rowToRecord(row) : null;
}

export async function listStrategies(env: Env): Promise<Response> {
  await ensureSchema(env.DB);
  const { results } = await env.DB.prepare(
    "SELECT id, name, description, source, params_json, auto_sync, created_at, updated_at FROM strategies ORDER BY id ASC"
  ).all<DbStrategyRow>();
  return Response.json({ strategies: results.map(rowToRecord) });
}

export async function listAutoSyncStrategies(db: D1Database): Promise<StrategyRecord[]> {
  await ensureSchema(db);
  const { results } = await db
    .prepare(
      "SELECT id, name, description, source, params_json, auto_sync, created_at, updated_at FROM strategies WHERE auto_sync = 1 ORDER BY id ASC"
    )
    .all<DbStrategyRow>();
  return results.map(rowToRecord);
}

export function getStrategyDefaults(): Response {
  return Response.json({ params: PARAM_DEFAULTS });
}

export async function getStrategy(env: Env, id: string): Promise<Response> {
  const s = await getStrategyById(env.DB, id);
  if (!s) {
    return Response.json({ detail: `找不到策略 ${id}` }, { status: 404 });
  }
  return Response.json(s);
}

export async function saveStrategy(request: Request, env: Env): Promise<Response> {
  await ensureSchema(env.DB);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ detail: "JSON 格式錯誤" }, { status: 400 });
  }

  let existingCreatedAt: string | undefined;
  if (typeof body.id === "string" && body.id.trim()) {
    const existing = await getStrategyById(env.DB, body.id.trim());
    existingCreatedAt = existing?.created_at;
  }

  let clean: StrategyRecord;
  try {
    clean = validateStrategy(body, existingCreatedAt);
  } catch (err) {
    if (err instanceof StrategyValidationError) {
      return Response.json({ detail: err.message }, { status: 400 });
    }
    throw err;
  }

  await env.DB.prepare(
    `INSERT INTO strategies (id, name, description, source, params_json, auto_sync, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       source = excluded.source,
       params_json = excluded.params_json,
       auto_sync = excluded.auto_sync,
       updated_at = excluded.updated_at`
  )
    .bind(
      clean.id,
      clean.name,
      clean.description,
      clean.source,
      JSON.stringify(clean.params),
      clean.auto_sync ? 1 : 0,
      clean.created_at,
      clean.updated_at
    )
    .run();

  return Response.json(clean);
}

export async function deleteStrategy(env: Env, id: string): Promise<Response> {
  await ensureSchema(env.DB);
  if (id === "default" || id === "conservative") {
    return Response.json({ detail: "預設策略不可刪除" }, { status: 400 });
  }
  const result = await env.DB.prepare("DELETE FROM strategies WHERE id = ?")
    .bind(id)
    .run();
  if ((result.meta.changes ?? 0) === 0) {
    return Response.json({ detail: `找不到策略 ${id}` }, { status: 404 });
  }
  return Response.json({ ok: true });
}

function extractJsonObject(text: string): Record<string, unknown> {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`模型回覆找不到 JSON: ${cleaned.slice(0, 200)}`);
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
}

export async function generateStrategyWithAI(
  request: Request,
  env: Env
): Promise<Response> {
  if (!env.GEMINI_API_KEY) {
    return Response.json({ detail: "未設定 GEMINI_API_KEY secret" }, { status: 500 });
  }

  let payload: { prompt?: string; name?: string };
  try {
    payload = (await request.json()) as { prompt?: string; name?: string };
  } catch {
    return Response.json({ detail: "JSON 格式錯誤" }, { status: 400 });
  }

  const userPrompt = (payload.prompt || "").trim();
  if (!userPrompt) {
    return Response.json({ detail: "請輸入策略描述 prompt" }, { status: 400 });
  }

  const model = env.GEMINI_MODEL || "gemini-2.5-flash";
  let fullPrompt = `使用者描述：\n${userPrompt}\n\n請輸出一份符合 schema 的策略 JSON。`;
  if (payload.name?.trim()) {
    fullPrompt += ` 策略名稱請使用：「${payload.name.trim()}」。`;
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: AI_SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: fullPrompt }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    return Response.json(
      { detail: `Gemini API 失敗 (${res.status}): ${errText.slice(0, 200)}` },
      { status: 502 }
    );
  }

  const geminiJson = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = geminiJson.candidates?.[0]?.content?.parts?.[0]?.text || "";

  try {
    const parsed = extractJsonObject(text);
    parsed.source = "ai";
    if (payload.name?.trim() && !parsed.name) {
      parsed.name = payload.name.trim();
    }
    const clean = validateStrategy(parsed);
    return Response.json(clean);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ detail: `AI 生策略失敗：${msg}` }, { status: 500 });
  }
}
