# auth-config.json

由 learn 模式自動產生至 `data/auth-config.json`，格式如下：

```json
{
  "capturedAt": "2026-03-22T10:30:00.000Z",
  "source": "claude-code",
  "headers": {
    "authorization": "Bearer sk-ant-oat01-...",
    "user-agent": "claude-cli/2.1.81 (external, cli)",
    "anthropic-version": "2023-06-01",
    "anthropic-beta": "claude-code-20250219,oauth-2025-04-20,..."
  },
  "billingHeader": "x-anthropic-billing-header: cc_version=2.1.81...; cc_entrypoint=cli; cch=00000;",
  "systemTemplate": [{"type":"text","text":"You are a Claude agent...","cache_control":{"type":"ephemeral"}}],
  "toolsTemplate": [{"name":"Agent",...}, {"name":"Bash",...}, ...],
  "endpointPath": "/v1/messages?beta=true",
  "targetHost": "api.anthropic.com",
  "rateLimit": {
    "minIntervalMs": 1000,
    "maxConcurrent": 3
  }
}
```

## 欄位說明

- `billingHeader`：system prompt 中的計費標記（API 必要）
- `systemTemplate`：Claude Code 的 system prompt 模板（inject 時自動注入）
- `toolsTemplate`：Claude Code 的 9 個 tools 定義（inject 時自動注入）
- 檔案權限設為 `0600`，僅限本人讀取

## CA 憑證

首次啟動自動生成 `data/ca-cert.pem` + `data/ca-key.pem`。Node.js 工具透過 `NODE_EXTRA_CA_CERTS=./data/ca-cert.pem` 信任即可。
