"""全市場三大法人連續買超晚報掃描器

執行時機：每週一至週五 21:43 (待 TWSE 融資融券 21:00-21:30 完全結算，採冷門質數分鐘避開尖峰)
資料來源：證交所 (TWSE) + 櫃買中心 (TPEx) 官方開放資料 (全市場 2,200+ 檔)
功能：全市場掃描連續買超 >= 3 天的標的，比對自選股 (Watchlist)，
     計算連買天數與每日漲幅，寫入 Google Sheet (Chips_Streak) 並發送 Telegram 晚報。

執行: uv run python chips_streak.py
"""

import os
import sys
from datetime import datetime

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

from stock_strategies.sheet import (
    read_watchlist,
    read_latest_signals,
    write_chips_streak,
    write_chips_sell_streak,
)
from stock_strategies.chips_scanner import scan_market_chips_streak
from stock_strategies.notify import send_telegram, format_chips_streak
from stock_strategies.cloud_ingest import publish_snapshot_to_cloudflare


if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


REQUIRED_ENV = [
    "FINMIND_TOKEN",
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "GOOGLE_SHEET_ID",
    "GOOGLE_CREDS_JSON",
]


def main():
    missing = [k for k in REQUIRED_ENV if not os.environ.get(k)]
    if missing:
        print(f"❌ 缺少環境變數: {missing}", file=sys.stderr)
        sys.exit(1)

    print(f"[{datetime.now()}] 讀取 Watchlist 自選名單...")
    try:
        watchlist = read_watchlist()
    except Exception as e:
        print(f"⚠️ 讀取 Watchlist 失敗: {e}", file=sys.stderr)
        watchlist = []

    print(f"  → 自選名單共 {len(watchlist)} 檔啟用中")

    print("啟動證交所/櫃買中心全市場 (2,200+ 檔) 三大法人連買與連賣掃描...")
    matched = scan_market_chips_streak(
        watchlist=watchlist,
        min_streak=3,
        max_market_candidates=60,
        delay_sec=0.03,
    )
    buy_records = matched.get("buy_records", [])
    sell_records = matched.get("sell_records", [])
    trading_days = matched.get("trading_days", [])
    data_source = matched.get("data_source", "exchange")

    if data_source == "unavailable" or len(trading_days) < 3:
        print(
            "❌ 無法取得足夠交易日籌碼資料（TWSE/TPEx 與 FinMind 備援皆不足 3 天），"
            "中止同步以保留既有 Google Sheet 與 Cloudflare 晚報資料。",
            file=sys.stderr,
        )
        sys.exit(1)

    wl_buys = [r for r in buy_records if r.get("is_watchlist")]
    mkt_buys = [r for r in buy_records if not r.get("is_watchlist")]
    wl_sells = [r for r in sell_records if r.get("is_watchlist")]
    mkt_sells = [r for r in sell_records if not r.get("is_watchlist")]

    print(f"  → 掃描完成！多方連買共 {len(buy_records)} 檔，空方連賣共 {len(sell_records)} 檔")
    print(f"    • 多方自選股達標: {len(wl_buys)} 檔 | 全市場精選: {len(mkt_buys)} 檔")
    for r in wl_buys:
        print(
            f"      🟢 ⭐ {r['stock_id']} {r['name']}: 連買 {r['main_streak']} 天 | "
            f"累計買超 {r['streak_total_net_lots']:,} 張 | 累計漲幅 {r['streak_pct']:+.2f}%"
        )
    for r in mkt_buys[:5]:
        print(
            f"      🟢 - {r['stock_id']} {r['name']}: 連買 {r['main_streak']} 天 | "
            f"累計買超 {r['streak_total_net_lots']:,} 張 | 累計漲幅 {r['streak_pct']:+.2f}%"
        )

    print(f"    • 空方自選股警戒: {len(wl_sells)} 檔 | 全市場提款: {len(mkt_sells)} 檔")
    for r in wl_sells:
        print(
            f"      🔴 ⭐ {r['stock_id']} {r['name']}: 連賣 {r['main_streak']} 天 | "
            f"累計賣超 {r['streak_total_net_lots']:,} 張 | 累計跌幅 {r['streak_pct']:+.2f}%"
        )
    for r in mkt_sells[:5]:
        print(
            f"      🔴 - {r['stock_id']} {r['name']}: 連賣 {r['main_streak']} 天 | "
            f"累計賣超 {r['streak_total_net_lots']:,} 張 | 累計跌幅 {r['streak_pct']:+.2f}%"
        )

    print("寫入 Google Sheet (Chips_Streak & Chips_Sell_Streak 分頁)...")
    try:
        write_chips_streak(buy_records)
        write_chips_sell_streak(sell_records)
        print("  → 寫入 Google Sheet 完成")
    except Exception as e:
        print(f"⚠️ 寫入 Google Sheet 失敗: {e}", file=sys.stderr)

    print("發送 Telegram 晚報推播...")
    daily_buys = []
    try:
        signals = read_latest_signals(limit=50)
        if signals:
            latest_day = signals[0].get("date", "")
            daily_buys = [
                s for s in signals
                if s.get("date") == latest_day and str(s.get("action", "")).upper() == "BUY"
            ]
            print(f"  → 讀取今日 ({latest_day}) BUY 訊號共 {len(daily_buys)} 檔進行籌碼覆核")
    except Exception as e:
        print(f"⚠️ 讀取選股訊號失敗 (略過覆核): {e}", file=sys.stderr)

    try:
        msg = format_chips_streak(matched, daily_buys=daily_buys)
        send_telegram(msg)
        print("  → Telegram 推播發送成功")
    except Exception as e:
        print(f"⚠️ 發送 Telegram 失敗: {e}", file=sys.stderr)

    try:
        snapshot = {
            "buy_records": buy_records[:40],
            "sell_records": sell_records[:40],
            "trading_days": trading_days,
            "data_source": data_source,
            "counts": {
                "wl_buy": len(wl_buys),
                "mkt_buy": len(mkt_buys),
                "wl_sell": len(wl_sells),
                "mkt_sell": len(mkt_sells),
            },
        }
        if publish_snapshot_to_cloudflare("chips_streak", snapshot):
            print("☁️ 已同步籌碼連買/賣晚報至 Cloudflare")
    except Exception as e:
        print(f"⚠️ 同步籌碼晚報至 Cloudflare 失敗: {e}", file=sys.stderr)

    print("✅ 全流程完成")


if __name__ == "__main__":
    main()
