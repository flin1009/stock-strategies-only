"""測試 Cloudflare Worker 同步橋接模組與 CI 腳本。"""

from __future__ import annotations

import numpy as np

from scripts.ci_bridge import run_strategy_job
from stock_strategies.cloud_ingest import (
    build_summary,
    fetch_strategy_from_cloudflare,
    is_cloudflare_configured,
    publish_run_to_cloudflare,
    sync_additional_strategies_to_cloudflare,
)


def test_not_configured_skips_requests(monkeypatch, mocker):
    monkeypatch.delenv("CF_WORKER_URL", raising=False)
    monkeypatch.delenv("CI_INGEST_SECRET", raising=False)

    post_mock = mocker.patch("stock_strategies.cloud_ingest.requests.post")
    get_mock = mocker.patch("stock_strategies.cloud_ingest.requests.get")

    assert is_cloudflare_configured() is False
    assert publish_run_to_cloudflare(run_id="r1", results=[]) is False
    assert fetch_strategy_from_cloudflare("default") is None
    post_mock.assert_not_called()
    get_mock.assert_not_called()


def test_publish_sanitizes_nan_and_numpy(monkeypatch, mocker):
    monkeypatch.setenv("CF_WORKER_URL", "https://example.workers.dev/")
    monkeypatch.setenv("CI_INGEST_SECRET", "top-secret")

    resp = mocker.Mock()
    resp.raise_for_status.return_value = None
    post_mock = mocker.patch("stock_strategies.cloud_ingest.requests.post", return_value=resp)

    results = [
        {"stock_id": "2330", "action": "BUY", "signal_score": np.float64(82.5)},
        {"stock_id": "2317", "action": "WATCH", "signal_score": float("nan")},
    ]
    ok = publish_run_to_cloudflare(
        run_id="run-abc",
        strategy={"id": "default", "name": "預設"},
        market={"bullish": True, "close": 23000.0, "ma20": 22500.0, "note": "ok"},
        results=results,
    )

    assert ok is True
    post_mock.assert_called_once()
    call_url = post_mock.call_args.args[0]
    assert call_url == "https://example.workers.dev/api/ingest/run"
    sent = post_mock.call_args.kwargs["json"]
    assert sent["summary"] == {"total": 2, "buy": 1, "watch": 1, "skip": 0, "error": 0}
    assert sent["results"][0]["signal_score"] == 82.5
    assert sent["results"][1]["signal_score"] is None
    assert post_mock.call_args.kwargs["headers"]["Authorization"] == "Bearer top-secret"


def test_fetch_strategy_404_returns_none(monkeypatch, mocker):
    monkeypatch.setenv("CF_WORKER_URL", "https://example.workers.dev")
    monkeypatch.setenv("CI_INGEST_SECRET", "top-secret")

    resp = mocker.Mock(status_code=404)
    mocker.patch("stock_strategies.cloud_ingest.requests.get", return_value=resp)

    assert fetch_strategy_from_cloudflare("missing-id") is None


def test_ci_bridge_run_strategy_job_publishes_results(monkeypatch, mocker):
    monkeypatch.setenv("CF_WORKER_URL", "https://example.workers.dev")
    monkeypatch.setenv("CI_INGEST_SECRET", "top-secret")

    mocker.patch("scripts.ci_bridge.time.sleep")
    mocker.patch(
        "scripts.ci_bridge.fetch_strategy_from_cloudflare",
        return_value={
            "id": "custom-1",
            "name": "測試策略",
            "params": {"market_filter_enabled": True, "market_filter_ma_period": 20},
        },
    )
    mocker.patch(
        "scripts.ci_bridge.read_watchlist",
        return_value=[{"stock_id": "2330", "name": "台積電"}],
    )
    mocker.patch(
        "scripts.ci_bridge.get_market_state",
        return_value={"bullish": True, "close": 23000.0, "ma20": 22500.0, "note": "多頭"},
    )
    mocker.patch(
        "scripts.ci_bridge.evaluate",
        return_value={"stock_id": "2330", "name": "台積電", "action": "BUY", "signal_score": 80},
    )
    mocker.patch("scripts.ci_bridge.apply_market_filter", return_value=0)
    pub_mock = mocker.patch("scripts.ci_bridge.publish_run_to_cloudflare", return_value=True)

    rc = run_strategy_job(strategy_id="custom-1", run_id="run-999", trigger_source="web")

    assert rc == 0
    assert pub_mock.call_count == 2
    assert pub_mock.call_args_list[0].kwargs["status"] == "running"
    assert pub_mock.call_args_list[1].kwargs["status"] == "completed"
    assert pub_mock.call_args_list[1].kwargs["results"][0]["stock_id"] == "2330"


def test_build_summary():
    summary = build_summary([
        {"action": "BUY"},
        {"action": "BUY"},
        {"action": "WATCH"},
        {"action": "SKIP"},
        {"action": "ERROR"},
    ])
    assert summary == {"total": 5, "buy": 2, "watch": 1, "skip": 1, "error": 1}


def test_sync_additional_strategies_skips_default_and_non_builtin(monkeypatch, mocker):
    monkeypatch.setenv("CF_WORKER_URL", "https://example.workers.dev")
    monkeypatch.setenv("CI_INGEST_SECRET", "top-secret")

    mocker.patch(
        "stock_strategies.loader.list_strategies",
        return_value=[
            {"id": "default", "source": "default", "params": {}},
            {"id": "vcp", "name": "VCP", "source": "default", "params": {"market_filter_enabled": True, "market_filter_ma_period": 20}},
            {"id": "custom-1", "name": "Custom", "source": "manual", "params": {}},
        ],
    )
    mocker.patch(
        "stock_strategies.evaluate.evaluate",
        return_value={"stock_id": "2330", "name": "台積電", "action": "BUY", "signal_score": 88},
    )
    mocker.patch("stock_strategies.market.apply_market_filter", return_value=0)
    mocker.patch("stock_strategies.night_session.apply_night_filter", return_value=0)
    pub_mock = mocker.patch("stock_strategies.cloud_ingest.publish_run_to_cloudflare", return_value=True)

    synced = sync_additional_strategies_to_cloudflare(
        watchlist=[{"stock_id": "2330", "name": "台積電"}],
        default_market={"bullish": True, "close": 23000.0, "ma20": 22500.0, "note": "多頭"},
    )

    assert synced == ["vcp"]
    pub_mock.assert_called_once()
    assert pub_mock.call_args.kwargs["strategy"]["id"] == "vcp"
    assert pub_mock.call_args.kwargs["trigger_source"] == "schedule"
