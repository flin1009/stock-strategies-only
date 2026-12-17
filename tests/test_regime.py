"""V3.4 P3 大盤 Regime 分類測試（合成資料，不打 FinMind）。"""

from __future__ import annotations

import math

import pandas as pd

from stock_strategies.regime import get_regime_series_for, get_regime_today, regime_classify


def _make_taiex(closes: list[float], start: str = "2024-01-02") -> pd.DataFrame:
    dates = pd.bdate_range(start=start, periods=len(closes))
    return pd.DataFrame({
        "date": dates,
        "open": closes,
        "high": [c * 1.01 for c in closes],
        "low": [c * 0.99 for c in closes],
        "close": closes,
    })


def test_linear_uptrend_is_bull_after_warmup():
    closes = [15000.0 * (1.003 ** i) for i in range(140)]
    df = _make_taiex(closes)
    reg = regime_classify(df)

    assert len(reg) == len(df)
    assert not reg.isna().any()
    assert (reg.iloc[:59] == "range").all()
    assert (reg.iloc[80:] == "bull").all()


def test_linear_downtrend_is_bear_after_warmup():
    closes = [20000.0 * (0.997 ** i) for i in range(140)]
    df = _make_taiex(closes)
    reg = regime_classify(df)

    assert (reg.iloc[:59] == "range").all()
    assert (reg.iloc[80:] == "bear").all()


def test_sideways_sine_wave_mostly_range():
    closes = [18000.0 + 150.0 * math.sin(i / 4.0) for i in range(160)]
    df = _make_taiex(closes)
    reg = regime_classify(df)

    assert (reg == "range").sum() > 100


def test_no_lookahead_when_tail_changes():
    closes = [15000.0 * (1.003 ** i) for i in range(130)]
    df1 = _make_taiex(closes)
    df2 = df1.copy()
    df2.loc[110:, "close"] = 9000.0

    r1 = regime_classify(df1)
    r2 = regime_classify(df2)
    assert (r1.iloc[:110] == r2.iloc[:110]).all()


def test_get_regime_series_for_aligns_asof():
    taiex = _make_taiex([15000.0 * (1.003 ** i) for i in range(120)])
    stock = pd.DataFrame({
        "date": taiex["date"].iloc[10::2].reset_index(drop=True),
        "close": [100.0] * 55,
    })
    aligned = get_regime_series_for(stock, taiex)
    assert len(aligned) == len(stock)
    assert aligned.index.equals(stock.index)
    assert aligned.iloc[-1] == "bull"
    assert get_regime_today(taiex) == "bull"
