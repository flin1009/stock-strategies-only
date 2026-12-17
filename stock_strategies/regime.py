"""大盤 Regime 分類器（C8 唯一真相）。

將加權指數日 K 分類為三態：bull（多頭）/ range（盤整）/ bear（空頭），
僅使用歷史 rolling 指標，無 look-ahead bias。
"""

from __future__ import annotations

import pandas as pd

from .config import REGIME_PARAMS
from .datasources import get_index_history


def regime_classify(
    taiex_df: pd.DataFrame,
    ma_fast: int = REGIME_PARAMS["ma_fast"],
    ma_slow: int = REGIME_PARAMS["ma_slow"],
    slope_win: int = REGIME_PARAMS["slope_win"],
    vol_win: int = REGIME_PARAMS["vol_win"],
    slope_eps: float = REGIME_PARAMS["slope_eps"],
) -> pd.Series:
    """依加權指數日收盤計算每日 regime 標籤（bull / range / bear）。"""
    if taiex_df is None or taiex_df.empty or "close" not in taiex_df.columns:
        return pd.Series([], dtype=object)

    df = taiex_df.sort_values("date").reset_index(drop=True).copy() if "date" in taiex_df.columns else taiex_df.reset_index(drop=True).copy()
    c = pd.to_numeric(df["close"], errors="coerce")
    ma_f = c.rolling(ma_fast).mean()
    ma_s = c.rolling(ma_slow).mean()
    slope = ma_f / ma_f.shift(slope_win) - 1.0

    # 輔助保留：年化波動率（供未來延伸使用）
    _ = c.pct_change().rolling(vol_win).std() * (252 ** 0.5)

    out = pd.Series("range", index=df.index, dtype=object)
    bull = (c > ma_s) & (slope > slope_eps) & ma_f.notna() & ma_s.notna()
    bear = (c < ma_s) & (slope < -slope_eps) & ma_f.notna() & ma_s.notna()
    out[bull] = "bull"
    out[bear] = "bear"

    warmup = ma_s.isna() | slope.isna()
    out[warmup] = "range"
    return out


def get_regime_series_for(price_df: pd.DataFrame, taiex_df: pd.DataFrame) -> pd.Series:
    """將大盤 regime 依日期 as-of（ffill）對齊到個股 price_df 的 index。"""
    if price_df is None or price_df.empty:
        return pd.Series([], dtype=object)
    if (
        taiex_df is None
        or taiex_df.empty
        or "date" not in taiex_df.columns
        or "date" not in price_df.columns
    ):
        return pd.Series("range", index=price_df.index, dtype=object)

    ordered_taiex = taiex_df.sort_values("date").reset_index(drop=True)
    reg = regime_classify(ordered_taiex)
    reg.index = pd.to_datetime(ordered_taiex["date"]).values
    reg = reg[~reg.index.duplicated(keep="last")]

    target_dates = pd.to_datetime(price_df["date"])
    aligned = reg.reindex(target_dates, method="ffill")
    aligned.index = price_df.index
    return aligned.fillna("range")


def get_regime_today(taiex_df: pd.DataFrame | None = None) -> str:
    """取得最新一個交易日的大盤 regime（C8 薄包裝）。"""
    df = taiex_df if taiex_df is not None else get_index_history("TAIEX")
    if df is None or df.empty:
        return "range"
    reg = regime_classify(df)
    return str(reg.iloc[-1]) if len(reg) else "range"
