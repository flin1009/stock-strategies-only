"""V3.4 地基三：分市況、含交易成本、樣本外驗證之回測引擎 (backtest_v2)。"""

from __future__ import annotations

import pandas as pd

from .bb_trend import bb_trend_indices
from .config import COSTS
from .costs import apply_costs
from .indicators import tech_score_at
from .stats import aggregate_trades, oos_split
from .vcp import vcp_breakout_indices


def _weighted_factor_score(row: pd.Series, factors: list[dict]) -> float | None:
    """依 C3 契約計算因子加權總分（0~100）：僅對非 NaN 因子計入分子與分母。"""
    num = 0.0
    den = 0.0
    for f in factors:
        col = f"factor__{f['name']}"
        w = float(f.get("weight", 0.0))
        if w <= 0 or col not in row.index:
            continue
        val = row[col]
        if pd.isna(val):
            continue
        num += w * float(val)
        den += w
    if den <= 0.0:
        return None
    return (num / den) * 100.0


def _signal_days(
    strategy_def: dict,
    price_df: pd.DataFrame,
    regime_series: pd.Series,
    max_hold: int,
) -> list[int]:
    factors = strategy_def.get("factors") or []
    entry = strategy_def.get("entry") or {}
    overrides = strategy_def.get("regime_overrides") or {}
    legacy_params = strategy_def.get("legacy_params") or {}
    base_min = float(entry.get("min_score", legacy_params.get("min_tech_score_for_signal", 60)))

    n = len(price_df)
    end_idx = n - max(max_hold, 1) - 1
    if end_idx <= 60:
        return []

    if not factors and legacy_params:
        if legacy_params.get("vcp_only_signal"):
            candidates = vcp_breakout_indices(
                price_df,
                start_idx=220,
                end_idx=end_idx,
                index_df=legacy_params.get("_index_df"),
            )
            return [
                i
                for i in candidates
                if not (
                    overrides.get(str(regime_series.iloc[i]), {}).get("no_entry")
                    or overrides.get(str(regime_series.iloc[i]), {}).get("stop_entry")
                )
            ]
        if legacy_params.get("bb_only_signal"):
            candidates = bb_trend_indices(
                price_df,
                start_idx=40,
                end_idx=end_idx,
                min_turnover=float(legacy_params.get("bb_min_turnover", 30_000_000.0)),
            )
            return [
                i
                for i in candidates
                if not (
                    overrides.get(str(regime_series.iloc[i]), {}).get("no_entry")
                    or overrides.get(str(regime_series.iloc[i]), {}).get("stop_entry")
                )
            ]

    out: list[int] = []
    for i in range(60, end_idx):
        reg = str(regime_series.iloc[i])
        ov = overrides.get(reg) or {}
        if ov.get("no_entry") or ov.get("stop_entry"):
            continue
        min_score = float(ov.get("min_score", base_min))
        if factors:
            score = _weighted_factor_score(price_df.iloc[i], factors)
        else:
            score = float(tech_score_at(price_df.iloc[i], legacy_params)["score"])
        if score is None:
            continue
        if score >= min_score:
            out.append(i)
    return out


def _settle_one(
    price_df: pd.DataFrame,
    regime_series: pd.Series,
    i: int,
    hold: int,
    exit_cfg: dict,
    overrides: dict,
    costs: dict,
    ma20_arr=None,
) -> tuple[dict, int] | None:
    """結算單筆訊號（訊號日=i，進場=i+1 開盤，結算=i+2..i+1+hold）。回傳 (trade, exit_iloc)。"""
    n = len(price_df)
    if i + 1 >= n:
        return None
    entry_row = price_df.iloc[i + 1]
    entry = entry_row.get("open")
    if entry is None or pd.isna(entry) or float(entry) <= 0:
        return None
    if not bool(entry_row.get("is_tradable", True)):
        return None
    entry_px = float(entry)

    # 依 C8 / §8.3：進場日所屬大盤環境（來自訊號日已知對齊序列）
    reg = str(regime_series.iloc[i + 1])
    ov = overrides.get(reg) or {}
    target = float(ov.get("target_return", exit_cfg.get("target_return", 0.10)))
    stop = float(ov.get("stop_loss", exit_cfg.get("stop_loss", 0.08)))
    trail = ov.get("trailing", exit_cfg.get("trailing"))
    exit_mode = str(exit_cfg.get("exit_mode", "fixed")).strip().lower()

    hi_target = entry_px * (1.0 + target)
    lo_stop = entry_px * (1.0 - stop)
    peak = entry_px
    exit_px = exit_reason = exit_date = None
    exit_iloc = i + 1
    below_streak = 0

    ideal_last = i + 1 + hold
    last = min(ideal_last, n - 1)
    last_tradable_row = None
    last_tradable_idx = i + 1

    for j in range(i + 2, last + 1):
        row = price_df.iloc[j]
        if not bool(row.get("is_tradable", True)):
            continue
        last_tradable_row = row
        last_tradable_idx = j
        hi = float(row["high"])
        lo = float(row["low"])
        cl = float(row["close"])

        # 1. 同日優先看停損（保守假設）
        if lo <= lo_stop:
            exit_px, exit_reason, exit_date, exit_iloc = lo_stop, "stop", row["date"], j
            break

        # 2. ma20_3d 趨勢追蹤出場
        if exit_mode == "ma20_3d" and ma20_arr is not None:
            ma20_val = ma20_arr[j]
            if pd.notna(ma20_val) and cl < float(ma20_val):
                below_streak += 1
                if below_streak >= 3:
                    exit_px, exit_reason, exit_date, exit_iloc = cl, "ma20_3d", row["date"], j
                    break
            else:
                below_streak = 0

        # 3. 移動停利（僅在獲利過後啟動）
        if trail is not None:
            peak = max(peak, hi)
            trail_stop = peak * (1.0 - float(trail))
            if lo <= trail_stop and peak > entry_px:
                exit_px, exit_reason, exit_date, exit_iloc = trail_stop, "trailing", row["date"], j
                break

        # 4. 固定停利
        if hi >= hi_target:
            exit_px, exit_reason, exit_date, exit_iloc = hi_target, "target", row["date"], j
            break

    if exit_px is None:
        if last_tradable_row is None:
            return None
        exit_px = float(last_tradable_row["close"])
        exit_reason = "delisted_or_end" if last < ideal_last else "expire"
        exit_date = last_tradable_row["date"]
        exit_iloc = last_tradable_idx

    if exit_px is None or pd.isna(exit_px):
        return None

    gross = exit_px / entry_px - 1.0
    net = apply_costs(entry_px, exit_px, costs)
    actual_hold = max(1, exit_iloc - (i + 1))

    trade = {
        "signal_date": str(pd.Timestamp(price_df.iloc[i]["date"]).date()),
        "entry_date": str(pd.Timestamp(entry_row["date"]).date()),
        "entry": round(entry_px, 2),
        "exit_date": str(pd.Timestamp(exit_date).date()),
        "exit": round(float(exit_px), 2),
        "exit_reason": exit_reason,
        "regime": reg,
        "gross_return": round(float(gross), 4),
        "net_return": round(float(net), 4),
        "hold_days": actual_hold,
    }
    return trade, exit_iloc


def _run_hold(
    price_df: pd.DataFrame,
    regime_series: pd.Series,
    signals: list[int],
    hold: int,
    exit_cfg: dict,
    overrides: dict,
    costs: dict,
    ma20_arr,
) -> list[dict]:
    trades: list[dict] = []
    prev_exit_iloc = -1
    for i in signals:
        # 單檔同時只持一張：不重複進場
        if i + 1 <= prev_exit_iloc:
            continue
        settled = _settle_one(
            price_df, regime_series, i, hold, exit_cfg, overrides, costs, ma20_arr=ma20_arr
        )
        if settled is None:
            continue
        trade, exit_iloc = settled
        trades.append(trade)
        prev_exit_iloc = exit_iloc
    return trades


def backtest_v2(
    strategy_def: dict,
    price_df: pd.DataFrame,
    regime_series: pd.Series,
    costs: dict | None = None,
    hold_variants: list[int] | None = None,
    include_trades: bool = True,
) -> dict:
    """V3.4 確定性分市況回測引擎（不發網路請求）。"""
    effective_costs = {**COSTS, **(costs or {})}
    exit_cfg = strategy_def.get("exit") or {}
    overrides = strategy_def.get("regime_overrides") or {}
    bt_cfg = strategy_def.get("backtest") or {}
    base_hold = max(1, int(exit_cfg.get("hold_days", 20)))
    variants = hold_variants or [base_hold]
    max_hold = max(variants)

    empty_bucket = aggregate_trades([])
    empty_res = {
        "overall": dict(empty_bucket),
        "by_regime": {r: dict(empty_bucket) for r in ("bull", "range", "bear")},
        "oos": None,
        "trades": [],
        "meta": {
            "costs": effective_costs,
            "engine": "v2",
            "universe_note": price_df.attrs.get("universe_note", "") if price_df is not None else "",
        },
    }

    if price_df is None or len(price_df) < 60 + max_hold + 2:
        return empty_res

    if len(regime_series) != len(price_df):
        raise AssertionError(
            f"regime_series length ({len(regime_series)}) != price_df length ({len(price_df)})"
        )

    ma20_arr = (
        price_df["ma20"].values
        if "ma20" in price_df.columns
        else pd.to_numeric(price_df["close"], errors="coerce").rolling(20).mean().values
    )

    signals = _signal_days(strategy_def, price_df, regime_series, max_hold=base_hold)
    main_trades = _run_hold(
        price_df, regime_series, signals, base_hold, exit_cfg, overrides, effective_costs, ma20_arr
    )

    oos_ratio = float(bt_cfg.get("oos_split", 0.30))
    result: dict = {
        "overall": aggregate_trades(main_trades),
        "by_regime": {
            r: aggregate_trades([t for t in main_trades if t["regime"] == r])
            for r in ("bull", "range", "bear")
        },
        "oos": oos_split(main_trades, oos_ratio=oos_ratio),
        "meta": {
            "costs": effective_costs,
            "engine": "v2",
            "universe_note": price_df.attrs.get("universe_note", ""),
        },
    }

    if len(variants) > 1:
        result["hold_period_variants"] = {}
        for h in variants:
            h_sigs = _signal_days(strategy_def, price_df, regime_series, max_hold=h)
            h_trades = _run_hold(
                price_df, regime_series, h_sigs, h, exit_cfg, overrides, effective_costs, ma20_arr
            )
            result["hold_period_variants"][str(h)] = aggregate_trades(h_trades)

    if include_trades:
        result["trades"] = main_trades
    return result


def aggregate_portfolio(single_results: list[dict], oos_ratio: float = 0.30) -> dict:
    """C6 契約：將多檔個股 backtest_v2 結果的 trades 彙總成投組級統計。"""
    all_trades: list[dict] = []
    for res in single_results:
        all_trades.extend(res.get("trades") or [])
    all_trades.sort(key=lambda t: (t.get("entry_date", ""), t.get("signal_date", "")))

    return {
        "overall": aggregate_trades(all_trades),
        "by_regime": {
            r: aggregate_trades([t for t in all_trades if t["regime"] == r])
            for r in ("bull", "range", "bear")
        },
        "oos": oos_split(all_trades, oos_ratio=oos_ratio),
        "meta": {
            "engine": "v2",
            "allocation": "equal_weight_single_position_per_stock",
            "stock_count": len(single_results),
        },
    }
