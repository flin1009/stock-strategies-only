"use client";
import { useState } from "react";
import { ActionBadge } from "@/components/ActionBadge";

export default function StockResultRow({ r }: { r: any }) {
  const [open, setOpen] = useState(false);
  const comp = r.components || {};
  const val = comp.valuation || {};
  const trend = r.trend || {};
  const bt2 = comp.backtest_v2 || null;
  const risks: string[] = Array.isArray(r.risk_notes) ? r.risk_notes : [];

  return (
    <div className="bg-panel2 border border-line rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full text-left p-3 flex flex-wrap items-center gap-3 hover:bg-panel/60 transition-colors"
      >
        <ActionBadge action={r.action} />
        <div className="font-mono w-14 text-sm">{r.stock_id}</div>
        <div className="flex-1 min-w-[160px]">
          <div className="text-sm font-medium flex items-center gap-2 flex-wrap">
            <span>{r.name}</span>
            {comp.chips_summary && (
              <span className="text-[11px] px-2 py-0.5 rounded bg-panel border border-line text-muted">
                {comp.chips_summary}
              </span>
            )}
          </div>
          <div className="text-xs text-muted truncate mt-0.5">
            {comp.tech_signals?.join(" · ") || "—"}
          </div>
        </div>

        <div className="hidden sm:block text-right text-xs font-mono">
          <div>
            進 {r.entry_price ?? "—"} → 標{" "}
            <span className="text-buy">{r.target_price ?? "—"}</span> / 損{" "}
            <span className="text-err">{r.stop_loss_price ?? "—"}</span>
          </div>
          <div className="text-muted mt-0.5">
            風報比 1:{r.risk_reward_ratio ?? "—"} · 部位 {r.position_size_pct ?? "—"}%
          </div>
        </div>

        <div className="text-right ml-auto sm:ml-2 min-w-[68px]">
          <div className="font-mono font-semibold">{r.signal_score ?? "—"}</div>
          <div className="text-xs text-muted">
            勝率{" "}
            {comp.backtest_winrate != null
              ? `${(comp.backtest_winrate * 100).toFixed(0)}%`
              : "—"}
          </div>
        </div>
        <span className="text-xs text-muted">{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <div className="px-3 pb-3 pt-2 border-t border-line/60 text-xs space-y-2 bg-panel/30">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
            <div>
              <span className="text-muted">參考收盤：</span>
              {r.entry_price ?? "—"}
            </div>
            <div>
              <span className="text-muted">停損價：</span>
              <span className="text-err">{r.stop_loss_price ?? "—"}</span>
            </div>
            <div>
              <span className="text-muted">目標價：</span>
              <span className="text-buy">{r.target_price ?? "—"}</span>
            </div>
            <div>
              <span className="text-muted">風報比 / 部位：</span>
              1:{r.risk_reward_ratio ?? "—"} / {r.position_size_pct ?? "—"}%
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div>
              <span className="text-muted">基本 / 技術 / 籌碼：</span>
              <span className="font-mono">
                {comp.fundamental_score ?? "—"} / {comp.tech_score ?? "—"} /{" "}
                {comp.chips_score ?? "—"}
              </span>
            </div>
            <div>
              <span className="text-muted">PE / 殖利率 / PB：</span>
              <span className="font-mono">
                {val.pe != null ? val.pe.toFixed(1) : "—"} /{" "}
                {val.yield != null ? `${val.yield.toFixed(2)}%` : "—"} /{" "}
                {val.pb != null ? val.pb.toFixed(2) : "—"}
              </span>
            </div>
            <div>
              <span className="text-muted">5日 / 20日漲跌：</span>
              <span className="font-mono">
                {trend.chg_5d != null ? `${trend.chg_5d > 0 ? "+" : ""}${trend.chg_5d}%` : "—"} /{" "}
                {trend.chg_20d != null ? `${trend.chg_20d > 0 ? "+" : ""}${trend.chg_20d}%` : "—"}
              </span>
            </div>
            <div>
              <span className="text-muted">回測樣本 / 資料日：</span>
              <span className="font-mono">
                {comp.backtest_samples ?? 0} 次 · {r.data_date || r.date || "—"}
              </span>
            </div>
          </div>

          {bt2 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 border-t border-line/40 font-mono">
              <div>
                <span className="text-muted">V3.4 淨勝率({bt2.significance || "—"})：</span>
                {bt2.winrate != null ? `${(bt2.winrate * 100).toFixed(0)}%` : "—"} ({bt2.samples ?? 0})
              </div>
              <div>
                <span className="text-muted">Sharpe / MDD：</span>
                {bt2.sharpe ?? "—"} /{" "}
                <span className="text-err">
                  {bt2.max_drawdown != null ? `${(bt2.max_drawdown * 100).toFixed(1)}%` : "—"}
                </span>
              </div>
              <div>
                <span className="text-muted">當前市況({bt2.current_regime})：</span>
                {bt2.regime_winrate != null
                  ? `${(bt2.regime_winrate * 100).toFixed(0)}% (${bt2.regime_samples ?? 0})`
                  : "樣本不足"}
              </div>
              <div>
                <span className="text-muted">樣本外 OOS：</span>
                {bt2.oos_verdict ?? "—"}
              </div>
            </div>
          )}

          {r.entry_rule && (
            <div className="text-muted">📌 操作規則：{r.entry_rule}</div>
          )}

          {risks.length > 0 && (
            <div className="text-watch">⚠️ 風險提醒：{risks.join(" · ")}</div>
          )}
        </div>
      )}
    </div>
  );
}
