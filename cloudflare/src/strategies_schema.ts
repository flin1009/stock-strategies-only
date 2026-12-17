export type StrategyParams = {
  eps_threshold: number;
  roe_threshold: number;
  fundamental_pass_required: boolean;
  backtest_years: number;
  hold_days: number;
  min_tech_score_for_signal: number;
  target_return: number;
  stop_loss: number;
  weight_chips: number;
  weight_technical: number;
  weight_fundamental: number;
  weight_backtest: number;
  min_total_score_for_buy: number;
  min_tech_score_for_buy: number;
  use_ma_alignment: boolean;
  use_bollinger_bounce: boolean;
  use_kd_golden_cross: boolean;
  use_macd_bullish: boolean;
  use_volume_patterns: boolean;
  use_vcp_breakout: boolean;
  vcp_only_signal: boolean;
  use_bb_trend: boolean;
  bb_only_signal: boolean;
  exit_mode: string;
  market_filter_enabled: boolean;
  market_filter_ma_period: number;
};

export type StrategyRecord = {
  id: string;
  name: string;
  description: string;
  source: "default" | "manual" | "ai";
  auto_sync: boolean;
  created_at: string;
  updated_at: string;
  params: StrategyParams;
};

export const PARAM_DEFAULTS: StrategyParams = {
  eps_threshold: 5.0,
  roe_threshold: 15.0,
  fundamental_pass_required: true,
  backtest_years: 3,
  hold_days: 20,
  min_tech_score_for_signal: 60,
  target_return: 0.1,
  stop_loss: 0.08,
  weight_chips: 0.25,
  weight_technical: 0.35,
  weight_fundamental: 0.25,
  weight_backtest: 0.15,
  min_total_score_for_buy: 65,
  min_tech_score_for_buy: 50,
  use_ma_alignment: true,
  use_bollinger_bounce: true,
  use_kd_golden_cross: true,
  use_macd_bullish: true,
  use_volume_patterns: true,
  use_vcp_breakout: true,
  vcp_only_signal: false,
  use_bb_trend: true,
  bb_only_signal: false,
  exit_mode: "fixed",
  market_filter_enabled: true,
  market_filter_ma_period: 20,
};

function slugify(text: string): string {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (cleaned.length < 3) {
    return "s-" + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  }
  return cleaned;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export class StrategyValidationError extends Error {}

export function validateStrategy(
  raw: unknown,
  existingCreatedAt?: string
): StrategyRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new StrategyValidationError("策略必須是 JSON 物件");
  }
  const data = raw as Record<string, unknown>;
  const name = typeof data.name === "string" ? data.name.trim() : "";
  if (!name) {
    throw new StrategyValidationError("name 不能空白");
  }

  const rawId = typeof data.id === "string" ? data.id.trim() : "";
  const id = rawId || slugify(name);

  let source: "default" | "manual" | "ai" = "manual";
  if (data.source === "default" || data.source === "manual" || data.source === "ai") {
    source = data.source;
  }

  const rawParams = data.params ?? {};
  if (typeof rawParams !== "object" || Array.isArray(rawParams)) {
    throw new StrategyValidationError("params 必須是物件");
  }
  const rp = rawParams as Record<string, unknown>;

  const cleanParams: StrategyParams = { ...PARAM_DEFAULTS };
  for (const [key, defaultVal] of Object.entries(PARAM_DEFAULTS) as [
    keyof StrategyParams,
    StrategyParams[keyof StrategyParams],
  ][]) {
    const incoming = rp[key];
    if (incoming === undefined || incoming === null) {
      continue;
    }
    if (typeof defaultVal === "boolean") {
      (cleanParams as Record<string, unknown>)[key] = Boolean(incoming);
    } else if (typeof defaultVal === "number") {
      const parsed = Number(incoming);
      if (Number.isFinite(parsed)) {
        const isIntKey =
          key === "backtest_years" ||
          key === "hold_days" ||
          key === "min_tech_score_for_signal" ||
          key === "min_total_score_for_buy" ||
          key === "min_tech_score_for_buy" ||
          key === "market_filter_ma_period";
        (cleanParams as Record<string, unknown>)[key] = isIntKey
          ? Math.trunc(parsed)
          : parsed;
      }
    } else if (typeof defaultVal === "string") {
      const str = String(incoming).trim();
      (cleanParams as Record<string, unknown>)[key] = str || defaultVal;
    }
  }

  cleanParams.target_return = clamp(cleanParams.target_return, 0.01, 0.5);
  cleanParams.stop_loss = clamp(cleanParams.stop_loss, 0.01, 0.5);
  cleanParams.min_total_score_for_buy = clamp(cleanParams.min_total_score_for_buy, 0, 100);
  cleanParams.min_tech_score_for_buy = clamp(cleanParams.min_tech_score_for_buy, 0, 100);
  cleanParams.min_tech_score_for_signal = clamp(cleanParams.min_tech_score_for_signal, 0, 100);
  cleanParams.backtest_years = clamp(cleanParams.backtest_years, 1, 10);
  cleanParams.hold_days = clamp(cleanParams.hold_days, 1, 120);

  const nowIso = new Date().toISOString();
  const createdAt =
    existingCreatedAt ||
    (typeof data.created_at === "string" && data.created_at) ||
    nowIso;

  const autoSync =
    source === "default"
      ? true
      : data.auto_sync === undefined
      ? false
      : Boolean(data.auto_sync);

  return {
    id,
    name,
    description: typeof data.description === "string" ? data.description.trim() : "",
    source,
    auto_sync: autoSync,
    created_at: createdAt,
    updated_at: nowIso,
    params: cleanParams,
  };
}

export const BUILTIN_STRATEGIES: StrategyRecord[] = [
  {
    id: "default",
    name: "預設策略 V3.2 (四維模型：籌碼+技術+基本+回測)",
    description:
      "與 main.py 每日排程完全對齊的四維策略：EPS>2 & ROE>15 → 籌碼25% + 技術35%(含VCP與量價) + 基本面25% + 回測15%，總分 ≥65 且基本面通過且技術 ≥50 才 BUY。停損 -8% / 停利 +10%，持有 20 日。",
    source: "default",
    auto_sync: true,
    created_at: "2026-04-09T00:00:00Z",
    updated_at: "2026-11-16T00:00:00Z",
    params: {
      ...PARAM_DEFAULTS,
      eps_threshold: 2.0,
    },
  },
  {
    id: "conservative",
    name: "保守型策略 (高門檻 + 嚴停損)",
    description:
      "適合資金保護優先的使用者：EPS>8、ROE>20，總分需 ≥75 才進場。停損縮為 -5%、停利 +8%，持有 15 日。",
    source: "default",
    auto_sync: true,
    created_at: "2026-04-09T00:00:00Z",
    updated_at: "2026-04-09T00:00:00Z",
    params: {
      ...PARAM_DEFAULTS,
      eps_threshold: 8.0,
      roe_threshold: 20.0,
      hold_days: 15,
      min_tech_score_for_signal: 65,
      target_return: 0.08,
      stop_loss: 0.05,
      weight_chips: 0,
      weight_fundamental: 0.4,
      weight_technical: 0.25,
      weight_backtest: 0.35,
      min_total_score_for_buy: 75,
      min_tech_score_for_buy: 55,
    },
  },
  {
    id: "vcp",
    name: "台股實戰 VCP 突破策略 (趨勢樣板 + 波動收縮)",
    description:
      "經近 5 年台股回測驗證改良版 VCP：Minervini Stage 2 趨勢樣板 (MA50>150>200) + 相對大盤強勢 (RS) + 彈性兩段波動收縮 + 帶量實體突破樞紐點 + 大盤 MA20 濾鏡。停損 -8% / 停利 +15%，持有 30 日。",
    source: "default",
    auto_sync: true,
    created_at: "2026-11-16T00:00:00Z",
    updated_at: "2026-11-16T00:00:00Z",
    params: {
      ...PARAM_DEFAULTS,
      eps_threshold: 2.0,
      roe_threshold: 10.0,
      fundamental_pass_required: false,
      hold_days: 30,
      min_tech_score_for_signal: 70,
      target_return: 0.15,
      weight_chips: 0.25,
      weight_technical: 0.4,
      weight_fundamental: 0.15,
      weight_backtest: 0.2,
      min_total_score_for_buy: 70,
      min_tech_score_for_buy: 80,
      use_bollinger_bounce: false,
      use_kd_golden_cross: false,
      vcp_only_signal: true,
    },
  },
  {
    id: "bb_trend",
    name: "布林開口趨勢波段策略 (MACD翻正 + 雙向開口 + 破月線3日出)",
    description:
      "經近 5 年 95 檔台股回測驗證（PF 2.70 / 賺賠比 4.99）：加權收盤 MACD 柱狀體剛翻正 + 昨日窄帶寬(<=15%)今日雙向開口放大 + 站上連3日上揚20MA + 大盤濾鏡。嚴守 -8% 初始硬停損，否則抱單直到跌破 20 日線連 3 日站不回出場。",
    source: "default",
    auto_sync: true,
    created_at: "2026-11-17T00:00:00Z",
    updated_at: "2026-11-17T00:00:00Z",
    params: {
      ...PARAM_DEFAULTS,
      eps_threshold: 2.0,
      roe_threshold: 10.0,
      fundamental_pass_required: false,
      hold_days: 60,
      min_tech_score_for_signal: 70,
      target_return: 0.25,
      exit_mode: "ma20_3d",
      weight_chips: 0.25,
      weight_technical: 0.45,
      weight_fundamental: 0.15,
      weight_backtest: 0.15,
      min_total_score_for_buy: 65,
      min_tech_score_for_buy: 80,
      use_kd_golden_cross: false,
      bb_only_signal: true,
    },
  },
];
