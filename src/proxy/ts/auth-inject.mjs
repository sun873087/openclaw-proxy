import { readFileSync, existsSync } from "node:fs";
import { ARGS } from "./cli.mjs";
import { G, X } from "./constants.mjs";

let _authConfigCache = null;

export function loadAuthConfig(configPath) {
  if (_authConfigCache) return _authConfigCache;

  const path = configPath || ARGS.config;
  if (!existsSync(path)) {
    throw new Error(
      `auth-config.json 不存在: ${path}\n請先用 --learn 模式捕獲認證。`
    );
  }

  const raw = readFileSync(path, "utf8");
  _authConfigCache = JSON.parse(raw);
  return _authConfigCache;
}

/** 重設 auth config 快取（供測試使用） */
export function resetAuthConfigCache() {
  _authConfigCache = null;
}

/**
 * 對 Anthropic 請求注入已儲存的認證 headers，改寫 path 和 body。
 * 回傳 { headers, path, body }。
 */
export function injectAuth(hostname, headers, requestPath, body, configPath) {
  if (!/anthropic/i.test(hostname)) {
    return { headers, path: requestPath, body };
  }

  let config;
  try {
    config = loadAuthConfig(configPath);
  } catch {
    return { headers, path: requestPath, body };
  }

  const newHeaders = { ...headers };

  // 移除原始認證
  delete newHeaders["x-api-key"];
  delete newHeaders["authorization"];

  // 注入認證 header
  if (config.headers["authorization"]) {
    newHeaders["authorization"] = config.headers["authorization"];
  } else if (config.headers["x-api-key"]) {
    newHeaders["x-api-key"] = config.headers["x-api-key"];
  }

  // 覆蓋 user-agent（避免 curl/8.7.1 與 billing header 不一致）
  if (config.headers["user-agent"]) {
    newHeaders["user-agent"] = config.headers["user-agent"];
  }

  // 確保 anthropic-version 存在
  if (!newHeaders["anthropic-version"]) {
    newHeaders["anthropic-version"] =
      config.headers["anthropic-version"] || "2023-06-01";
  }

  // anthropic-beta：合併 claude-code + oauth beta
  const capturedBetas = (config.headers["anthropic-beta"] || "").split(",");
  const requiredBetas = capturedBetas.filter(
    (b) => b.includes("oauth") || b.includes("claude-code")
  );
  if (requiredBetas.length > 0) {
    const existingBeta = newHeaders["anthropic-beta"] || "";
    const existingSet = new Set(existingBeta.split(",").filter(Boolean));
    for (const b of requiredBetas) {
      existingSet.add(b);
    }
    newHeaders["anthropic-beta"] = [...existingSet].join(",");
  }

  // 注入 billing header 到 request body 的 system prompt
  let effectiveBody = body;
  if (config.billingHeader && /^\/v1\/messages/.test(requestPath) && body) {
    try {
      const parsed = JSON.parse(body);
      // 檢查是否已有 billing header
      const systemArr = Array.isArray(parsed.system)
        ? parsed.system
        : typeof parsed.system === "string"
          ? [{ type: "text", text: parsed.system }]
          : [];
      const hasBilling = systemArr.some(
        (s) => s.type === "text" && s.text?.startsWith("x-anthropic-billing-header:")
      );
      if (!hasBilling) {
        systemArr.unshift({ type: "text", text: config.billingHeader });
        console.log(`${G}  [inject] 已注入 billing header${X}`);
      }

      // 注入 system prompt 模板（如果用戶的請求缺少或過短）
      if (config.systemTemplate?.length > 0 && systemArr.length <= 1) {
        systemArr.push(...config.systemTemplate);
        console.log(
          `${G}  [inject] 已注入 system prompt 模板 (${config.systemTemplate.length} blocks)${X}`
        );
      }

      parsed.system = systemArr;

      // 注入 tools 定義（如果用戶的請求沒有 tools）
      if (config.toolsTemplate?.length > 0 && !parsed.tools?.length) {
        parsed.tools = config.toolsTemplate;
        console.log(
          `${G}  [inject] 已注入 tools 模板 (${config.toolsTemplate.length} tools)${X}`
        );
      }

      effectiveBody = JSON.stringify(parsed);
    } catch {}
  }

  // 如果請求是 /v1/messages 但不帶 ?beta=true，
  // 而捕獲的 endpoint 帶有 query string，則附加
  let effectivePath = requestPath;
  if (config.endpointPath && /^\/v1\/messages$/.test(requestPath)) {
    const capturedQuery = config.endpointPath.includes("?")
      ? config.endpointPath.split("?")[1]
      : null;
    if (capturedQuery) {
      effectivePath = `${requestPath}?${capturedQuery}`;
      console.log(
        `${G}  [inject] 補充 query: ${requestPath} → ${effectivePath}${X}`
      );
    }
  }

  return { headers: newHeaders, path: effectivePath, body: effectiveBody };
}
