import { ARGS } from "./cli.mjs";
import { loadAuthConfig } from "./auth-inject.mjs";
import { forwardToUpstream } from "./upstream.mjs";
import { G, D, X } from "./constants.mjs";

let _initSequenceDone = false;

const INIT_ENDPOINTS = [
  { method: "GET", path: "/api/oauth/claude_cli/client_data" },
  { method: "GET", path: "/api/claude_code_penguin_mode" },
  { method: "GET", path: "/api/claude_code_grove" },
  { method: "GET", path: "/api/oauth/account/settings" },
];

export async function replayInitSequence(configPath) {
  if (ARGS.mode !== "inject") return;
  if (_initSequenceDone) return;
  _initSequenceDone = true;

  let config;
  try {
    config = loadAuthConfig(configPath);
  } catch {
    return;
  }

  console.log(
    `${G}  [inject] 重放初始化序列 (${INIT_ENDPOINTS.length} requests)...${X}`
  );

  const headers = {
    "authorization": config.headers["authorization"] || "",
    "user-agent": config.headers["user-agent"] || "claude-cli/2.1.81 (external, cli)",
    "content-type": "application/json",
  };
  // 初始化請求只需 oauth beta
  const capturedBetas = (config.headers["anthropic-beta"] || "").split(",");
  const oauthBeta = capturedBetas.find((b) => b.includes("oauth"));
  if (oauthBeta) {
    headers["anthropic-beta"] = oauthBeta;
  }

  for (const ep of INIT_ENDPOINTS) {
    try {
      const res = await forwardToUpstream(
        "api.anthropic.com",
        443,
        ep.method,
        ep.path,
        headers,
        ""
      );
      // 消耗 response body
      await new Promise((resolve) => {
        res.on("data", () => {});
        res.on("end", resolve);
        res.on("error", resolve);
      });
      console.log(`${D}    ${ep.method} ${ep.path} → ${res.statusCode}${X}`);
      // 模擬真實啟動的隨機延遲
      await new Promise((r) =>
        setTimeout(r, 50 + Math.floor(Math.random() * 150))
      );
    } catch (err) {
      console.log(
        `${D}    ${ep.method} ${ep.path} → error: ${err.message}${X}`
      );
    }
  }

  console.log(`${G}  [inject] 初始化序列完成${X}`);
}

export function resetInitSequence() {
  _initSequenceDone = false;
}
