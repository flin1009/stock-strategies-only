"""將 GitHub Actions 選股結果、快照與策略同步回 Cloudflare Worker。

僅在設定了 CF_WORKER_URL 與 CI_INGEST_SECRET 時啟用；未設定時直接略過，不影響既有流程。
"""

from __future__ import annotations

import math
import os
from datetime import datetime, timezone
from typing import Any, Optional

import requests


def _json_safe(obj: Any) -> Any:
    """把 NaN / Inf / numpy 標量等轉成標準 JSON 相容值。"""
    if obj is None or isinstance(obj, (bool, str, int)):
        return obj
    if isinstance(obj, float):
        return None if (math.isnan(obj) or math.isinf(obj)) else obj
    if hasattr(obj, "item"):
        return _json_safe(obj.item())
    if isinstance(obj, dict):
        return {str(k): _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_json_safe(v) for v in obj]
    return str(obj)


def is_cloudflare_configured() -> bool:
    return bool(
        os.environ.get("CF_WORKER_URL", "").strip()
        and os.environ.get("CI_INGEST_SECRET", "").strip()
    )


def _headers() -> dict[str, str]:
    secret = os.environ["CI_INGEST_SECRET"].strip()
    return {
        "Authorization": f"Bearer {secret}",
        "Content-Type": "application/json",
    }


def _base_url() -> str:
    return os.environ["CF_WORKER_URL"].strip().rstrip("/")


def fetch_strategy_from_cloudflare(strategy_id: str, timeout: int = 15) -> Optional[dict]:
    """向 Cloudflare Worker 取得策略 JSON（支援在 Web UI 新建的策略）。"""
    if not is_cloudflare_configured():
        return None
    url = f"{_base_url()}/api/ingest/strategy/{strategy_id}"
    resp = requests.get(url, headers=_headers(), timeout=timeout)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.json()


def fetch_auto_strategies_from_cloudflare(timeout: int = 15) -> list[dict]:
    """向 Cloudflare Worker 取得已勾選每日自動同步（auto_sync=1）的策略清單。"""
    if not is_cloudflare_configured():
        return []
    url = f"{_base_url()}/api/ingest/auto-strategies"
    resp = requests.get(url, headers=_headers(), timeout=timeout)
    resp.raise_for_status()
    return list(resp.json().get("strategies", []))


def build_summary(results: list[dict]) -> dict[str, int]:
    return {
        "total": len(results),
        "buy": sum(1 for r in results if r.get("action") == "BUY"),
        "watch": sum(1 for r in results if r.get("action") == "WATCH"),
        "skip": sum(1 for r in results if r.get("action") == "SKIP"),
        "error": sum(1 for r in results if r.get("action") == "ERROR"),
    }


def _infer_data_date(results: Optional[list[dict]]) -> Optional[str]:
    if not results:
        return None
    dates = [str(r["data_date"])[:10] for r in results if r.get("data_date")]
    return max(dates) if dates else None


def publish_run_to_cloudflare(
    *,
    run_id: str,
    status: str = "completed",
    trigger_source: str = "schedule",
    strategy: Optional[dict] = None,
    market: Optional[dict] = None,
    night: Optional[dict] = None,
    night_note: Optional[str] = None,
    watchlist: Optional[list[dict]] = None,
    downgraded: int = 0,
    results: Optional[list[dict]] = None,
    data_date: Optional[str] = None,
    error: Optional[str] = None,
    timeout: int = 30,
) -> bool:
    """回報選股任務狀態與結果給 Cloudflare Worker。未設定環境變數則回傳 False。"""
    if not is_cloudflare_configured():
        return False

    payload: dict[str, Any] = {
        "run_id": run_id,
        "status": status,
        "trigger_source": trigger_source,
        "downgraded": downgraded,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }
    if strategy:
        payload["strategy"] = {
            "id": strategy.get("id", "default"),
            "name": strategy.get("name", strategy.get("id", "default")),
        }
    if market is not None:
        payload["market"] = market
    if night is not None:
        payload["night"] = night
    if night_note is not None:
        payload["night_note"] = night_note
    if watchlist is not None:
        payload["watchlist"] = watchlist
    if results is not None:
        payload["results"] = results
        payload["summary"] = build_summary(results)
    resolved_date = data_date or _infer_data_date(results)
    if resolved_date:
        payload["data_date"] = resolved_date
    if error is not None:
        payload["error"] = error

    url = f"{_base_url()}/api/ingest/run"
    resp = requests.post(url, json=_json_safe(payload), headers=_headers(), timeout=timeout)
    resp.raise_for_status()
    return True


def publish_snapshot_to_cloudflare(
    key: str,
    data: Any,
    timeout: int = 20,
) -> bool:
    """同步快照資料（premarket / chips_streak / performance / watchlist）到 D1。"""
    if not is_cloudflare_configured():
        return False
    url = f"{_base_url()}/api/ingest/snapshot"
    resp = requests.post(
        url,
        json=_json_safe({"key": key, "data": data}),
        headers=_headers(),
        timeout=timeout,
    )
    resp.raise_for_status()
    return True


def sync_additional_strategies_to_cloudflare(
    *,
    watchlist: list[dict],
    default_market: dict,
    night: Optional[dict] = None,
    night_note: Optional[str] = None,
    skip_ids: tuple[str, ...] = ("default",),
) -> list[str]:
    """在每日排程跑完 default 後，利用已熱快取計算其餘內建與自訂自動同步策略並上傳 Cloudflare。

    回傳成功同步的策略 ID 列表；未設定 Cloudflare 環境變數時直接回傳空列表。
    """
    if not is_cloudflare_configured():
        return []

    from . import loader
    from .evaluate import evaluate
    from .market import apply_market_filter, get_market_state
    from .night_session import apply_night_filter

    by_id: dict[str, dict] = {}
    for s in loader.list_strategies():
        sid = s.get("id", "")
        if sid and sid not in skip_ids and s.get("source") == "default":
            by_id[sid] = s

    try:
        for s in fetch_auto_strategies_from_cloudflare():
            sid = s.get("id", "")
            if sid and sid not in skip_ids:
                by_id[sid] = s
    except Exception as exc:
        print(f"⚠️ 取得雲端自動同步策略清單失敗（改用內建策略）: {exc}")

    synced: list[str] = []
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    order = {"BUY": 0, "WATCH": 1, "SKIP": 2, "ERROR": 3}

    for sid_strat, strategy in by_id.items():
        try:
            params = strategy.get("params") or {}
            market_filter_on = params.get("market_filter_enabled", True)
            ma_period = int(params.get("market_filter_ma_period", 20))
            if not market_filter_on:
                st_market = {"bullish": True, "close": None, "ma20": None, "note": "已關閉大盤濾鏡"}
            elif ma_period == 20:
                st_market = default_market
            else:
                st_market = get_market_state(ma_period)

            results = []
            for row in watchlist:
                r = evaluate(str(row["stock_id"]), row.get("name", ""), strategy=strategy)
                if r:
                    results.append(r)

            downgraded = apply_market_filter(results, st_market) if market_filter_on else 0
            night_downgraded = apply_night_filter(results, night) if night else 0
            results.sort(key=lambda x: (order.get(x.get("action"), 4), -x.get("signal_score", 0)))

            publish_run_to_cloudflare(
                run_id=f"daily-{sid_strat}-{stamp}",
                status="completed",
                trigger_source="schedule",
                strategy=strategy,
                market=st_market,
                night=night,
                night_note=night_note,
                watchlist=watchlist,
                downgraded=downgraded + night_downgraded,
                results=results,
            )
            synced.append(sid_strat)
        except Exception as exc:
            print(f"⚠️ 預跑策略 {sid_strat} 失敗（略過）: {exc}")

    return synced
