# Claude Code 的 Prompt Caching 機制解析

> 透過 MITM Proxy 逆向分析 Claude Code Max 的實際 API 請求，揭示其如何利用 Prompt Caching 大幅降低 token 費用。

## 目錄

- [一、Claude Code 每次請求送了什麼？](#一claude-code-每次請求送了什麼)
- [二、Prompt Caching 是什麼？](#二prompt-caching-是什麼)
- [三、Claude Code 如何使用 Caching？](#三claude-code-如何使用-caching)
- [四、多對話場景的 Cache 行為](#四多對話場景的-cache-行為)
- [五、Cache 的計費差異](#五cache-的計費差異)
- [六、實測數據](#六實測數據)
- [七、自己的應用如何使用 Caching](#七自己的應用如何使用-caching)
- [八、常見誤解](#八常見誤解)

---

## 一、Claude Code 每次請求送了什麼？

透過 MITM Proxy 攔截，我們發現 Claude Code 每次呼叫 `/v1/messages` 的 request body 結構如下：

```json
{
  "model": "claude-sonnet-4-20250514",
  "max_tokens": 16384,
  "stream": true,
  "system": [
    {
      "type": "text",
      "text": "x-anthropic-billing-header: cc_version=2.1.81.df2; cc_entrypoint=cli; ..."
    },
    {
      "type": "text",
      "text": "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
      "cache_control": { "type": "ephemeral", "ttl": "1h" }
    },
    {
      "type": "text",
      "text": "You are an interactive agent that helps users with software engineering tasks...(26,356 chars)",
      "cache_control": { "type": "ephemeral", "ttl": "1h" }
    }
  ],
  "tools": [
    { "name": "Agent", "description": "...", "input_schema": {...} },
    { "name": "Bash", "description": "...", "input_schema": {...} },
    { "name": "Glob", ... },
    { "name": "Grep", ... },
    { "name": "Read", ... },
    { "name": "Edit", ... },
    { "name": "Write", ... },
    { "name": "Skill", ... },
    { "name": "ToolSearch", ... }
  ],
  "messages": [
    { "role": "user", "content": "幫我修 bug" },
    { "role": "assistant", "content": "讓我看看程式碼..." },
    { "role": "user", "content": "在 src/app.py 裡" },
    ...
  ]
}
```

### 組成部分

| 部分 | 內容 | 大約 tokens | 每次請求都送？ |
|------|------|------------|-------------|
| billing header | 計費標記 | ~50 | ✅ |
| system prompt block 0 | agent 身分聲明 | ~20 | ✅ |
| system prompt block 1 | 完整行為規範（26K chars） | ~8,000 | ✅ |
| tools（9 個） | Agent, Bash, Glob, Grep, Read, Edit, Write, Skill, ToolSearch | ~6,000 | ✅ |
| messages | 對話歷史 | 隨對話增長 | ✅ |

**關鍵發現：** 每次請求都帶 ~14,000 tokens 的固定前綴（system + tools）。如果沒有 caching，對話 100 回就要重複發送 1,400,000 tokens 的 system prompt。

---

## 二、Prompt Caching 是什麼？

Anthropic 的 [Prompt Caching](https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching) 是一個 **server-side 的前綴快取機制**。

### 核心概念

```
Request 1: [AAAA BBBB CCCC] DDDD
                              ↑ 只有這部分是新的
Request 2: [AAAA BBBB CCCC] EEEE
            ↑ 這段跟 Request 1 一樣 → cache hit!
```

- API server 會記住你送過的 **prompt 前綴**
- 下次請求如果前綴相同，直接從 cache 讀取，不重新處理
- Cache 讀取的費用是正常 input 的 **1/10**

### 啟用方式

在 request body 中，對想要 cache 的內容加上 `cache_control`：

```json
{
  "type": "text",
  "text": "你的 system prompt...",
  "cache_control": { "type": "ephemeral", "ttl": "1h" }
}
```

| 參數 | 值 | 說明 |
|------|-----|------|
| `type` | `"ephemeral"` | 目前唯一支援的類型 |
| `ttl` | `"5m"` 或 `"1h"` | Cache 存活時間（預設 5 分鐘） |

### Cache 的 key 是什麼？

**Cache key = 同一帳號 + prompt 前綴內容的 hash**

- 相同帳號 + 相同的 bytes 前綴 → cache hit
- 不同帳號 → 絕對不會 hit
- 同帳號但前綴不同 → miss
- `cache_control` 標記的位置也是 key 的一部分

---

## 三、Claude Code 如何使用 Caching？

### 固定前綴 cache（system + tools）

Claude Code 在 system prompt 的每個 block 都加了 `cache_control`：

```
cache_control: { type: "ephemeral", ttl: "1h" }
```

效果：

```
第 1 次請求：
  [system prompt 8K + tools 6K] → 建立 cache（cache_creation_input_tokens: 14,541）
  [user message]                → 全價 input

第 2 次請求：
  [system prompt 8K + tools 6K] → cache hit!（cache_read_input_tokens: 14,541）
  [user message]                → 全價 input

第 100 次請求：
  [system prompt 8K + tools 6K] → 還是 cache hit!（1 小時內）
  [messages × 200]              → 全價 input 💸
```

### 問題：messages 越來越長

對話 100 回後，每次請求要送 ~200 則 messages。只有 system prompt 被 cache，messages 全部全價。

**解法：在 messages 上也加 cache_control。**

```json
{
  "messages": [
    { "role": "user", "content": "第 1 則" },
    { "role": "assistant", "content": "回覆 1",
      "cache_control": { "type": "ephemeral", "ttl": "1h" } },  ← breakpoint
    { "role": "user", "content": "第 2 則" },
    { "role": "assistant", "content": "回覆 2",
      "cache_control": { "type": "ephemeral", "ttl": "1h" } },  ← breakpoint
    { "role": "user", "content": "第 3 則（最新）" }
  ]
}
```

效果：

```
第 3 次請求：
  [system + tools]                → cache hit（1/10 價）
  [msg1 + reply1 + msg2 + reply2] → cache hit（1/10 價）
  [msg3]                          → 全價（~10 tokens）
```

**每輪只付最新一則 message 的全價。**

### API 限制

- 每個 request 最多 **4 個 cache breakpoints**
- 所以長對話只能標記最後 4 個 assistant 回覆
- 但這已經足夠 — 第 5 個以前的 messages 會被前 4 個 breakpoint 涵蓋

---

## 四、多對話場景的 Cache 行為

### 同一帳號、同一 workspace

兩個 Claude Code 窗口對同一個專案：

```
窗口 A: [system + CLAUDE.md(專案X) + tools] + [A 的 messages]
窗口 B: [system + CLAUDE.md(專案X) + tools] + [B 的 messages]
         ↑ 前綴完全相同 → 共享 cache ✓
```

### 同一帳號、不同 workspace

```
窗口 A: [system + CLAUDE.md(專案X) + tools] + [messages]
窗口 B: [system + CLAUDE.md(專案Y) + tools] + [messages]
         ↑ CLAUDE.md 不同 → 前綴不同 → 各自 cache
```

### Web Chat 多 tab

```
Tab A: [system + tools] + [Tab A 的 messages]
Tab B: [system + tools] + [Tab B 的 messages]
        ↑ 相同 → 共享     ↑ 不同 → 各自 cache
```

### 重點

同一帳號下可以**同時存在多個 cache entries**。每個不同的前綴就是一個獨立的 cache entry，各自有各自的 TTL，互不干擾。

```
帳號的 cache 空間（前綴樹）
│
├── [system + tools]                                    ← entry 1（所有請求共享）
│   ├── [+ CLAUDE.md(專案X)]                            ← entry 2
│   │   ├── [+ A 的 msg1~5]                             ← entry 3
│   │   └── [+ B 的 msg1~3]                             ← entry 4
│   └── [+ CLAUDE.md(專案Y)]                            ← entry 5
│       └── [+ C 的 msg1~10]                            ← entry 6
```

---

## 五、Cache 的計費差異

以 Claude Sonnet 4 為例（每百萬 tokens）：

| 類型 | 費用 | 說明 |
|------|------|------|
| Input tokens | $3.00 | 正常 input |
| Cache read | $0.30 | 命中 cache（**1/10 價**） |
| Cache write | $3.75 | 首次建立 cache（比正常貴 25%） |
| Output tokens | $15.00 | 模型回覆 |

### 範例計算：100 回對話

**不用 caching：**

```
每回：14,000 (system) + 平均 500 (messages) = 14,500 input tokens
100 回：1,450,000 input tokens
費用：1,450,000 × $3.00 / 1M = $4.35
```

**用 caching：**

```
第 1 回：14,000 cache write + 500 input         = $0.053 + $0.002
第 2~100 回：14,000 cache read + 500 input × 99  = $0.41 + $0.15
總費用：$0.62
```

**省了 86%。**

如果再加上 messages caching，長對話省更多。

---

## 六、實測數據

### 測試環境

透過本專案的 inject proxy + web UI，實際打 Anthropic API：

### 單一對話（messages caching 開啟）

| 回合 | input (全價) | cache create | cache read (1/10) |
|------|-------------|-------------|-------------------|
| #1 | 144 | 0 | 14,541 |
| #2 | 10 | 0 | 14,687 |
| #3 | 10 | 0 | 14,699 |

每回只付 ~10 tokens 全價，其餘全 cache hit。

### 兩個 tab 交互使用

| 順序 | 請求 | input (全價) | cache read |
|------|------|-------------|------------|
| 1 | Tab A #1 | 148 | 14,541 |
| 2 | Tab B #1 | 148 | 14,541 |
| 3 | Tab A #2 | 14 | 14,693 |
| 4 | Tab B #2 | 14 | 14,693 |

兩個 tab 各自的 messages cache 獨立，system prompt cache 共享。

---

## 七、自己的應用如何使用 Caching

### 最小範例

```python
import anthropic

client = anthropic.Anthropic()

response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    system=[
        {
            "type": "text",
            "text": "你是一個專業的程式助手...(很長的 system prompt)",
            "cache_control": { "type": "ephemeral", "ttl": "1h" }
        }
    ],
    messages=[
        {"role": "user", "content": "第 1 則"},
        {"role": "assistant", "content": [
            {"type": "text", "text": "回覆 1",
             "cache_control": {"type": "ephemeral", "ttl": "1h"}}
        ]},
        {"role": "user", "content": "第 2 則（最新）"},
    ]
)

print(response.usage)
# input_tokens: 10 (只有最新一則)
# cache_read_input_tokens: 5000+ (system + 舊 messages)
```

### 重點

1. **System prompt 加 cache_control** — 固定內容只建立一次 cache
2. **Assistant messages 加 cache_control** — 對話歷史也能 cache
3. **最多 4 個 breakpoints** — 標記最後 4 個 assistant 回覆即可
4. **用 1h TTL** — 比預設 5 分鐘更實用（需要 beta header `prompt-caching-scope-*`）
5. **Cache key = 帳號 + 前綴內容** — 不同對話自然分開，相同前綴自然共享

### 需要的 Headers

```
anthropic-beta: prompt-caching-scope-2026-01-05
```

加上這個 beta header 才能使用 `ttl: "1h"`。不加的話只有預設 5 分鐘。

---

## 八、常見誤解

### ❌ 「Cache 是根據 session 或連線分的」

✅ Cache 根據 **prompt 內容前綴** 分。同一帳號下，相同前綴 = 同一個 cache entry，不管從哪個 session、tab、甚至哪台電腦送出。

### ❌ 「每個帳號只有一個 cache」

✅ 同一帳號可以有 **很多個 cache entries**，每個不同的前綴都是獨立的 entry，各自有 TTL。

### ❌ 「不同 workspace 會共享 cache」

✅ 不同 workspace 的 CLAUDE.md 不同 → system prompt 前綴不同 → 各自的 cache。但 system prompt 中相同的部分（基礎指令）如果在 cache breakpoint 之前，仍然可以部分共享。

### ❌ 「Cache 會在兩個帳號之間共享」

✅ 絕對不會。Cache 是 **per-account** 的，不同帳號之間完全隔離。

### ❌ 「Messages 不能被 cache」

✅ 可以。在 assistant message 的 content 加上 `cache_control` 即可。API 限制最多 4 個 breakpoints。

### ❌ 「Cache 只有 5 分鐘」

✅ 預設 5 分鐘，但可以用 `ttl: "1h"` 指定 1 小時（需要對應的 beta header）。

---

## 附錄：本專案捕獲的完整 System Prompt

- [Block 0 — Agent 身分聲明](system-prompt-block0.md)（62 chars）
- [Block 1 — 完整行為規範](system-prompt-block1.md)（26,356 chars）
