"""V3.4 P3 backtest_v2 核心引擎測試（合成資料，不打 FinMind）。"""

from __future__ import annotations

import pandas as pd
import pytest

from stock_strategies.backtest import backtest
from stock_strategies.backtest_v2 import aggregate_portfolio, backtest_v2
from stock_strategies.costs import apply_costs
from stock_strategies.indicators import add_indicators


def _make_ohlc(n: int = 120, base: float = 100.0, start: str = "2024-01-02") -> pd.DataFrame:
    dates = pd.bdate_range(start=start, periods=n)
    return pd.DataFrame({
        "date": dates,
        "open": [base] * n,
        "high": [base + 1.0] * n,
        "low": [base - 1.0] * n,
        "close": [base] * n,
        "volume": [1000.0] * n,
        "is_tradable": [True] * n,
    })


def _simple_strat(min_score: float = 80.0, hold: int = 5, target: float = 0.10, stop: float = 0.08, trailing=None):
    return {
        "factors": [{"name": "alpha", "weight": 1.0}],
        "entry": {"min_score": min_score},
        "exit": {"target_return": target, "stop_loss": stop, "hold_days": hold, "trailing": trailing},
        "regime_overrides": {},
    }


def test_entry_timing_and_target_hit():
    df = _make_ohlc(90, base=100.0)
    df["factor__alpha"] = 0.0
    df.loc[65, "factor__alpha"] = 0.9  # 訊號日 65 -> 進場日 66 開盤 100
    df.loc[68, "high"] = 112.0  # 第 i+3 天觸及 +10% 停利價 110

    reg = pd.Series("bull", index=df.index)
    res = backtest_v2(_simple_strat(hold=5, target=0.10, stop=0.08), df, reg)
    assert res["overall"]["samples"] == 1
    t = res["trades"][0]
    assert t["signal_date"] == str(df.loc[65, "date"].date())
    assert t["entry_date"] == str(df.loc[66, "date"].date())
    assert t["entry"] == 100.0
    assert t["exit_reason"] == "target"
    assert t["exit"] == 110.0
    assert t["gross_return"] == pytest.approx(0.10, abs=1e-4)
    assert t["net_return"] == pytest.approx(apply_costs(100.0, 110.0), abs=1e-4)
    assert t["net_return"] < t["gross_return"]


def test_same_day_stop_takes_priority_over_target():
    df = _make_ohlc(90, base=100.0)
    df["factor__alpha"] = 0.0
    df.loc[65, "factor__alpha"] = 0.9
    df.loc[67, "high"] = 115.0
    df.loc[67, "low"] = 90.0  # 同日同時觸停利與停損 -> 保守假設先停損

    reg = pd.Series("range", index=df.index)
    res = backtest_v2(_simple_strat(hold=5, target=0.10, stop=0.08), df, reg)
    t = res["trades"][0]
    assert t["exit_reason"] == "stop"
    assert t["exit"] == 92.0


def test_trailing_stop_activates_only_after_profit():
    df = _make_ohlc(90, base=100.0)
    df["factor__alpha"] = 0.0
    df.loc[65, "factor__alpha"] = 0.9
    df.loc[67, "high"] = 112.0  # peak 拉高到 112 -> trailing_stop = 112 * 0.95 = 106.4
    df.loc[68, "low"] = 105.0   # 回落破 106.4 -> trailing 出場

    reg = pd.Series("bull", index=df.index)
    res = backtest_v2(_simple_strat(hold=10, target=0.25, stop=0.08, trailing=0.05), df, reg)
    t = res["trades"][0]
    assert t["exit_reason"] == "trailing"
    assert t["exit"] == pytest.approx(106.4, abs=0.05)


def test_expire_settlement_and_non_overlapping_positions():
    df = _make_ohlc(95, base=100.0)
    df["factor__alpha"] = 0.0
    df.loc[65, "factor__alpha"] = 0.9
    df.loc[67, "factor__alpha"] = 0.9  # 在第 1 筆持有期內 -> 必須被過濾
    df.loc[71, "close"] = 103.0

    reg = pd.Series("range", index=df.index)
    res = backtest_v2(_simple_strat(hold=5), df, reg)
    assert res["overall"]["samples"] == 1
    assert res["trades"][0]["exit_reason"] == "expire"
    assert res["trades"][0]["exit"] == 103.0


def test_untradable_day_is_skipped():
    df = _make_ohlc(90, base=100.0)
    df["factor__alpha"] = 0.0
    df.loc[65, "factor__alpha"] = 0.9
    df.loc[67, "is_tradable"] = False
    df.loc[67, "low"] = 50.0  # 停牌日不可觸發停損

    reg = pd.Series("range", index=df.index)
    res = backtest_v2(_simple_strat(hold=5), df, reg)
    assert res["trades"][0]["exit_reason"] == "expire"


def test_regime_bucketing_and_no_entry_override():
    df = _make_ohlc(100, base=100.0)
    df["factor__alpha"] = 0.0
    df.loc[65, "factor__alpha"] = 0.9  # bull
    df.loc[80, "factor__alpha"] = 0.9  # bear -> no_entry 阻擋

    reg = pd.Series("bull", index=df.index)
    reg.iloc[75:] = "bear"
    strat = _simple_strat(hold=5)
    strat["regime_overrides"] = {"bear": {"no_entry": True}}

    res = backtest_v2(strat, df, reg)
    assert res["overall"]["samples"] == 1
    assert res["by_regime"]["bull"]["samples"] == 1
    assert res["by_regime"]["bear"]["samples"] == 0


def test_empty_or_short_df_returns_insufficient_without_raising():
    df = _make_ohlc(30)
    reg = pd.Series("range", index=df.index)
    res = backtest_v2(_simple_strat(), df, reg)
    assert res["overall"]["samples"] == 0
    assert res["overall"]["significance"] == "INSUFFICIENT"


def test_legacy_backtest_compatibility_and_portfolio_aggregation():
    df = add_indicators(_make_ohlc(120, base=100.0))
    out = backtest(df, {"min_tech_score_for_signal": 50})
    assert set(out.keys()) >= {"winrate", "samples"}

    # aggregate_portfolio 合併兩檔明細
    r1 = {"trades": [{"signal_date": "2024-02-01", "entry_date": "2024-02-02", "exit_date": "2024-02-10", "net_return": 0.05, "hold_days": 5, "regime": "bull"}]}
    r2 = {"trades": [{"signal_date": "2024-02-03", "entry_date": "2024-02-04", "exit_date": "2024-02-12", "net_return": -0.02, "hold_days": 5, "regime": "bear"}]}
    port = aggregate_portfolio([r1, r2])
    assert port["overall"]["samples"] == 2
    assert port["by_regime"]["bull"]["samples"] == 1
    assert port["by_regime"]["bear"]["samples"] == 1
    assert port["meta"]["allocation"] == "equal_weight_single_position_per_stock"
