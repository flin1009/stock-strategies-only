# Cloudflare 0 元免綁卡雲端版部署指南（`*.workers.dev` + D1）

這套架構讓 **Web UI 與輕量 API** 完全跑在 Cloudflare Workers + D1 免費額度（`*.workers.dev`）上，**不需要綁定信用卡、不需要開通 R2、也不需要 Tunnel 連回本機**；重運算（`pandas` / `pyarrow` / FinMind 回測）則由 GitHub Actions 非同步執行（繼續使用免費的 `actions/cache@v4`），並把結果寫回 D1。

## 隱私認證機制（5 分鐘單次連結 + 7 天免重登）

1. Workers Static Assets 開啟 `runWorkerFirst: true`，**未登入時所有頁面與 API 一律回傳 `403` / `401`**，不會暴露前端程式碼或資料。
2. 在 Telegram 對你的 Bot 輸入 `/web`（或 `/dashboard`），Worker 驗證 `chat.id` 後在 D1 建立 **5 分鐘單次有效** token，回傳 `https://<worker>.workers.dev/login?token=...`。
3. 點開 `/login?token=...` 時，瀏覽器會先看到極簡過渡頁並自動 `POST /api/auth/login`（避免 Telegram 預覽爬蟲誤消耗 token）；驗證成功後立刻原子性刪除該 token，寫入 **7 天有效的 HMAC-SHA256 `HttpOnly` Cookie**，並跳轉至 `/`。

---

## 首次部署設定步驟（免綁信用卡、全數在 GitHub Secrets 管理）

### 1. 準備 Cloudflare 資源（免費 Workers + D1，免綁卡）

1. 建立 **D1 Database**：名稱 `stock-strategies-db`（500 MB 免費額度，免綁卡）。
2. 在 Cloudflare Dashboard 右上角頭像 → **My Profile** → **API Tokens** → **Create Token**，選 **Edit Cloudflare Workers** 範本，確認包含：
   - **Workers Scripts**：Edit
   - **D1**：Edit
   - **Account Settings**：Read
3. 到 GitHub **Settings → Developer settings → Personal access tokens → Fine-grained tokens** 建一組給 Worker 觸發排程用的 PAT（僅授權此 repo 的 **Actions: Read and write**）。

### 2. 設定 GitHub Repository Secrets

到 GitHub Repo → **Settings** → **Secrets and variables** → **Actions** → **Secrets**，確認有以下項目（`deploy-cloudflare.yml` 會在部署時自動透過 `--secrets-file` 注入 Worker，不用再去 Cloudflare Dashboard 手動一格一格填）：

| GitHub Secret 名稱 | 說明 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API Token |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Account ID |
| `D1_DATABASE_ID` | `stock-strategies-db` 的 Database ID |
| `CF_WORKER_URL` | 部署後的網址，例如 `https://stock-strategies-web.<你的子網域>.workers.dev` |
| `CI_INGEST_SECRET` | 自訂隨機長字串（讓 GitHub Actions 寫回 Worker） |
| `SESSION_SECRET` | 自訂 32+ 字元隨機字串（簽發 7 天 Cookie） |
| `TELEGRAM_WEBHOOK_SECRET` | 自訂隨機英數字字串（只含 `A-Za-z0-9_-`，驗證 Webhook 來源） |
| `CF_GITHUB_TOKEN` | 第 1 步產生的 GitHub Fine-grained PAT（因 GitHub 不允許 secret 名稱用 `GITHUB_` 開頭，故取名 `CF_GITHUB_TOKEN`，部署時會映射為 Worker 的 `GITHUB_TOKEN`） |
| `GEMINI_API_KEY` | （選填）Google AI Studio API Key，Web UI「AI 生策略」使用 |
| `TELEGRAM_BOT_TOKEN` | （既有）Telegram Bot Token |
| `TELEGRAM_CHAT_ID` | （既有）你的個人 Chat ID |

### 3. 觸發自動部署

到 GitHub **Actions → Deploy Web UI to Cloudflare Workers → Run workflow**（或推送至 `main`），等待綠燈部署完成。

### 4. 註冊 Telegram Bot Webhook

部署完成後，在 PowerShell 執行一次 `setWebhook`（把 `<...>` 換成你的值）：

```powershell
$botToken = "<你的TELEGRAM_BOT_TOKEN>"
$webhookSecret = "<你的TELEGRAM_WEBHOOK_SECRET>"

$body = @{
    url = "https://stock-strategies-web.<你的子網域>.workers.dev/api/telegram/webhook"
    secret_token = $webhookSecret
} | ConvertTo-Json

Invoke-RestMethod `
  -Method Post `
  -Uri "https://api.telegram.org/bot$botToken/setWebhook" `
  -ContentType "application/json" `
  -Body $body
```

完成後，在 Telegram 對 Bot 傳送 `/web`，即可收到 5 分鐘單次有效的登入連結！
