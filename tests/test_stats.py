"""V3.4 P3 統計指標、Wilson CI、MDD、OOS 切分測試。"""

from __future__ import annotations

import pytest

from stock_strategies.stats import (
    aggregate_trades,
    max_drawdown,
    oos_split,
    significance_label,
    wilson_ci,
)


def test_wilson_ci_known_values():
    lo, hi = wilson_ci(5, 10)
    assert lo is not None and hi is not None
    assert lo == pytest.approx(0.2366, abs=0.002)
    assert hi == pytest.approx(0.7634, abs=0.002)
    assert wilson_ci(0, 0) == (None, None)


def test_significance_thresholds():
    assert significance_label(9) == "INSUFFICIENT"
    assert significance_label(10) == "WEAK"
    assert significance_label(29) == "WEAK"
    assert significance_label(30) == "OK"


def test_max_drawdown_exact():
    # 1.0 -> 1.2 -> 0.9 -> 1.1 => peak=1.2, trough=0.9 => (0.9/1.2 - 1) = -0.25
    assert max_drawdown([1.0, 1.2, 0.9, 1.1]) == pytest.approx(-0.25, abs=1e-6)
    assert max_drawdown([]) == 0.0


def test_sortino_none_when_no_losses():
    trades = [
        {"signal_date": f"2024-01-{10 + i:02d}", "entry_date": f"2024-01-{11 + i:02d}", "exit_date": f"2024-01-{20 + i:02d}", "net_return": 0.05, "hold_days": 5}
        for i in range(5)
    ]
    agg = aggregate_trades(trades)
    assert agg["winrate"] == 1.0
    assert agg["profit_factor"] is None
    assert agg["sortino"] is None


def test_oos_split_insufficient_and_robust():
    short_trades = [
        {"signal_date": f"2024-01-{i + 1:02d}", "entry_date": f"2024-01-{i + 2:02d}", "exit_date": f"2024-01-{i + 5:02d}", "net_return": 0.03, "hold_days": 5}
        for i in range(19)
    ]
    assert oos_split(short_trades)["degradation"]["verdict"] == "INSUFFICIENT"

    # 100 筆交易，70/30 切分後 IS=70, OOS=30，兩段皆為精確 70% 勝率 -> ROBUST
    dates = [f"2023-{(i // 28) + 1:02d}-{(i % 28) + 1:02d}" for i in range(100)]
    robust_trades = []
    for i, dt in enumerate(dates):
        ret = 0.04 if (i % 10) < 7 else -0.02
        robust_trades.append({
            "signal_date": dt,
            "entry_date": dt,
            "exit_date": dt,
            "net_return": ret,
            "hold_days": 10,
        })
    oos_res = oos_split(robust_trades, oos_ratio=0.30)
    assert oos_res["out_sample"]["samples"] == 30
    assert oos_res["degradation"]["verdict"] == "ROBUST"

    # OOS 勝率明顯下滑（IS 80% -> OOS 30%）-> OVERFIT
    overfit_trades = []
    for i, dt in enumerate(dates):
        if i < 70:
            ret = 0.04 if (i % 10) < 8 else -0.02
        else:
            ret = 0.04 if (i % 10) < 3 else -0.02
        overfit_trades.append({
            "signal_date": dt,
            "entry_date": dt,
            "exit_date": dt,
            "net_return": ret,
            "hold_days": 10,
        })
    assert oos_split(overfit_trades, oos_ratio=0.30)["degradation"]["verdict"] == "OVERFIT"
