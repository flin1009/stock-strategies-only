# Cloudflare 0 元免綁卡雲端版部署指南（`*.workers.dev` + D1）

這套架構讓 **Web UI 與輕量 API** 完全跑在 Cloudflare Workers + D1 免費額度（`*.workers.dev`）上，**不需要綁定信用卡、不需要開通 R2、也不需要 Tunnel 連回本機**；重運算（`pandas` / `pyarrow` / FinMind 回測）則由 GitHub Actions 非同步執行（繼續使用免費的 `actions/cache@v4`），並把結果寫回 D1。

## 隱私認證機制（5 分鐘單次連結 + 7 天免重登）

1. Workers Static Assets 開啟 `runWorkerFirst: true`，**未登入時所有頁面與 API 一律回傳 `403` / `401`**，不會暴露前端程式碼或資料。
2. 在 Telegram 對你的 Bot 輸入 `/web`（或 `/dashboard`），Worker 驗證 `chat.id` 後在 D1 建立 **5 分鐘單次有效** token，回傳 `https://<worker>.workers.dev/login?token=...`。
3. 點開 `/login?token=...` 時，瀏覽器會先看到極簡過渡頁並自動 `POST /api/auth/login`（避免 Telegram 預覽爬蟲誤消耗 token）；驗證成功後立刻原子性刪除該 token，寫入 **7 天有效的 HMAC-SHA256 `HttpOnly` Cookie**，並跳轉至 `/`。

---

## 首次部署設定步驟（免綁信用卡）

### 1. 準備 Cloudflare 资源（免費 Workers + D1，免綁卡）

1. 建立 **D1 Database**：名稱 `stock-strategies-db`（500 MB 免費額度，免綁卡）。
2. 在 Cloudflare Dashboard 右上角頭像 → **My Profile** → **API Tokens** → **Create Token**，選 **Edit Cloudflare Workers** 範本，確認包含：
   - **Workers Scripts**：Edit
   - **D1**：Edit
   - **Account Settings**：Read
3. 記下你的 **Account ID** 與 **D1 Database ID**。

### 2. 設定 GitHub Repository Secrets

到 GitHub Repo → **Settings** → **Secrets and variables** → **Actions** → **Secrets**，新增：

| Secret | 用途 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | GitHub Actions 自動部署 Worker |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Account ID |
| `D1_DATABASE_ID` | `stock-strategies-db` 的 Database ID |
| `CF_WORKER_URL` | 部署後的網址，例如 `https://stock-strategies-web.<你的子網域>.workers.dev` |
| `CI_INGEST_SECRET` | 自訂一組隨機長字串，讓 GitHub Actions 安全寫回 Worker |

> （選配）若未來有綁卡並開通 R2，可再額外填入 `R2_ENDPOINT`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`，[daily.yml](../.github/workflows/daily.yml) 與 [web-run.yml](../.github/workflows/web-run.yml) 會自動啟用 `.cache` 同步；未填則繼續使用免費的 GitHub Actions Cache。

### 3. 觸發部署與設定 Worker Secrets

1. 推送程式到 `main`（或在 GitHub Actions 手動跑 **Deploy Web UI to Cloudflare Workers**）。
2. 在 Cloudflare Dashboard → Workers → `stock-strategies-web` → **Settings** → **Variables and Secrets** 新增以下 **Secrets**（或用 `npx wrangler secret put`）：
   - `SESSION_SECRET`：自訂 32+ 字元隨機字串（簽發 7 天 Cookie 用）
   - `TELEGRAM_BOT_TOKEN`：你的 Bot Token
   - `TELEGRAM_CHAT_ID`：你的個人 Chat ID（只有此帳號可用指令）
   - `TELEGRAM_WEBHOOK_SECRET`：自訂隨機字串（驗證 Telegram Webhook 來源）
   - `CI_INGEST_SECRET`：與 GitHub Secret 相同的字串
   - `GITHUB_TOKEN`：有 `Actions: Read and write` 權限的 GitHub Fine-grained PAT（限縮到此 repo 即可），供 `/api/run` 與 `/run` 觸發 `web-run.yml`
   - `GEMINI_API_KEY`：（選填）AI 生策略用

### 4. 註冊 Telegram Bot Webhook

部署完成並設好 Secrets 後，打一次 Telegram `setWebhook`（把 `<...>` 換成你的值）：

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://stock-strategies-web.<你的子網域>.workers.dev/api/telegram/webhook",
    "secret_token": "<TELEGRAM_WEBHOOK_SECRET>"
  }'
```

完成後，在 Telegram 對 Bot 傳送 `/web`，即可收到 5 分鐘單次有效的登入連結！
