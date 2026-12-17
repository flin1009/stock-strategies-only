"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, Strategy, RunResult } from "@/lib/api";
import { SourceBadge } from "@/components/ActionBadge";
import StockResultRow from "@/components/StockResultRow";

export default function StrategyDetailClient({ id }: { id: string }) {
  const [strategy, setStrategy] = useState<Strategy | null>(null);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [run, setRun] = useState<RunResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) {
      setError("缺少策略 ID");
      return;
    }
    api.getStrategy(id).then(setStrategy).catch((e) => setError(e.message));
    api.getLatestRun(id).then((r) => {
      if (r) setRun(r);
    });
  }, [id]);

  async function doRun() {
    setRunning(true);
    setError(null);
    setStatusMsg("執行中…");
    try {
      const r = await api.runAndWait(id, { onProgress: setStatusMsg });
      setRun(r);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRunning(false);
      setStatusMsg(null);
    }
  }

  if (!strategy && !error) return <div className="card text-muted">載入中…</div>;
  if (error && !strategy) return <div className="card border-err/40 text-err">錯誤：{error}</div>;
  if (!strategy) return null;

  return (
    <div className="space-y-6">
      <Link href="/strategies" className="text-sm text-muted hover:text-text">← 回策略庫</Link>

      <div className="card">
        <div className="flex items-center gap-2 mb-2">
          <h1 className="text-2xl font-semibold">{strategy.name}</h1>
          <SourceBadge source={strategy.source} />
          {strategy.auto_sync && (
            <span className="text-xs px-2 py-0.5 rounded bg-panel2 border border-line text-muted">
              每日自動預跑
            </span>
          )}
        </div>
        <div className="text-xs text-muted font-mono mb-3">{strategy.id}</div>
        {strategy.description && <p className="text-sm text-muted leading-relaxed">{strategy.description}</p>}
        <button onClick={doRun} disabled={running} className="btn-primary mt-5">
          {running ? (statusMsg || "執行中…") : "▶ 用此策略跑一次 watchlist"}
        </button>
        {error && <div className="text-sm text-err mt-3">錯誤：{error}</div>}
      </div>

      <div className="card">
        <h2 className="font-medium mb-4">策略參數</h2>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-3 text-sm">
          {Object.entries(strategy.params).map(([k, v]) => (
            <div key={k}>
              <div className="text-xs text-muted">{k}</div>
              <div className="font-mono">{renderVal(v)}</div>
            </div>
          ))}
        </div>
      </div>

      {run && (
        <div className="card">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="font-medium">執行結果</h2>
              <div className="text-xs text-muted mt-0.5">
                {run.data_date ? `資料基準日：${run.data_date}` : ""}
                {run.data_date && run.generated_at ? " · " : ""}
                {run.generated_at
                  ? `更新於 ${new Date(run.generated_at).toLocaleString("zh-TW", { hour12: false })}`
                  : ""}
              </div>
            </div>
            <div className="flex gap-2">
              <span className="badge-buy">BUY {run.summary.buy}</span>
              <span className="badge-watch">WATCH {run.summary.watch}</span>
              <span className="badge-skip">SKIP {run.summary.skip}</span>
              {run.summary.error > 0 && <span className="badge-err">ERR {run.summary.error}</span>}
            </div>
          </div>
          <div className="text-sm text-muted mb-3">{run.market.note}</div>
          <div className="space-y-2">
            {run.results.filter((r) => r.action !== "ERROR").map((r) => (
              <StockResultRow key={r.stock_id} r={r} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function renderVal(v: any) {
  if (typeof v === "boolean") return v ? "✓" : "✗";
  if (typeof v === "number") {
    if (v > 0 && v < 1) return v.toFixed(3);
    return String(v);
  }
  return String(v);
}
