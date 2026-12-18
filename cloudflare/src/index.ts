import {
  getActiveSession,
  handleAuthLogin,
  handleAuthLogout,
  renderForbiddenPage,
  renderLoginTransitionPage,
} from "./auth";
import {
  handleGetConsensus,
  handleGetLatestRun,
  handleGetMarket,
  handleGetRunStatus,
  handleGetSnapshots,
  handleGetWatchlist,
  handleIngestAutoStrategies,
  handleIngestGetStrategy,
  handleIngestProxy,
  handleIngestRun,
  handleIngestSnapshot,
  handleTriggerRun,
  handleWatchlistAdd,
  handleWatchlistRemove,
} from "./runs_api";
import {
  deleteStrategy,
  generateStrategyWithAI,
  getStrategy,
  getStrategyDefaults,
  listStrategies,
  saveStrategy,
} from "./strategies_api";
import { handleTelegramWebhook } from "./telegram";

async function routeApi(
  request: Request,
  env: Env,
  pathname: string
): Promise<Response> {
  const method = request.method.toUpperCase();

  if (pathname === "/api/health" && method === "GET") {
    return Response.json({ ok: true, ts: Math.floor(Date.now() / 1000) });
  }
  if (pathname === "/api/auth/session" && method === "GET") {
    return Response.json({ authenticated: true, cloudflare: true });
  }
  if (pathname === "/api/strategies" && method === "GET") {
    return listStrategies(env);
  }
  if (pathname === "/api/strategies/defaults" && method === "GET") {
    return getStrategyDefaults();
  }
  if (pathname === "/api/strategies/generate" && method === "POST") {
    return generateStrategyWithAI(request, env);
  }
  if (pathname === "/api/strategies" && method === "POST") {
    return saveStrategy(request, env);
  }
  if (pathname.startsWith("/api/strategies/")) {
    const id = decodeURIComponent(pathname.slice("/api/strategies/".length));
    if (!id || id.includes("/")) {
      return Response.json({ detail: "Not found" }, { status: 404 });
    }
    if (method === "GET") return getStrategy(env, id);
    if (method === "DELETE") return deleteStrategy(env, id);
  }

  if (pathname === "/api/market" && method === "GET") {
    return handleGetMarket(env);
  }
  if (pathname === "/api/watchlist" && method === "GET") {
    return handleGetWatchlist(env);
  }
  if (pathname === "/api/watchlist/add" && method === "POST") {
    return handleWatchlistAdd(request, env);
  }
  if (pathname === "/api/watchlist/remove" && method === "POST") {
    return handleWatchlistRemove(request, env);
  }
  if (pathname === "/api/snapshots" && method === "GET") {
    return handleGetSnapshots(env);
  }
  if (pathname === "/api/run" && method === "POST") {
    return handleTriggerRun(request, env);
  }
  if (pathname === "/api/runs/latest" && method === "GET") {
    return handleGetLatestRun(request, env);
  }
  if (pathname === "/api/runs/consensus" && method === "GET") {
    return handleGetConsensus(env);
  }
  if (pathname.startsWith("/api/runs/") && method === "GET") {
    const runId = decodeURIComponent(pathname.slice("/api/runs/".length));
    if (!runId || runId.includes("/")) {
      return Response.json({ detail: "Not found" }, { status: 404 });
    }
    return handleGetRunStatus(env, runId);
  }

  return Response.json({ detail: "Not found" }, { status: 404 });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    try {
      // 1. 外部 Webhook 與 CI Ingest（各自驗證專屬 Secret）
      if (pathname === "/api/telegram/webhook" && method === "POST") {
        return await handleTelegramWebhook(request, env);
      }
      if (pathname === "/api/ingest/run" && method === "POST") {
        return await handleIngestRun(request, env);
      }
      if (pathname === "/api/ingest/snapshot" && method === "POST") {
        return await handleIngestSnapshot(request, env);
      }
      if (pathname === "/api/ingest/auto-strategies" && method === "GET") {
        return await handleIngestAutoStrategies(request, env);
      }
      if (pathname === "/api/ingest/proxy" && method === "GET") {
        return await handleIngestProxy(request, env);
      }
      if (pathname.startsWith("/api/ingest/strategy/") && method === "GET") {
        const sid = decodeURIComponent(pathname.slice("/api/ingest/strategy/".length));
        return await handleIngestGetStrategy(request, env, sid);
      }

      // 2. 登入 / 登出端點
      if (pathname === "/login" && method === "GET") {
        const token = (url.searchParams.get("token") || "").trim();
        if (!token) {
          return renderForbiddenPage();
        }
        return renderLoginTransitionPage(token);
      }
      if (pathname === "/api/auth/login" && method === "POST") {
        return await handleAuthLogin(request, env);
      }
      if (pathname === "/api/auth/logout" && method === "POST") {
        return handleAuthLogout(request);
      }

      // 3. 門禁檢查：所有其餘頁面、靜態資產與 API 必須具備有效的 7 天 HMAC Cookie
      const session = await getActiveSession(request, env.SESSION_SECRET || "");
      if (!session) {
        if (pathname.startsWith("/api/")) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }
        return renderForbiddenPage();
      }

      // 4. 已登入 API 請求（一律禁用快取，避免私人資料被暫存）
      if (pathname.startsWith("/api/")) {
        const apiRes = await routeApi(request, env, pathname);
        const headers = new Headers(apiRes.headers);
        headers.set("Cache-Control", "no-store");
        return new Response(apiRes.body, {
          status: apiRes.status,
          statusText: apiRes.statusText,
          headers,
        });
      }

      // 5. 已登入靜態資產（Next.js static export）
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status === 404 && !pathname.includes(".")) {
        const htmlUrl = new URL(url.toString());
        htmlUrl.pathname = pathname === "/" ? "/index.html" : `${pathname.replace(/\/+$/, "")}.html`;
        const htmlRes = await env.ASSETS.fetch(new Request(htmlUrl.toString(), request));
        if (htmlRes.status !== 404) return htmlRes;
      }
      return assetRes;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        JSON.stringify({
          message: "unhandled worker error",
          path: pathname,
          method,
          error: msg,
        })
      );
      if (pathname.startsWith("/api/")) {
        return Response.json({ detail: "Internal server error" }, { status: 500 });
      }
      return new Response("Internal server error", { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
