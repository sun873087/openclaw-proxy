import { ARGS } from "./cli.mjs";
import { loadAuthConfig } from "./auth-inject.mjs";

let _lastRequestTime = 0;
let _activeRequests = 0;
const _requestQueue = [];

/**
 * 取得一個並發 slot。回傳 release 函式，完成後必須呼叫。
 * 同時處理 minInterval + jitter + maxConcurrent。
 */
export async function acquireSlot(configPath) {
  if (ARGS.mode !== "inject") return () => {};

  let config;
  try {
    config = loadAuthConfig(configPath);
  } catch {
    return () => {};
  }

  const maxConcurrent = config.rateLimit?.maxConcurrent || 1;
  const minInterval = config.rateLimit?.minIntervalMs || 1000;

  // 等待並發 slot
  while (_activeRequests >= maxConcurrent) {
    await new Promise((resolve) => {
      _requestQueue.push(resolve);
    });
  }
  _activeRequests++;

  // 最小間隔 + 隨機 jitter（避免過於規律）
  const now = Date.now();
  const elapsed = now - _lastRequestTime;
  const jitter = Math.floor(Math.random() * 500);
  const required = minInterval + jitter;

  if (_lastRequestTime > 0 && elapsed < required) {
    await new Promise((resolve) => setTimeout(resolve, required - elapsed));
  }
  _lastRequestTime = Date.now();

  // 回傳 release 函式
  return () => {
    _activeRequests--;
    if (_requestQueue.length > 0) {
      const next = _requestQueue.shift();
      next();
    }
  };
}

/** 向後相容的 rateLimitWait（內部呼叫 acquireSlot） */
export async function rateLimitWait(configPath) {
  const release = await acquireSlot(configPath);
  // 立即 release，因為舊邏輯不管並發
  release();
}

/** 取得目前 active 請求數 */
export function getActiveCount() {
  return _activeRequests;
}

/** 重設 rate limit 狀態（供測試使用） */
export function resetRateLimitState() {
  _lastRequestTime = 0;
  _activeRequests = 0;
  _requestQueue.length = 0;
}
