"""GitHub Actions / 遠端觸發橋接腳本。

用途：由 Web UI 或 Telegram 觸發 workflow_dispatch 後執行指定策略，
並把結果寫回 Cloudflare Worker (D1 + R2)。

範例：
  uv run python scripts/ci_bridge.py --strategy-id default --run-id run-123
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

from stock_strategies import loader
from stock_strategies.cloud_ingest import (
    fetch_strategy_from_cloudflare,
    publish_run_to_cloudflare,
)
from stock_strategies.evaluate import evaluate
from stock_strategies.market import apply_market_filter, get_market_state
from stock_strategies.notify import format_messages, send_telegram
from stock_strategies.sheet import read_watchlist


def run_strategy_job(
    *,
    strategy_id: str,
    run_id: str,
    trigger_source: str = "web",
    limit: int | None = None,
) -> int:
    publish_run_to_cloudflare(
        run_id=run_id,
        status="running",
        trigger_source=trigger_source,
        strategy={"id": strategy_id, "name": strategy_id},
    )

    try:
        strategy = fetch_strategy_from_cloudflare(strategy_id) or loader.get_strategy(strategy_id)
        if not strategy:
            raise RuntimeError(f"找不到策略 {strategy_id}")

        wl = read_watchlist()
        if limit and limit > 0:
            wl = wl[:limit]

        params = strategy.get("params") or {}
        market_filter_on = params.get("market_filter_enabled", True)
        if market_filter_on:
            market_state = get_market_state(int(params.get("market_filter_ma_period", 20)))
        else:
            market_state = {"bullish": True, "close": None, "ma20": None, "note": "已關閉大盤濾鏡"}

        results = []
        for i, row in enumerate(wl, 1):
            sid = str(row["stock_id"])
            name = row.get("name", "")
            print(f"[{i}/{len(wl)}] {sid} {name}")
            r = evaluate(sid, name, strategy=strategy)
            if r:
                results.append(r)
            time.sleep(0.4)

        downgraded = apply_market_filter(results, market_state) if market_filter_on else 0
        order = {"BUY": 0, "WATCH": 1, "SKIP": 2, "ERROR": 3}
        results.sort(key=lambda x: (order.get(x.get("action"), 4), -x.get("signal_score", 0)))

        publish_run_to_cloudflare(
            run_id=run_id,
            status="completed",
            trigger_source=trigger_source,
            strategy=strategy,
            market=market_state,
            watchlist=wl,
            downgraded=downgraded,
            results=results,
        )

        if trigger_source == "telegram" and os.environ.get("TELEGRAM_BOT_TOKEN") and os.environ.get("TELEGRAM_CHAT_ID"):
            for msg in format_messages(results, wl, market=market_state):
                send_telegram(msg)
                time.sleep(0.4)

        print(f"✅ 雲端策略執行完成: {strategy_id} ({run_id})")
        return 0
    except Exception as exc:
        print(f"❌ 執行失敗: {exc}", file=sys.stderr)
        try:
            publish_run_to_cloudflare(
                run_id=run_id,
                status="failed",
                trigger_source=trigger_source,
                strategy={"id": strategy_id, "name": strategy_id},
                error=str(exc),
            )
        except Exception as pub_exc:
            print(f"⚠️ 回報失敗狀態時發生錯誤: {pub_exc}", file=sys.stderr)
        return 1


def main() -> None:
    parser = argparse.ArgumentParser(description="執行指定選股策略並回傳 Cloudflare Worker")
    parser.add_argument("--strategy-id", required=True)
    parser.add_argument("--run-id", default=f"ci-{int(time.time())}")
    parser.add_argument("--trigger-source", default="web")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    sys.exit(
        run_strategy_job(
            strategy_id=args.strategy_id,
            run_id=args.run_id,
            trigger_source=args.trigger_source,
            limit=args.limit or None,
        )
    )


if __name__ == "__main__":
    main()
