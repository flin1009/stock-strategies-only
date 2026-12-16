import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const d1Id = process.env.D1_DATABASE_ID;

export default defineConfig({
  worker: {
    name: "stock-strategies-web",
    entrypoint,
    compatibilityDate: "2026-12-16",
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.1,
      },
    },
    assets: {
      runWorkerFirst: true,
      notFoundHandling: "none",
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1(
        d1Id
          ? { name: "stock-strategies-db", id: d1Id }
          : { name: "stock-strategies-db" }
      ),

      // 非機密設定
      GITHUB_OWNER: bindings.text(process.env.GITHUB_OWNER || ""),
      GITHUB_REPO: bindings.text(process.env.GITHUB_REPO || ""),
      GITHUB_WORKFLOW_FILE: bindings.text(process.env.GITHUB_WORKFLOW_FILE || "web-run.yml"),
      GITHUB_REF: bindings.text(process.env.GITHUB_REF || "main"),
      GEMINI_MODEL: bindings.text(process.env.GEMINI_MODEL || "gemini-2.5-flash"),

      // 機密（由 GitHub Actions deploy-cloudflare.yml 透過 --secrets-file 注入）
      SESSION_SECRET: bindings.secret(),
      TELEGRAM_BOT_TOKEN: bindings.secret(),
      TELEGRAM_CHAT_ID: bindings.secret(),
      TELEGRAM_WEBHOOK_SECRET: bindings.secret(),
      GITHUB_TOKEN: bindings.secret(),
      CI_INGEST_SECRET: bindings.secret(),
      ...(process.env.HAS_GEMINI_API_KEY === "true"
        ? { GEMINI_API_KEY: bindings.secret() }
        : {}),
    },
  },
});
