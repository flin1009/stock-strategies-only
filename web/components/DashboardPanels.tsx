"use client";
import { useState } from "react";
import { api, ConsensusData, SnapshotsData } from "@/lib/api";
import { ActionBadge } from "@/components/ActionBadge";

const ACTION_RANK: Record<string, number> = {
  BUY: 3,
  WATCH: 2,
  SKIP: 1,
};

export function ConsensusPanel({ data }: { data: ConsensusData | null }) {
  const [sortBy, setSortBy] = useState<string>("buy_count");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");

  if (!data || data.strategies.length === 0) {
    return (
      <div className="card text-sm text-muted">
        尚無多策略對照資料。待每日 18:19 排程跑完（或手動跑完不同策略）後，這裡會自動顯示共振排名。
      </div>
    );
  }

  function toggleSort(key: string) {
    if (sortBy === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortBy(key);
      setSortDir("desc");
    }
  }

  const arrow = (key: string) =>
    sortBy === key ? (sortDir === "desc" ? " ▼" : " ▲") : "";

  const sortedStocks = [...data.stocks].sort((a, b) => {
    const sign = sortDir === "desc" ? 1 : -1;
    if (sortBy === "buy_count") {
      return (
        sign *
        (b.buy_count - a.buy_count ||
          b.watch_count - a.watch_count ||
          b.avg_score - a.avg_score)
      );
    }
    if (sortBy === "avg_score") {
      return sign * (b.avg_score - a.avg_score);
    }
    const ca = a.by_strategy[sortBy];
    const cb = b.by_strategy[sortBy];
    if (!ca && !cb) return b.avg_score - a.avg_score;
    if (!ca) return 1;
    if (!cb) return -1;
    const ra = ACTION_RANK[ca.action] ?? 0;
    const rb = ACTION_RANK[cb.action] ?? 0;
    if (ra !== rb) return sign * (rb - ra);
    const sa = ca.signal_score ?? -1;
    const sb = cb.signal_score ?? -1;
    if (sa !== sb) return sign * (sb - sa);
    return b.avg_score - a.avg_score;
  });

  return (
    <div className="card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-medium">多策略共振總覽（誰同時喊 BUY）</h2>
          <p className="text-xs text-muted mt-0.5">
            彙整 {data.strategies.length} 套策略各自最新結果，點欄位標題可切換排序
          </p>
        </div>
      </div>

      <div className="overflow-x-auto -mx-5">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted">
            <tr className="border-b border-line">
              <th className="text-left px-5 py-2">代號 / 名稱</th>
              <th className="text-center px-2 py-2">
                <button
                  type="button"
                  onClick={() => toggleSort("buy_count")}
                  className={
                    "hover:text-text select-none whitespace-nowrap " +
                    (sortBy === "buy_count" ? "text-text font-semibold" : "")
                  }
                >
                  BUY 票數{arrow("buy_count")}
                </button>
              </th>
              <th className="text-right px-2 py-2">
                <button
                  type="button"
                  onClick={() => toggleSort("avg_score")}
                  className={
                    "hover:text-text select-none whitespace-nowrap " +
                    (sortBy === "avg_score" ? "text-text font-semibold" : "")
                  }
                >
                  均分{arrow("avg_score")}
                </button>
              </th>
              {data.strategies.map((s) => (
                <th key={s.id} className="text-center px-2 py-2 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort(s.id)}
                    className={
                      "hover:text-text select-none " +
                      (sortBy === s.id ? "text-text font-semibold" : "")
                    }
                  >
                    <div>
                      {s.id}
                      {arrow(s.id)}
                    </div>
                    {s.data_date && (
                      <div className="text-[10px] font-normal text-muted">{s.data_date}</div>
                    )}
                  </button>
                </th>
              ))}
              <th className="text-right px-5 py-2 whitespace-nowrap">參考價 / 損 / 標</th>
            </tr>
          </thead>
          <tbody>
            {sortedStocks.map((st) => (
              <tr key={st.stock_id} className="border-b border-line/50 hover:bg-panel2/50">
                <td className="px-5 py-2.5">
                  <div className="font-mono">{st.stock_id}</div>
                  <div className="text-xs text-muted">{st.name}</div>
                </td>
                <td className="px-2 py-2.5 text-center font-mono">
                  {st.buy_count > 0 ? (
                    <span className="badge-buy">{st.buy_count} BUY</span>
                  ) : st.watch_count > 0 ? (
                    <span className="badge-watch">{st.watch_count} WATCH</span>
                  ) : (
                    <span className="text-muted text-xs">—</span>
                  )}
                </td>
                <td className="px-2 py-2.5 text-right font-mono">{st.avg_score}</td>
                {data.strategies.map((s) => {
                  const cell = st.by_strategy[s.id];
                  if (!cell) {
                    return (
                      <td key={s.id} className="px-2 py-2.5 text-center text-muted text-xs">—</td>
                    );
                  }
                  return (
                    <td key={s.id} className="px-2 py-2.5 text-center">
                      <div className="inline-flex flex-col items-center gap-0.5">
                        <ActionBadge action={cell.action} />
                        <span className="text-[11px] font-mono text-muted">
                          {cell.signal_score ?? "—"}
                        </span>
                      </div>
                    </td>
                  );
                })}
                <td className="px-5 py-2.5 text-right font-mono text-xs whitespace-nowrap">
                  {st.entry_price ?? "—"} /{" "}
                  <span className="text-err">{st.stop_loss_price ?? "—"}</span> /{" "}
                  <span className="text-buy">{st.target_price ?? "—"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ChipsStreakPanel({
  chips,
}: {
  chips: SnapshotsData["chips_streak"];
}) {
  const [mode, setMode] = useState<"buy" | "sell">("buy");
  const [onlyWatchlist, setOnlyWatchlist] = useState(false);
  const [query, setQuery] = useState("");

  if (!chips) {
    return (
      <div className="card text-sm text-muted">
        尚無三大法人連買／連賣晚報資料（排程於每交易日 21:43 更新）。
      </div>
    );
  }

  const baseRows = mode === "buy" ? chips.buy_records || [] : chips.sell_records || [];
  const q = query.trim().toLowerCase();
  const rows = baseRows.filter((r: any) => {
    if (onlyWatchlist && !r.is_watchlist) return false;
    if (q) {
      const sid = String(r.stock_id || "").toLowerCase();
      const sname = String(r.name || "").toLowerCase();
      if (!sid.includes(q) && !sname.includes(q)) return false;
    }
    return true;
  });
  const days = chips.trading_days || [];

  return (
    <div className="card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-medium">全市場三大法人連買 / 連賣晚報</h2>
            {chips.data_source === "finmind_watchlist" && (
              <span className="text-[11px] px-2 py-0.5 rounded border border-watch/40 text-watch">
                自選股備援模式
              </span>
            )}
          </div>
          <div className="text-xs text-muted mt-0.5">
            {days.length > 0 && `區間：${days[0]} ~ ${days[days.length - 1]} · `}
            {chips.updated_at &&
              `更新於 ${new Date(chips.updated_at).toLocaleString("zh-TW", { hour12: false })}`}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setMode("buy")}
            className={mode === "buy" ? "btn-primary text-xs" : "btn-ghost text-xs"}
          >
            🟢 連續買超 ({chips.buy_records?.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setMode("sell")}
            className={mode === "sell" ? "btn-primary text-xs" : "btn-ghost text-xs"}
          >
            🔴 連續賣超 ({chips.sell_records?.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setOnlyWatchlist((v) => !v)}
            className={onlyWatchlist ? "btn-primary text-xs" : "btn-ghost text-xs"}
          >
            ⭐ 僅看自選
          </button>
          <input
            className="input text-xs w-36"
            placeholder="搜尋代號 / 名稱…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="text-sm text-muted">
          {baseRows.length === 0
            ? "目前無符合條件標的（請確認 GitHub Actions「Chips Streak Evening Scan」是否已完成最新同步）。"
            : "無符合篩選條件的標的。"}
        </div>
      ) : (
        <div className="overflow-x-auto -mx-5">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted">
              <tr className="border-b border-line">
                <th className="text-left px-5 py-2">代號 / 名稱</th>
                <th className="text-right px-2 py-2">連買賣天</th>
                <th className="text-right px-2 py-2">外資 / 投信</th>
                <th className="text-right px-2 py-2">累計張數</th>
                <th className="text-right px-2 py-2">期間漲跌</th>
                <th className="text-right px-5 py-2">今日收盤</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r: any) => (
                <tr key={r.stock_id} className="border-b border-line/50 hover:bg-panel2/50">
                  <td className="px-5 py-2">
                    <div className="flex items-center gap-1.5">
                      {r.is_watchlist && <span title="自選股">⭐</span>}
                      <span className="font-mono">{r.stock_id}</span>
                      <span>{r.name}</span>
                    </div>
                    {Array.isArray(r.tags) && r.tags.length > 0 && (
                      <div className="text-[11px] text-muted mt-0.5">{r.tags.join(" · ")}</div>
                    )}
                  </td>
                  <td className="px-2 py-2 text-right font-mono">
                    {r.total_streak ?? r.main_streak ?? 0} 天
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-xs text-muted">
                    {r.foreign_streak ?? 0} / {r.trust_streak ?? 0}
                  </td>
                  <td className="px-2 py-2 text-right font-mono">
                    {typeof r.streak_total_net_lots === "number"
                      ? r.streak_total_net_lots.toLocaleString()
                      : "—"}
                  </td>
                  <td
                    className={
                      "px-2 py-2 text-right font-mono " +
                      ((r.streak_pct ?? 0) >= 0 ? "text-buy" : "text-err")
                    }
                  >
                    {r.streak_pct != null
                      ? `${r.streak_pct > 0 ? "+" : ""}${Number(r.streak_pct).toFixed(2)}%`
                      : "—"}
                  </td>
                  <td className="px-5 py-2 text-right font-mono">{r.today_close ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function PerformancePanel({
  perf,
}: {
  perf: SnapshotsData["performance"];
}) {
  if (!perf || !perf.summary) {
    return (
      <div className="card text-sm text-muted">
        尚無 Performance 追蹤資料（每日 18:19 排程跑完後會自動同步）。
      </div>
    );
  }

  const s = perf.summary;
  const records = [...(perf.records || [])].reverse();
  const completedPoints = (perf.records || [])
    .filter((r: any) => typeof r.t20_ret === "number" || (!Number.isNaN(parseFloat(r.t20_ret)) && r.t20_ret !== ""))
    .map((r: any) => ({
      date: r.signal_date,
      stock_id: r.stock_id,
      ret: typeof r.t20_ret === "number" ? r.t20_ret : parseFloat(r.t20_ret),
    }))
    .filter((p) => Number.isFinite(p.ret));

  // 計算簡易累積報酬曲線點（%）
  let cum = 0;
  const curve = completedPoints.map((p) => {
    cum += p.ret;
    return { ...p, cum };
  });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="card">
          <div className="text-xs text-muted">已完成追蹤筆數</div>
          <div className="text-2xl font-semibold mt-1 font-mono">{s.count}</div>
        </div>
        <div className="card">
          <div className="text-xs text-muted">T+20 勝率</div>
          <div className="text-2xl font-semibold mt-1 font-mono text-buy">
            {s.winrate_t20}%
          </div>
        </div>
        <div className="card">
          <div className="text-xs text-muted">T+20 平均報酬</div>
          <div
            className={
              "text-2xl font-semibold mt-1 font-mono " +
              (s.avg_t20 >= 0 ? "text-buy" : "text-err")
            }
          >
            {s.avg_t20 > 0 ? `+${s.avg_t20}%` : `${s.avg_t20}%`}
          </div>
        </div>
        <div className="card">
          <div className="text-xs text-muted">觸及停利 / 停損</div>
          <div className="text-2xl font-semibold mt-1 font-mono">
            <span className="text-buy">{s.hit_target}</span> /{" "}
            <span className="text-err">{s.hit_stop}</span>
          </div>
        </div>
      </div>

      {curve.length >= 2 && (
        <div className="card">
          <div className="text-sm font-medium mb-2">累積 T+20 報酬走勢（單筆累加 %）</div>
          <PerformanceSparkline points={curve} />
        </div>
      )}

      <div className="card">
        <h3 className="font-medium mb-3">近期 BUY 訊號追蹤紀錄</h3>
        {records.length === 0 ? (
          <div className="text-sm text-muted">尚未累積訊號紀錄。</div>
        ) : (
          <div className="overflow-x-auto -mx-5">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted">
                <tr className="border-b border-line">
                  <th className="text-left px-5 py-2">訊號日</th>
                  <th className="text-left px-2 py-2">代號 / 名稱</th>
                  <th className="text-right px-2 py-2">進場價</th>
                  <th className="text-right px-2 py-2">T+5</th>
                  <th className="text-right px-2 py-2">T+10</th>
                  <th className="text-right px-2 py-2">T+20</th>
                  <th className="text-right px-5 py-2">狀態</th>
                </tr>
              </thead>
              <tbody>
                {records.slice(0, 30).map((r: any, idx: number) => (
                  <tr
                    key={`${r.signal_date}-${r.stock_id}-${idx}`}
                    className="border-b border-line/50"
                  >
                    <td className="px-5 py-2 font-mono text-xs text-muted">{r.signal_date}</td>
                    <td className="px-2 py-2">
                      <span className="font-mono">{r.stock_id}</span> {r.name}
                    </td>
                    <td className="px-2 py-2 text-right font-mono">{r.entry_open || r.entry_close || "—"}</td>
                    <td className="px-2 py-2 text-right font-mono text-xs">{fmtRet(r.t5_ret)}</td>
                    <td className="px-2 py-2 text-right font-mono text-xs">{fmtRet(r.t10_ret)}</td>
                    <td className="px-2 py-2 text-right font-mono text-xs">{fmtRet(r.t20_ret)}</td>
                    <td className="px-5 py-2 text-right text-xs">{r.status || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function fmtRet(v: any) {
  if (v === "" || v === null || v === undefined) return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return (
    <span className={n >= 0 ? "text-buy" : "text-err"}>
      {n > 0 ? `+${n.toFixed(1)}%` : `${n.toFixed(1)}%`}
    </span>
  );
}

function PerformanceSparkline({
  points,
}: {
  points: Array<{ date: string; cum: number }>;
}) {
  const w = 640;
  const h = 140;
  const pad = 16;
  const vals = points.map((p) => p.cum);
  const minV = Math.min(0, ...vals);
  const maxV = Math.max(0, ...vals);
  const span = maxV - minV || 1;
  const xStep = (w - pad * 2) / Math.max(1, points.length - 1);

  const coords = points.map((p, i) => {
    const x = pad + i * xStep;
    const y = h - pad - ((p.cum - minV) / span) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const zeroY = h - pad - ((0 - minV) / span) * (h - pad * 2);
  const last = points[points.length - 1];

  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-36">
        <line
          x1={pad}
          y1={zeroY}
          x2={w - pad}
          y2={zeroY}
          stroke="currentColor"
          strokeOpacity="0.2"
          strokeDasharray="4 4"
        />
        <polyline
          fill="none"
          stroke={last.cum >= 0 ? "#22c55e" : "#ef4444"}
          strokeWidth="2.5"
          points={coords.join(" ")}
        />
      </svg>
      <div className="flex justify-between text-xs text-muted font-mono">
        <span>{points[0].date}</span>
        <span>
          最新累積：{last.cum > 0 ? `+${last.cum.toFixed(1)}%` : `${last.cum.toFixed(1)}%`}
        </span>
      </div>
    </div>
  );
}

export function WatchlistPanel({
  items,
  onUpdated,
}: {
  items: any[];
  onUpdated: (items: any[]) => void;
}) {
  const [stockId, setStockId] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function onAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!stockId.trim()) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.addWatchlist(stockId.trim(), name.trim(), category.trim());
      onUpdated(res.items);
      setMsg(`已送出新增 ${stockId.trim()}，正背景同步回 Google Sheet。`);
      setStockId("");
      setName("");
      setCategory("");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function onRemove(sid: string) {
    if (!confirm(`確定要停用觀察股 ${sid}？（會同步更新 Google Sheet）`)) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.removeWatchlist(sid);
      onUpdated(res.items);
      setMsg(`已送出停用 ${sid}，正背景同步回 Google Sheet。`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="card">
        <h2 className="font-medium mb-3">新增或更新觀察標的</h2>
        <form onSubmit={onAdd} className="grid grid-cols-1 sm:grid-cols-[120px_1fr_140px_auto] gap-3">
          <input
            className="input font-mono"
            placeholder="代號 (如 2330)"
            value={stockId}
            onChange={(e) => setStockId(e.target.value)}
          />
          <input
            className="input"
            placeholder="名稱 (可選，如 台積電)"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="input"
            placeholder="類股 (可選，如 AI)"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          />
          <button type="submit" disabled={busy || !stockId.trim()} className="btn-primary">
            {busy ? "處理中…" : "＋ 加入清單"}
          </button>
        </form>
        {msg && <div className="text-xs text-buy mt-2">{msg}</div>}
        {err && <div className="text-xs text-err mt-2">錯誤：{err}</div>}
      </div>

      <div className="card">
        <h2 className="font-medium mb-3">目前啟用中（{items.length} 檔）</h2>
        {items.length === 0 ? (
          <div className="text-sm text-muted">目前無資料。</div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {items.map((it) => (
              <div
                key={it.stock_id}
                className="bg-panel2 border border-line rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-sm"
              >
                <div className="truncate">
                  <span className="font-mono mr-2">{it.stock_id}</span>
                  <span>{it.name}</span>
                  {it.category && (
                    <span className="text-xs text-muted ml-2">({it.category})</span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onRemove(String(it.stock_id))}
                  className="text-xs text-muted hover:text-err px-2 py-1"
                  title="停用"
                >
                  停用
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
