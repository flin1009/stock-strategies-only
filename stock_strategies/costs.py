"""台股交易成本與滑價模型。"""

from __future__ import annotations

from .config import COSTS


def apply_costs(entry_px: float, exit_px: float, costs: dict | None = None) -> float:
    """計算扣除進出場滑價、手續費與賣出證交稅後的淨報酬率。"""
    c = {**COSTS, **(costs or {})}
    fee = float(c["fee_rate"]) * float(c["fee_discount"])
    slippage = float(c["slippage"])
    tax = float(c["tax_rate"])

    buy_px = float(entry_px) * (1.0 + slippage)
    buy_cost = buy_px * (1.0 + fee)
    if buy_cost <= 0:
        return 0.0

    sell_px = float(exit_px) * (1.0 - slippage)
    sell_recv = sell_px * (1.0 - fee - tax)
    return sell_recv / buy_cost - 1.0
