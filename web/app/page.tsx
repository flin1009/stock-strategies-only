"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  api,
  ConsensusData,
  RunResult,
  SnapshotsData,
  Strategy,
} from "@/lib/api";
import { SourceBadge } from "@/components/ActionBadge";
import StockResultRow from "@/components/StockResultRow";
import {
  ChipsStreakPanel,
  ConsensusPanel,
  PerformancePanel,
  WatchlistPanel,
} from "@/components/DashboardPanels";

type TabKey = "signals" | "consensus" | "chips" | "performance" | "watchlist";

const REGIME_LABELS: Record<string, { text: string; cls: string }> = {
  bull: { text: "Regime: 多頭 (bull)", cls: "text-buy border-buy/40" },
  range: { text: "Regime: 盤整 (range)", cls: "text-watch border-watch/40" },
  bear: { text: "Regime: 空頭 (bear)", cls: "text-err border-err/40" },
};

export default function Dashboard() {
  const [tab, setTab] = useState<TabKey>("signals");
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [picked, setPicked] = useState<string>("default");
  const [market, setMarket] = useState<any>(null);
  const [watchlist, setWatchlist] = useState<any[]>([]);
  const [consensus, setConsensus] = useState<ConsensusData | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotsData | null>(null);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [run, setRun] = useState<RunResult | null>(null);
  const [actionFilter, setActionFilter] = useState<"all" | "bw" | "buy">("all");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listStrategies().then((d) => {
      setStrategies(d.strategies);
      if (d.strategies.find((s) => s.id === "default")) setPicked("default");
      else if (d.strategies[0]) setPicked(d.strategies[0].id);
    });
    api.getMarket().then(setMarket).catch(() => setMarket(null));
    api.getWatchlist().then((w) => setWatchlist(w.items || [])).catch(() => setWatchlist([]));
    api.getConsensus().then(setConsensus);
    api.getSnapshots().then(setSnapshots);
  }, []);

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
      api.getConsensus().then(setConsensus);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRunning(false);
      setStatusMsg(null);
    }
  }

  const selected = strategies.find((s) => s.id === picked);
  const night = snapshots?.premarket?.night;
  const regimeInfo = market?.regime ? REGIME_LABELS[market.regime] : null;

  const filteredResults = (run?.results || []).filter((r) => {
    if (r.action === "ERROR") return false;
    if (actionFilter === "buy" && r.action !== "BUY") return false;
    if (actionFilter === "bw" && r.action !== "BUY" && r.action !== "WATCH") return false;
    const q = query.trim().toLowerCase();
    if (q) {
      const sid = String(r.stock_id || "").toLowerCase();
      const sname = String(r.name || "").toLowerCase();
      if (!sid.includes(q) && !sname.includes(q)) return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-sm text-muted mt-1">
          盤後選股、4 策略共振、夜盤預判、法人連買賣與實戰績效整合介面。
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs text-muted">大盤狀態</div>
            {regimeInfo && (
              <span className={`text-[11px] px-2 py-0.5 rounded border ${regimeInfo.cls}`}>
                {regimeInfo.text}
              </span>
            )}
          </div>
          {market ? (
            <>
              <div className={"text-xl font-semibold mt-2 " + (market.bullish ? "text-buy" : "text-err")}>
                {market.bullish ? "🟢 多頭" : "🔴 空頭"}
              </div>
              <div className="text-xs text-muted mt-2 leading-relaxed">{market.note}</div>
            </>
          ) : (
            <div className="text-muted mt-2 text-sm">載入中…</div>
          )}
        </div>

        <div className="card">
          <div className="text-xs text-muted">台指期夜盤（盤前預判）</div>
          {night ? (
            <>
              <div className="text-xl font-semibold mt-2">
                {night.emoji} {night.pct > 0 ? `+${night.pct.toFixed(2)}%` : `${night.pct.toFixed(2)}%`}（{night.label}）
              </div>
              <div className="text-xs text-muted mt-2 leading-relaxed">
                {night.date} · {night.direction}
              </div>
            </>
          ) : (
            <div className="text-muted mt-2 text-xs leading-relaxed">
              尚無夜盤快報（07:47 排程後自動更新）
            </div>
          )}
        </div>

        <div className="card">
          <div className="text-xs text-muted">Watchlist</div>
          <div className="text-xl font-semibold mt-2 font-mono">{watchlist.length} 檔</div>
          <div className="text-xs text-muted mt-2">
            <button
              type="button"
              onClick={() => setTab("watchlist")}
              className="hover:text-text underline-offset-4 hover:underline"
            >
              管理觀察清單 →
            </button>
          </div>
        </div>

        <div className="card">
          <div className="text-xs text-muted">可用策略</div>
          <div className="text-xl font-semibold mt-2 font-mono">{strategies.length}</div>
          <div className="text-xs text-muted mt-2">
            <Link href="/strategies/ai" className="hover:text-text underline-offset-4 hover:underline">
              + AI 生一個
            </Link>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-line pb-3">
        {[
          { key: "signals", label: "📊 策略選股" },
          { key: "consensus", label: "🎯 多策略共振" },
          { key: "chips", label: "🏦 籌碼連買/賣" },
          { key: "performance", label: "📈 實戰績效" },
          { key: "watchlist", label: "📋 觀察清單" },
        ].map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key as TabKey)}
            className={
              tab === item.key
                ? "btn-primary text-xs"
                : "btn-ghost text-xs"
            }
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "signals" && (
        <div className="space-y-4">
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
              「{selected.name}」目前尚無雲端執行紀錄，可點擊上方「▶ 執行」立即掃描。
            </div>
          )}

          {run && (
            <div className="card">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <h2 className="font-medium">
                    執行結果{run.strategy?.name ? ` · ${run.strategy.name}` : ""}
                  </h2>
                  <div className="text-xs text-muted mt-0.5">
                    {run.data_date ? `資料基準日：${run.data_date}` : ""}
                    {run.data_date && run.generated_at ? " · " : ""}
                    {run.generated_at
                      ? `更新於 ${new Date(run.generated_at).toLocaleString("zh-TW", { hour12: false })}`
                      : ""}
                  </div>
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

              <div className="flex flex-wrap items-center gap-2 mb-3">
                {[
                  { key: "all", label: "全部" },
                  { key: "bw", label: "僅 BUY + WATCH" },
                  { key: "buy", label: "僅 BUY" },
                ].map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setActionFilter(f.key as "all" | "bw" | "buy")}
                    className={actionFilter === f.key ? "btn-primary text-xs" : "btn-ghost text-xs"}
                  >
                    {f.label}
                  </button>
                ))}
                <input
                  className="input text-xs w-44 ml-auto"
                  placeholder="搜尋代號 / 名稱…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              <div className="space-y-2">
                {filteredResults.length === 0 ? (
                  <div className="text-sm text-muted py-4 text-center">無符合篩選條件的標的</div>
                ) : (
                  filteredResults.map((r) => <StockResultRow key={r.stock_id} r={r} />)
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "consensus" && <ConsensusPanel data={consensus} />}
      {tab === "chips" && <ChipsStreakPanel chips={snapshots?.chips_streak ?? null} />}
      {tab === "performance" && <PerformancePanel perf={snapshots?.performance ?? null} />}
      {tab === "watchlist" && (
        <WatchlistPanel items={watchlist} onUpdated={(items) => setWatchlist(items)} />
      )}
    </div>
  );
}
