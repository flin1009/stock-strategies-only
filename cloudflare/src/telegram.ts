import { createLoginToken } from "./auth";
import { sha256TimingSafeEqual } from "./crypto";
import { getLatestCompletedRun, mutateWatchlist, queueStrategyRun } from "./runs_api";

type TelegramUpdate = {
  message?: {
    chat?: { id?: number | string };
    text?: string;
  };
};

async function sendTelegramReply(
  botToken: string,
  chatId: string,
  text: string
): Promise<void> {
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    console.error(
      JSON.stringify({
        message: "telegram sendMessage failed",
        status: res.status,
        body: errText.slice(0, 200),
      })
    );
  }
}

export async function handleTelegramWebhook(
  request: Request,
  env: Env
): Promise<Response> {
  if (!env.TELEGRAM_WEBHOOK_SECRET || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return Response.json({ error: "Telegram secrets not configured" }, { status: 500 });
  }

  const headerSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (!(await sha256TimingSafeEqual(headerSecret, env.TELEGRAM_WEBHOOK_SECRET))) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return Response.json({ ok: true });
  }

  const chatId = update.message?.chat?.id !== undefined ? String(update.message.chat.id) : "";
  const rawText = (update.message?.text || "").trim();
  if (!chatId || !rawText) {
    return Response.json({ ok: true });
  }

  if (!(await sha256TimingSafeEqual(chatId, String(env.TELEGRAM_CHAT_ID)))) {
    console.log(JSON.stringify({ message: "ignored unauthorized telegram chat", chatId }));
    return Response.json({ ok: true });
  }

  const [rawCmd, ...args] = rawText.split(/\s+/);
  const cmd = rawCmd.split("@")[0].toLowerCase();
  const origin = new URL(request.url).origin;

  if (cmd === "/web" || cmd === "/dashboard") {
    const token = await createLoginToken(env.DB, chatId);
    const loginUrl = `${origin}/login?token=${encodeURIComponent(token)}`;
    await sendTelegramReply(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      `🔐 專屬 Web UI 登入連結（5 分鐘單次有效，登入後維持 7 天）：\n${loginUrl}`
    );
    return Response.json({ ok: true });
  }

  if (cmd === "/status") {
    const latest = await getLatestCompletedRun(env);
    if (!latest) {
      await sendTelegramReply(env.TELEGRAM_BOT_TOKEN, chatId, "尚無已完成的選股紀錄。");
      return Response.json({ ok: true });
    }
    const summary = latest.row.summary_json
      ? (JSON.parse(latest.row.summary_json) as {
          total?: number;
          buy?: number;
          watch?: number;
          skip?: number;
        })
      : {};
    await sendTelegramReply(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      `📊 最新選股報告 (${latest.row.strategy_name})\n` +
        `時間：${latest.row.completed_at || latest.row.created_at}\n` +
        `掃描 ${summary.total ?? 0} 檔 | BUY ${summary.buy ?? 0} | WATCH ${summary.watch ?? 0} | SKIP ${summary.skip ?? 0}`
    );
    return Response.json({ ok: true });
  }

  if (cmd === "/run") {
    const strategyId = args[0] || "default";
    try {
      const { runId, strategyName } = await queueStrategyRun(env, {
        strategyId,
        triggerSource: "telegram",
      });
      await sendTelegramReply(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        `🚀 已觸發 GitHub Actions 執行「${strategyName}」(${strategyId})\nRun ID: ${runId}\n完成後會自動更新到 Web UI。`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sendTelegramReply(env.TELEGRAM_BOT_TOKEN, chatId, `❌ 觸發失敗：${msg}`);
    }
    return Response.json({ ok: true });
  }

  if (cmd === "/add") {
    const stockId = args[0] || "";
    const name = args[1] || "";
    const category = args[2] || "";
    if (!stockId) {
      await sendTelegramReply(env.TELEGRAM_BOT_TOKEN, chatId, "用法：/add 2330 台積電 [類股]");
      return Response.json({ ok: true });
    }
    try {
      const res = await mutateWatchlist(env, {
        op: "add",
        stockId,
        name,
        category,
        triggerSource: "telegram",
      });
      await sendTelegramReply(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        res.status === "exists"
          ? `ℹ️ ${stockId} 已在追蹤清單中，已同步確保啟用。`
          : `✅ 已加入觀察清單：${stockId} ${name}${category ? ` (${category})` : ""}（背景同步 Google Sheet 中）`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sendTelegramReply(env.TELEGRAM_BOT_TOKEN, chatId, `❌ 加入失敗：${msg}`);
    }
    return Response.json({ ok: true });
  }

  if (cmd === "/del" || cmd === "/remove") {
    const stockId = args[0] || "";
    if (!stockId) {
      await sendTelegramReply(env.TELEGRAM_BOT_TOKEN, chatId, "用法：/del 2330");
      return Response.json({ ok: true });
    }
    try {
      const res = await mutateWatchlist(env, {
        op: "remove",
        stockId,
        triggerSource: "telegram",
      });
      await sendTelegramReply(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        res.status === "not_found"
          ? `ℹ️ 清單中沒有 ${stockId}，已觸發確認 Google Sheet 停用。`
          : `🗑️ 已從觀察清單停用：${stockId}（背景同步 Google Sheet 中）`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sendTelegramReply(env.TELEGRAM_BOT_TOKEN, chatId, `❌ 停用失敗：${msg}`);
    }
    return Response.json({ ok: true });
  }

  await sendTelegramReply(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    "可用指令：\n" +
      "/web — 產生 5 分鐘單次有效的 Web UI 登入連結\n" +
      "/status — 查詢最新一次選股摘要\n" +
      "/run [策略id] — 觸發 GitHub Actions 重跑指定策略\n" +
      "/add <代號> [名稱] — 新增標的到觀察清單\n" +
      "/del <代號> — 從觀察清單停用標的"
  );
  return Response.json({ ok: true });
}
