import { writeFileSync, chmodSync } from "node:fs";
import { ARGS } from "./cli.mjs";
import { G, Y, B, X } from "./constants.mjs";

let authCaptured = false;
let authCapturedFromMessages = false;

/**
 * 攔截 Anthropic 請求的認證 headers 並寫入設定檔。
 * 只在 learn 模式、目標為 anthropic、且帶有認證 header 時觸發。
 * 優先從 /v1/messages 請求捕獲（headers 最完整）。
 */
export function captureAuth(hostname, headers, requestPath, body) {
  if (ARGS.mode !== "learn") return false;
  if (!/anthropic/i.test(hostname)) return false;

  const apiKey = headers["x-api-key"];
  const auth = headers["authorization"];
  if (!apiKey && !auth) return false;

  const isMessagesRequest = /^\/v1\/messages/.test(requestPath);

  // 如果已經從 /v1/messages 捕獲過，不再覆蓋
  if (authCapturedFromMessages) return false;
  // 如果已捕獲但目前不是 /v1/messages，跳過
  if (authCaptured && !isMessagesRequest) return false;

  // 提取所有相關 headers
  const captured = {};
  const interestingKeys = [
    "x-api-key",
    "authorization",
    "user-agent",
    "anthropic-version",
    "anthropic-beta",
    "anthropic-dangerous-direct-browser-access",
  ];
  for (const key of interestingKeys) {
    if (headers[key]) {
      captured[key] = headers[key];
    }
  }
  // 也捕獲所有 anthropic-* headers
  for (const [key, val] of Object.entries(headers)) {
    if (key.startsWith("anthropic-") && !captured[key]) {
      captured[key] = val;
    }
  }

  // 從 request body 提取 billing header、system prompt 模板、tools
  let billingHeader = null;
  let systemTemplate = null;
  let toolsTemplate = null;
  if (body && isMessagesRequest) {
    try {
      const parsed = JSON.parse(body);
      const systemArr = Array.isArray(parsed.system)
        ? parsed.system
        : typeof parsed.system === "string"
          ? [{ type: "text", text: parsed.system }]
          : [];
      for (const item of systemArr) {
        if (
          item.type === "text" &&
          item.text?.startsWith("x-anthropic-billing-header:")
        ) {
          billingHeader = item.text;
          break;
        }
      }
      // system prompt 模板（移除 billing header）
      systemTemplate = systemArr.filter(
        (s) =>
          !(
            s.type === "text" &&
            s.text?.startsWith("x-anthropic-billing-header:")
          )
      );
      // tools 模板
      if (parsed.tools?.length) {
        toolsTemplate = parsed.tools;
      }
    } catch {}
  }

  const config = {
    capturedAt: new Date().toISOString(),
    source: "claude-code",
    headers: captured,
    billingHeader,
    systemTemplate,
    toolsTemplate,
    endpointPath: requestPath || null,
    targetHost: "api.anthropic.com",
    rateLimit: {
      minIntervalMs: 1000,
      maxConcurrent: 3,
    },
  };

  writeFileSync(ARGS.config, JSON.stringify(config, null, 2));
  try {
    chmodSync(ARGS.config, 0o600);
  } catch {}

  authCaptured = true;
  if (isMessagesRequest) {
    authCapturedFromMessages = true;
  }

  const masked = apiKey
    ? apiKey.slice(0, 10) + "..." + apiKey.slice(-4)
    : "(authorization header)";
  const label = isMessagesRequest ? "✓ Auth 已捕獲（從 /v1/messages）！" : "⏳ Auth 已捕獲（等待 /v1/messages 覆蓋...）";
  console.log(`\n${G}${B}${label}${X}`);
  console.log(`${G}  Key: ${masked}${X}`);
  console.log(`${G}  Path: ${requestPath}${X}`);
  console.log(`${G}  儲存至: ${ARGS.config}${X}`);
  if (isMessagesRequest) {
    console.log(
      `${Y}  現在可以切換到 inject 模式：node src/proxy/index.mjs --inject${X}\n`
    );
  }

  return true;
}

/** 重設 captureAuth 狀態（供測試使用） */
export function resetCaptureState() {
  authCaptured = false;
  authCapturedFromMessages = false;
}
