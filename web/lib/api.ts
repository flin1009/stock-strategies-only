// 若設了 NEXT_PUBLIC_API_BASE 就直接打 FastAPI（避開 Next dev proxy 的 socket hang up），
// 否則走同網域 /api/*（Cloudflare Worker 或 next.config rewrites）。
const BASE = process.env.NEXT_PUBLIC_API_BASE || "";

export type Strategy = {
  id: string;
  name: string;
  description?: string;
  source?: "default" | "manual" | "ai";
  auto_sync?: boolean;
  created_at?: string;
  updated_at?: string;
  params: Record<string, any>;
};

export type RunResult = {
  strategy: { id: string; name: string };
  market: { bullish: boolean; close: number | null; ma20: number | null; note: string };
  downgraded: number;
  summary: { total: number; buy: number; watch: number; skip: number; error: number };
  results: any[];
  data_date?: string;
  generated_at?: string;
  night_note?: string;
};

export type AsyncRunStatus = {
  run_id: string;
  status: "queued" | "running" | "completed" | "failed";
  strategy?: { id: string; name: string };
  result?: RunResult;
  error?: string;
  created_at?: string;
  completed_at?: string;
};

export type ConsensusData = {
  strategies: Array<{
    id: string;
    name: string;
    data_date?: string;
    completed_at?: string | null;
  }>;
  stocks: Array<{
    stock_id: string;
    name: string;
    buy_count: number;
    watch_count: number;
    skip_count: number;
    avg_score: number;
    entry_price: number | null;
    stop_loss_price: number | null;
    target_price: number | null;
    by_strategy: Record<
      string,
      { action: string; signal_score: number | null; data_date?: string }
    >;
  }>;
};

export type SnapshotsData = {
  premarket: {
    night?: {
      date: string;
      contract?: string;
      close?: number;
      spread?: number;
      pct: number;
      volume?: number;
      label: string;
      emoji: string;
      bias: string;
      direction: string;
    } | null;
    signals?: any[];
    updated_at?: string;
  } | null;
  chips_streak: {
    buy_records?: any[];
    sell_records?: any[];
    trading_days?: string[];
    data_source?: string;
    counts?: { wl_buy: number; mkt_buy: number; wl_sell: number; mkt_sell: number };
    updated_at?: string;
  } | null;
  performance: {
    summary?: {
      count: number;
      winrate_t20: number;
      avg_t20: number;
      hit_target: number;
      hit_stop: number;
    };
    records?: any[];
    updated_at?: string;
  } | null;
};

async function jfetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    cache: "no-store",
  });
  if (res.status === 401 && typeof window !== "undefined") {
    throw new Error("登入已過期，請回 Telegram 輸入 /web 重新取得登入連結");
  }
  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.json();
      detail = body.detail || body.error || "";
    } catch {}
    throw new Error(detail || `${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const api = {
  listStrategies: () => jfetch<{ strategies: Strategy[] }>("/api/strategies"),
  getDefaults: () => jfetch<{ params: Record<string, any> }>("/api/strategies/defaults"),
  getStrategy: (id: string) => jfetch<Strategy>(`/api/strategies/${encodeURIComponent(id)}`),
  saveStrategy: (s: Partial<Strategy>) =>
    jfetch<Strategy>("/api/strategies", { method: "POST", body: JSON.stringify(s) }),
  deleteStrategy: (id: string) =>
    jfetch<{ ok: boolean }>(`/api/strategies/${encodeURIComponent(id)}`, { method: "DELETE" }),
  generateAI: (prompt: string, name?: string) =>
    jfetch<Strategy>("/api/strategies/generate", {
      method: "POST",
      body: JSON.stringify({ prompt, name }),
    }),
  getMarket: () => jfetch<any>("/api/market"),
  getWatchlist: () => jfetch<{ items: any[]; error?: string }>("/api/watchlist"),
  addWatchlist: (stock_id: string, name?: string, category?: string) =>
    jfetch<{ status: string; items: any[] }>("/api/watchlist/add", {
      method: "POST",
      body: JSON.stringify({ stock_id, name, category }),
    }),
  removeWatchlist: (stock_id: string) =>
    jfetch<{ status: string; items: any[] }>("/api/watchlist/remove", {
      method: "POST",
      body: JSON.stringify({ stock_id }),
    }),
  getLatestRun: async (strategyId?: string): Promise<RunResult | null> => {
    try {
      const qs = strategyId ? `?strategy_id=${encodeURIComponent(strategyId)}` : "";
      const data = await jfetch<{ run: RunResult | null }>(`/api/runs/latest${qs}`);
      return data.run ?? null;
    } catch {
      return null;
    }
  },
  getConsensus: async (): Promise<ConsensusData | null> => {
    try {
      return await jfetch<ConsensusData>("/api/runs/consensus");
    } catch {
      return null;
    }
  },
  getSnapshots: async (): Promise<SnapshotsData | null> => {
    try {
      return await jfetch<SnapshotsData>("/api/snapshots");
    } catch {
      return null;
    }
  },
  getRunStatus: (runId: string) =>
    jfetch<AsyncRunStatus>(`/api/runs/${encodeURIComponent(runId)}`),
  run: (strategy_id: string, limit?: number) =>
    jfetch<RunResult | AsyncRunStatus>("/api/run", {
      method: "POST",
      body: JSON.stringify({ strategy_id, limit }),
    }),
  runAndWait: async (
    strategy_id: string,
    options?: { limit?: number; onProgress?: (msg: string) => void }
  ): Promise<RunResult> => {
    const res = await api.run(strategy_id, options?.limit);
    if ("results" in res) {
      return res;
    }
    const runId = res.run_id;
    options?.onProgress?.("已送出 GitHub Actions 任務，等待運算結果…");
    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      await sleep(3000);
      const st = await api.getRunStatus(runId);
      if (st.status === "completed" && st.result) {
        return st.result;
      }
      if (st.status === "failed") {
        throw new Error(st.error || "雲端執行失敗");
      }
      options?.onProgress?.(
        st.status === "running" ? "GitHub Actions 掃描中…" : "排隊等待 GitHub Actions 執行…"
      );
    }
    throw new Error("等待執行超時（超過 5 分鐘），請稍後重整查看最新結果");
  },
  getSession: async (): Promise<{ authenticated: boolean; cloudflare: boolean }> => {
    try {
      return await jfetch<{ authenticated: boolean; cloudflare: boolean }>("/api/auth/session");
    } catch {
      return { authenticated: true, cloudflare: false };
    }
  },
  logout: () => jfetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
};
