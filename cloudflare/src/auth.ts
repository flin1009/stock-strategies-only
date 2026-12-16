import {
  generateRandomToken,
  parseCookies,
  signSession,
  verifySession,
  type SessionPayload,
} from "./crypto";
import { ensureSchema } from "./db";

export const LOGIN_TOKEN_TTL_SEC = 300; // 5 分鐘單次有效
export const SESSION_TTL_SEC = 7 * 86400; // 登入後維持 7 天免重新登入
export const SESSION_COOKIE_NAME = "stock_session";

export async function createLoginToken(db: D1Database, chatId: string): Promise<string> {
  await ensureSchema(db);
  const now = Math.floor(Date.now() / 1000);
  const token = generateRandomToken(24);

  await db.batch([
    db.prepare("DELETE FROM auth_tokens WHERE expires_at <= ?").bind(now),
    db
      .prepare(
        "INSERT INTO auth_tokens (token, chat_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
      )
      .bind(token, chatId, now + LOGIN_TOKEN_TTL_SEC, now),
  ]);

  return token;
}

export async function consumeLoginToken(
  db: D1Database,
  token: string
): Promise<{ chat_id: string } | null> {
  await ensureSchema(db);
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare("DELETE FROM auth_tokens WHERE token = ? AND expires_at > ? RETURNING chat_id")
    .bind(token, now)
    .first<{ chat_id: string }>();
  return row ?? null;
}

export async function getActiveSession(
  request: Request,
  secret: string
): Promise<SessionPayload | null> {
  const cookies = parseCookies(request.headers.get("Cookie"));
  return verifySession(cookies[SESSION_COOKIE_NAME], secret);
}

function buildSessionCookie(value: string, maxAge: number, isHttps: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export function renderLoginTransitionPage(token: string): Response {
  const safeTokenJson = JSON.stringify(token);
  const html = `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>驗證登入中…</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #0b0f17; color: #e5e7eb; display: grid; place-items: center; min-height: 100vh; }
    .box { background: #131a26; border: 1px solid #243044; border-radius: 12px; padding: 24px 28px; max-width: 380px; text-align: center; }
    .muted { color: #9ca3af; font-size: 14px; margin-top: 8px; }
    .err { color: #f87171; font-size: 14px; margin-top: 12px; }
  </style>
</head>
<body>
  <div class="box">
    <div id="title">正在驗證登入連結…</div>
    <div id="msg" class="muted">請稍候，驗證成功後將保持 7 天免重新登入</div>
    <div id="err" class="err"></div>
  </div>
  <script>
    (async function () {
      const token = ${safeTokenJson};
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ token })
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || "連結已過期或已被使用，請回 Telegram 重新輸入 /web");
        }
        window.location.replace("/");
      } catch (e) {
        document.getElementById("title").textContent = "登入失敗";
        document.getElementById("msg").textContent = "";
        document.getElementById("err").textContent = e.message || String(e);
      }
    })();
  </script>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

export function renderForbiddenPage(): Response {
  const html = `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>403 Forbidden</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #0b0f17; color: #9ca3af; display: grid; place-items: center; min-height: 100vh; }
    .box { border: 1px solid #243044; border-radius: 12px; padding: 24px 28px; text-align: center; background: #131a26; }
  </style>
</head>
<body>
  <div class="box">
    <div style="color:#e5e7eb;font-weight:600;">未授權存取</div>
    <div style="margin-top:8px;font-size:14px;">請從 Telegram 輸入 <code style="color:#93c5fd;">/web</code> 取得 5 分鐘登入連結。</div>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: 403,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

export async function handleAuthLogin(request: Request, env: Env): Promise<Response> {
  let body: { token?: string };
  try {
    body = (await request.json()) as { token?: string };
  } catch {
    return Response.json({ error: "無效的請求格式" }, { status: 400 });
  }

  const token = (body.token || "").trim();
  if (!token) {
    return Response.json({ error: "缺少 token" }, { status: 400 });
  }

  const consumed = await consumeLoginToken(env.DB, token);
  if (!consumed) {
    return Response.json(
      { error: "連結已過期或已被使用，請回 Telegram 輸入 /web 重新取得" },
      { status: 401 }
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const signed = await signSession(
    {
      sub: consumed.chat_id,
      iat: now,
      exp: now + SESSION_TTL_SEC,
    },
    env.SESSION_SECRET
  );

  const isHttps = new URL(request.url).protocol === "https:";
  return Response.json(
    { ok: true, expires_in: SESSION_TTL_SEC },
    {
      status: 200,
      headers: {
        "Set-Cookie": buildSessionCookie(signed, SESSION_TTL_SEC, isHttps),
        "Cache-Control": "no-store",
      },
    }
  );
}

export function handleAuthLogout(request: Request): Response {
  const isHttps = new URL(request.url).protocol === "https:";
  return Response.json(
    { ok: true },
    {
      status: 200,
      headers: {
        "Set-Cookie": buildSessionCookie("", 0, isHttps),
        "Cache-Control": "no-store",
      },
    }
  );
}
