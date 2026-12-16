"""將 GitHub Actions 選股結果同步回 Cloudflare Worker (/api/ingest/run)。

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


def build_summary(results: list[dict]) -> dict[str, int]:
    return {
        "total": len(results),
        "buy": sum(1 for r in results if r.get("action") == "BUY"),
        "watch": sum(1 for r in results if r.get("action") == "WATCH"),
        "skip": sum(1 for r in results if r.get("action") == "SKIP"),
        "error": sum(1 for r in results if r.get("action") == "ERROR"),
    }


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
    if error is not None:
        payload["error"] = error

    url = f"{_base_url()}/api/ingest/run"
    resp = requests.post(url, json=_json_safe(payload), headers=_headers(), timeout=timeout)
    resp.raise_for_status()
    return True
