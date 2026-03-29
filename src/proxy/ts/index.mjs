/**
 * Token Injection Proxy — 教育用途
 *
 * 三種運行模式：
 *   node src/proxy/index.mjs              # observe — 純觀察（預設）
 *   node src/proxy/index.mjs --learn      # learn   — 攔截並儲存 Claude Code 的 auth
 *   node src/proxy/index.mjs --inject     # inject  — 對所有 Anthropic 請求注入已儲存的 auth
 *
 * 零 npm 依賴，純 Node.js 內建模組。
 */

import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

// ─── Re-export public API ────────────────────────────────────
export { parseArgs, ARGS } from "./cli.mjs";
export {
  PROJECT_ROOT, DATA_DIR, CA_KEY_PATH, CA_CERT_PATH, DEFAULT_CONFIG_PATH,
  R, G, Y, C, D, B, X,
} from "./constants.mjs";
export { setupCA, generateCertForDomain, getCaCert } from "./ca.mjs";
export { captureAuth, resetCaptureState } from "./auth-capture.mjs";
export {
  injectAuth, loadAuthConfig, resetAuthConfigCache,
} from "./auth-inject.mjs";
export {
  acquireSlot, rateLimitWait, getActiveCount, resetRateLimitState,
} from "./rate-limit.mjs";
export { replayInitSequence, resetInitSequence } from "./init-sequence.mjs";
export { parseHTTPFromSocket, decodeChunked } from "./http.mjs";
export { forwardToUpstream, streamResponseBack } from "./upstream.mjs";
export {
  handleTLSConnection, handleConnect, handleHTTPRequest,
} from "./handlers.mjs";
export {
  logBanner, logSeparator, logInterceptedCredentials,
  logRequestInfo, logResponseInfo, logSSEContent, detectProvider,
} from "./logger.mjs";

// ─── 啟動 ────────────────────────────────────────────────────

import { ARGS } from "./cli.mjs";
import { CA_CERT_PATH } from "./constants.mjs";
import { G as _G, D as _D, Y as _Y, R as _R, B as _B, X as _X } from "./constants.mjs";
import { setupCA } from "./ca.mjs";
import { loadAuthConfig } from "./auth-inject.mjs";
import { logBanner } from "./logger.mjs";
import { handleConnect, handleHTTPRequest } from "./handlers.mjs";

const isMainModule =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isMainModule) {
  setupCA();

  // inject 模式啟動時驗證 auth-config.json
  if (ARGS.mode === "inject") {
    try {
      const config = loadAuthConfig();
      const key = config.headers?.["x-api-key"] || "";
      const masked = key
        ? key.slice(0, 10) + "..." + key.slice(-4)
        : "(no x-api-key, using authorization)";
      console.log(`${_G}✓ 已載入認證設定: ${masked}${_X}`);
      console.log(`${_D}  捕獲時間: ${config.capturedAt}${_X}`);
    } catch (err) {
      console.error(`${_R}${_B}✗ ${err.message}${_X}`);
      process.exit(1);
    }
  }

  const server = createServer(handleHTTPRequest);

  server.on("connect", handleConnect);

  server.listen(ARGS.port, "127.0.0.1", () => {
    logBanner();
    console.log(
      `${_G}${_B}✓ Proxy 監聽中: http://localhost:${ARGS.port}${_X}`
    );

    if (ARGS.mode === "observe") {
      console.log(`\n${_Y}使用方式：${_X}`);
      console.log(
        `${_D}  https_proxy=http://localhost:${ARGS.port} NODE_EXTRA_CA_CERTS=${CA_CERT_PATH} claude${_X}`
      );
    } else if (ARGS.mode === "learn") {
      console.log(
        `\n${_Y}請在另一個 terminal 啟動 Claude Code，指向此 proxy：${_X}`
      );
      console.log(
        `${_D}  https_proxy=http://localhost:${ARGS.port} NODE_EXTRA_CA_CERTS=${CA_CERT_PATH} claude${_X}`
      );
      console.log(`${_D}  在 Claude Code 中發送任意請求，即可捕獲 auth。${_X}`);
    } else if (ARGS.mode === "inject") {
      console.log(
        `\n${_Y}所有經過此 proxy 的 Anthropic 請求將自動注入已儲存的認證。${_X}`
      );
      console.log(`${_D}  範例：${_X}`);
      console.log(
        `${_D}  curl --proxy http://localhost:${ARGS.port} --cacert ${CA_CERT_PATH} \\${_X}`
      );
      console.log(
        `${_D}    https://api.anthropic.com/v1/messages \\${_X}`
      );
      console.log(
        `${_D}    -H "content-type: application/json" \\${_X}`
      );
      console.log(
        `${_D}    -d '{"model":"claude-sonnet-4-20250514","max_tokens":100,"messages":[{"role":"user","content":"hi"}]}'${_X}`
      );
    }

    console.log();

    // IPC ready 通知（供 test fork 使用）
    const actualPort = server.address().port;
    if (process.send) {
      process.send({ type: "ready", port: actualPort, mode: ARGS.mode });
    }
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `${_R}Port ${ARGS.port} 已被佔用，請先關閉其他程序${_X}`
      );
    } else {
      console.error(`${_R}Server error: ${err.message}${_X}`);
    }
    process.exit(1);
  });
}
