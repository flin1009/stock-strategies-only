"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, Strategy, RunResult } from "@/lib/api";
import { ActionBadge, SourceBadge } from "@/components/ActionBadge";

export default function Dashboard() {
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [picked, setPicked] = useState<string>("default");
  const [market, setMarket] = useState<any>(null);
  const [watchCount, setWatchCount] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [run, setRun] = useState<RunResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listStrategies().then((d) => {
      setStrategies(d.strategies);
      if (d.strategies.find((s) => s.id === "default")) setPicked("default");
      else if (d.strategies[0]) setPicked(d.strategies[0].id);
    });
    api.getMarket().then(setMarket).catch(() => setMarket(null));
    api.getWatchlist().then((w) => setWatchCount(w.items?.length ?? 0)).catch(() => setWatchCount(null));
  }, []);

  // 切換策略時自動載入該策略最近一次已存結果，不需重複執行
  useEffect(() => {
    if (!picked) return;
    let cancelled = false;
    setLoadingSaved(true);
    api.getLatestRun(picked).then((r) => {
      if (cancelled) return;
      setRun(r);
      setLoadingSaved(false);
    });
    return () => {
      cancelled = true;
    };
  }, [picked]);

  async function doRun() {
    setRunning(true);
    setError(null);
    setStatusMsg("執行中…可能要一兩分鐘");
    try {
      const r = await api.runAndWait(picked, { onProgress: setStatusMsg });
      setRun(r);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRunning(false);
      setStatusMsg(null);
    }
  }

  const selected = strategies.find((s) => s.id === picked);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-sm text-muted mt-1">切換策略可直接查看最新已算好的結果，或按執行立即重算。</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="card">
          <div className="text-xs text-muted">大盤狀態</div>
          {market ? (
            <>
              <div className={"text-2xl font-semibold mt-2 " + (market.bullish ? "text-buy" : "text-err")}>
                {market.bullish ? "🟢 多頭" : "🔴 空頭"}
              </div>
              <div className="text-xs text-muted mt-2 leading-relaxed">{market.note}</div>
            </>
          ) : (
            <div className="text-muted mt-2 text-sm">載入中…</div>
          )}
        </div>
        <div className="card">
          <div className="text-xs text-muted">Watchlist</div>
          <div className="text-2xl font-semibold mt-2">{watchCount ?? "—"} 檔</div>
          <div className="text-xs text-muted mt-2">來自 Google Sheet</div>
        </div>
        <div className="card">
          <div className="text-xs text-muted">可用策略</div>
          <div className="text-2xl font-semibold mt-2">{strategies.length}</div>
          <div className="text-xs text-muted mt-2">
            <Link href="/strategies/ai" className="hover:text-text underline-offset-4 hover:underline">+ AI 生一個</Link>
          </div>
        </div>
      </div>

      <div className="card">
        <h2 className="font-medium mb-4">選擇 / 執行策略</h2>
        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3 items-end">
          <div>
            <label className="label">選擇策略</label>
            <select className="input" value={picked} onChange={(e) => setPicked(e.target.value)}>
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>{s.name}（{s.id}）</option>
              ))}
            </select>
            {selected && (
              <div className="flex items-center gap-2 mt-2 text-xs">
                <SourceBadge source={selected.source} />
                <span className="text-muted">{selected.description}</span>
              </div>
            )}
          </div>
          <button onClick={doRun} disabled={running || !picked} className="btn-primary h-10">
            {running ? (statusMsg || "執行中…可能要一兩分鐘") : "▶ 執行"}
          </button>
        </div>
        {error && <div className="text-sm text-err mt-3">錯誤：{error}</div>}
      </div>

      {loadingSaved && !run && (
        <div className="card text-sm text-muted">載入「{selected?.name || picked}」最新紀錄中…</div>
      )}

      {!loadingSaved && !run && selected && (
        <div className="card text-sm text-muted">
          「{selected.name}」目前尚無雲端執行紀錄，可點擊上方「▶ 執行」立即掃描（每日 18:19 排程後也會自動更新內建策略結果）。
        </div>
      )}

      {run && (
        <div className="card">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="font-medium">
                執行結果{run.strategy?.name ? ` · ${run.strategy.name}` : ""}
              </h2>
              {run.generated_at && (
                <div className="text-xs text-muted mt-0.5">
                  更新時間：{new Date(run.generated_at).toLocaleString("zh-TW", { hour12: false })}
                </div>
              )}
            </div>
            <div className="flex gap-2 text-xs">
              <span className="badge-buy">BUY {run.summary.buy}</span>
              <span className="badge-watch">WATCH {run.summary.watch}</span>
              <span className="badge-skip">SKIP {run.summary.skip}</span>
              {run.summary.error > 0 && <span className="badge-err">ERR {run.summary.error}</span>}
            </div>
          </div>
          <div className="text-xs text-muted mb-3">{run.market.note}</div>
          {run.night_note && (
            <div className="text-xs text-muted mb-3">🌙 {run.night_note}</div>
          )}
          <div className="space-y-2">
            {run.results.filter((r) => r.action !== "ERROR").map((r) => (
              <div key={r.stock_id} className="bg-panel2 border border-line rounded-lg p-3 flex items-center gap-3">
                <ActionBadge action={r.action} />
                <div className="font-mono w-16">{r.stock_id}</div>
                <div className="flex-1 truncate">
                  <div className="text-sm">{r.name}</div>
                  <div className="text-xs text-muted">
                    {r.components?.tech_signals?.join(" · ") || "—"}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono">{r.signal_score}</div>
                  <div className="text-xs text-muted">
                    勝率 {r.components?.backtest_winrate != null
                      ? `${(r.components.backtest_winrate * 100).toFixed(0)}%` : "—"}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
