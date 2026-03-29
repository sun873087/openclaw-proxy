# 測試

## 自動化測試

```bash
# Node.js（32 tests, 8 suites）
make test

# Python（29 tests）
make py-test
```

測試檔案位於 `tests/` 目錄：
- `tests/test-proxy.mjs` — Node.js 單元 + 整合測試
- `tests/test_python_proxy.py` — Python 單元測試

## 端對端測試結果（2026-03-22 實測）

### Node.js 版

```
========== LEARN ==========
billingHeader:  YES
systemTemplate: 2 blocks
toolsTemplate:  9 tools
user-agent:     claude-cli/2.1.81 (external, cli)
endpointPath:   /v1/messages?beta=true

========== INJECT（curl 不帶任何 key）==========
[inject] 已注入 billing header
[inject] 已注入 system prompt 模板 (2 blocks)
[inject] 已注入 tools 模板 (9 tools)
[inject] 補充 query: /v1/messages → /v1/messages?beta=true
[inject] 重放初始化序列 (4 requests)...
  GET /api/oauth/claude_cli/client_data  → 200
  GET /api/claude_code_penguin_mode      → 200
  GET /api/claude_code_grove             → 200
  GET /api/oauth/account/settings        → 200
[inject] 初始化序列完成
[inject] 已注入認證 (active: 1)

Status:   SUCCESS
Model:    claude-sonnet-4-20250514
Response: Four
Tokens:   151 in / 4 out
```

### Python 版

```
========== INJECT（curl 不帶任何 key）==========
[inject] 已注入 billing header
[inject] 已注入 system prompt 模板 (2 blocks)
[inject] 已注入 tools 模板 (9 tools)
[inject] 補充 query: /v1/messages → /v1/messages?beta=true
[inject] 重放初始化序列 (4 requests)...
  GET /api/oauth/claude_cli/client_data  → 200
  GET /api/claude_code_penguin_mode      → 200
  GET /api/claude_code_grove             → 200
  GET /api/oauth/account/settings        → 200
[inject] 初始化序列完成
[inject] 已注入認證 (active: 1)

Status:   SUCCESS
Response: "timeout fixed"
```

### Web UI（Python proxy + web）

```
make up-py → Web UI http://localhost:3001 → API 回應 ✓
```
