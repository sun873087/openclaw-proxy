# inject 模式的偽裝機制

inject 模式會自動進行以下偽裝，讓請求 fingerprint 盡量接近真實 Claude Code：

```
1. User-Agent 覆蓋     → curl/8.7.1 → claude-cli/2.1.81 (external, cli)
2. Billing header 注入  → 插入 system prompt 首項
3. System Prompt 模板   → 注入完整的 Claude Code system prompt (2 blocks)
4. Tools 定義注入       → 注入 9 個 tools (Agent, Bash, Glob, Grep, Read, ...)
5. 初始化序列重放       → 首次請求前自動呼叫 4 個 init API
6. 並發控制 + Jitter    → semaphore + minInterval + 0~500ms 隨機延遲
```

## Prompt Caching

inject 模式注入的 system prompt + tools 自帶 `cache_control: {"type": "ephemeral", "ttl": "1h"}`（從 Claude Code 原始請求捕獲），Anthropic API 自動對相同內容命中快取。

實測結果（同一對話多輪）：

| 輪次 | input_tokens | cache_read | cache_creation |
|------|-------------|------------|----------------|
| 第 1 輪 | 144 | **14,541** | 0 |
| 第 2 輪 | 158 | **14,541** | 0 |

14,541 tokens 的 system prompt + tools 每次都從快取讀取，只有用戶訊息是新 tokens。不需要額外設定。
