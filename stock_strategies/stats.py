"""回測統計、風險指標（Sharpe / Sortino / MDD / CAGR）、OOS 驗證與顯著性標註。"""

from __future__ import annotations

import math
from typing import Optional

import numpy as np
import pandas as pd


def significance_label(samples: int) -> str:
    if samples >= 30:
        return "OK"
    if samples >= 10:
        return "WEAK"
    return "INSUFFICIENT"


def wilson_ci(
    wins: int, n: int, z: float = 1.96
) -> tuple[Optional[float], Optional[float]]:
    if n <= 0:
        return (None, None)
    p = wins / n
    d = 1.0 + (z * z) / n
    c = p + (z * z) / (2.0 * n)
    m = z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * n)) / n)
    lo = max(0.0, (c - m) / d)
    hi = min(1.0, (c + m) / d)
    return (round(lo, 4), round(hi, 4))


def max_drawdown(equity: list[float]) -> float:
    if not equity:
        return 0.0
    peak = -math.inf
    mdd = 0.0
    for val in equity:
        peak = max(peak, val)
        if peak > 0:
            mdd = min(mdd, val / peak - 1.0)
    return round(float(mdd), 4)


def aggregate_trades(trades: list[dict]) -> dict:
    """將一組交易明細彙總成完整績效統計（全數基於 net_return）。"""
    n = len(trades)
    sig = significance_label(n)
    if n == 0:
        return {
            "winrate": None,
            "avg_return": None,
            "cagr": None,
            "max_drawdown": None,
            "sharpe": None,
            "sortino": None,
            "samples": 0,
            "profit_factor": None,
            "significance": sig,
            "winrate_ci": (None, None),
        }

    ordered = sorted(trades, key=lambda t: (t.get("entry_date", ""), t.get("signal_date", "")))
    rets = [float(t["net_return"]) for t in ordered]
    holds = [max(1, int(t.get("hold_days", 1))) for t in ordered]
    wins = sum(1 for r in rets if r > 0)

    winrate = round(wins / n, 4)
    avg_return = round(float(np.mean(rets)), 4)

    gross_profit = sum(r for r in rets if r > 0)
    gross_loss = abs(sum(r for r in rets if r < 0))
    profit_factor = round(gross_profit / gross_loss, 3) if gross_loss > 0 else None

    daily_equiv = [r / h for r, h in zip(rets, holds)]
    mu_d = float(np.mean(rets)) / float(np.mean(holds))
    sigma_d = float(np.std(daily_equiv, ddof=1)) if n > 1 else 0.0
    sharpe = round((mu_d / sigma_d) * math.sqrt(252.0), 3) if sigma_d > 0 else None

    downside = [d for d in daily_equiv if d < 0]
    if len(downside) > 1:
        sigma_down = float(np.std(downside, ddof=1))
        sortino = round((mu_d / sigma_down) * math.sqrt(252.0), 3) if sigma_down > 0 else None
    else:
        sortino = None

    equity_curve: list[float] = []
    eq = 1.0
    for r in rets:
        eq *= 1.0 + r
        equity_curve.append(eq)
    mdd = max_drawdown(equity_curve)

    cagr: Optional[float] = None
    try:
        first_dt = pd.Timestamp(ordered[0]["entry_date"])
        last_dt = pd.Timestamp(ordered[-1]["exit_date"])
        years = (last_dt - first_dt).days / 365.25
        if years >= 0.5 and eq > 0:
            cagr = round(eq ** (1.0 / years) - 1.0, 4)
    except Exception:
        cagr = None

    return {
        "winrate": winrate,
        "avg_return": avg_return,
        "cagr": cagr,
        "max_drawdown": mdd,
        "sharpe": sharpe,
        "sortino": sortino,
        "samples": n,
        "profit_factor": profit_factor,
        "significance": sig,
        "winrate_ci": wilson_ci(wins, n),
    }


def oos_split(trades: list[dict], oos_ratio: float = 0.30) -> dict:
    """按訊號日時間切分 In-Sample / Out-of-Sample 并評估過擬合退化。"""
    if len(trades) < 20:
        return {
            "in_sample": aggregate_trades(trades),
            "out_sample": None,
            "degradation": {"winrate_drop": None, "sharpe_drop": None, "verdict": "INSUFFICIENT"},
        }

    ordered = sorted(trades, key=lambda t: t["signal_date"])
    cut = int(len(ordered) * (1.0 - float(oos_ratio)))
    is_trades = ordered[:cut]
    oos_trades = ordered[cut:]

    is_agg = aggregate_trades(is_trades)
    oos_agg = aggregate_trades(oos_trades)

    if len(oos_trades) < 20 or is_agg["winrate"] is None or oos_agg["winrate"] is None:
        return {
            "in_sample": is_agg,
            "out_sample": oos_agg,
            "degradation": {"winrate_drop": None, "sharpe_drop": None, "verdict": "INSUFFICIENT"},
        }

    winrate_drop = round(is_agg["winrate"] - oos_agg["winrate"], 4)
    sharpe_drop = (
        round(is_agg["sharpe"] - oos_agg["sharpe"], 3)
        if is_agg["sharpe"] is not None and oos_agg["sharpe"] is not None
        else None
    )

    if winrate_drop > 0.15 or (sharpe_drop is not None and sharpe_drop > 0.6):
        verdict = "OVERFIT"
    elif winrate_drop <= 0.08 and oos_agg["winrate"] > 0.5:
        verdict = "ROBUST"
    else:
        verdict = "NEUTRAL"

    return {
        "in_sample": is_agg,
        "out_sample": oos_agg,
        "degradation": {
            "winrate_drop": winrate_drop,
            "sharpe_drop": sharpe_drop,
            "verdict": verdict,
        },
    }
