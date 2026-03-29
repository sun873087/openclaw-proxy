# Claude Code Prompt 組合順序

> 透過 MITM Proxy 捕獲 Claude Code v2.1.81 的完整 API 請求，還原其 prompt 組裝結構。

## 總覽

Claude Code 每次 API 請求由 4 大區塊組成，按順序送出：

```
┌─────────────────────────────────────────────────────┐
│  A. system 陣列（固定前綴）                           │
│    [0] billing header                    80 chars    │
│    [1] agent 身分聲明              ⛁    62 chars    │
│    [2] 完整行為規範               ⛁    26,841 chars │
├─────────────────────────────────────────────────────┤
│  B. tools 陣列（9 個工具定義）                        │
│    Agent, Bash, Glob, Grep, Read,                   │
│    Edit, Write, Skill, ToolSearch    ~24,000 chars   │
├─────────────────────────────────────────────────────┤
│  C. messages 陣列（動態注入）                         │
│    [0] <available-deferred-tools>     deferred tools │
│    [1] <system-reminder> × 多個       動態上下文     │
│         ├── Skills 清單                              │
│         ├── CLAUDE.md 內容                           │
│         ├── currentDate                              │
│         └── Task reminder                            │
│    [2~N] 對話歷史 user/assistant messages             │
├─────────────────────────────────────────────────────┤
│  D. 其他參數                                         │
│    model, max_tokens, stream, thinking,              │
│    metadata, context_management, output_config       │
└─────────────────────────────────────────────────────┘

⛁ = cache_control: { type: "ephemeral", ttl: "1h" }
```

---

## A. system 陣列（3 個 block）

system 陣列是**固定前綴**，每次請求都完全相同（同一版本 Claude Code）。

### system[0] — Billing Header

```
x-anthropic-billing-header: cc_version=2.1.81.df2; cc_entrypoint=cli; cch=00000;
```

- **無 cache_control** — 不需要 cache（很短）
- 用於計費識別，標記這是 Claude Code 的請求
- `cc_version` 對應 Claude Code 版本

### system[1] — Agent 身分聲明

```
You are a Claude agent, built on Anthropic's Claude Agent SDK.
```

- **cache_control**: `{ type: "ephemeral", ttl: "1h" }`
- 62 chars，極短
- 定義模型的角色身分

### system[2] — 完整行為規範

26,841 chars 的詳細指令，包含以下章節（按順序）：

| 章節 | 內容 |
|------|------|
| `# System` | 輸出格式、工具權限、hooks、context compression |
| `# Doing tasks` | 軟體工程任務處理原則 |
| `# Executing actions with care` | 危險操作確認機制 |
| `# Using your tools` | 工具選擇優先順序 |
| `# Tone and style` | 語氣、格式、簡潔性 |
| `# Output efficiency` | 回應精簡原則 |
| `# auto memory` | 記憶系統（~/.claude/projects/*/memory/） |
| `# Environment` | 執行環境（平台、shell、model、日期） |

- **cache_control**: `{ type: "ephemeral", ttl: "1h" }`
- 這是 token 消耗最大的部分（~8,000 tokens）

### 完整內容

- [Block 0 — Billing Header](system-prompt-block0.md)
- [Block 1 — 完整行為規範](system-prompt-block1.md)

---

## B. tools 陣列（9 個工具）

tools 定義隨 system 一起被 cache。

| Tool | 說明 | 長度 |
|------|------|------|
| Agent | 啟動子 agent | 6,211 chars |
| Bash | 執行 shell 指令 | 10,648 chars |
| Glob | 檔案搜尋 | 530 chars |
| Grep | 內容搜尋 | 866 chars |
| Read | 讀檔 | 1,773 chars |
| Edit | 編輯檔案 | 1,108 chars |
| Write | 寫檔 | 618 chars |
| Skill | Slash commands | 1,272 chars |
| ToolSearch | 載入 deferred tools | 962 chars |

完整定義見 [Claude Code Tools](claude-code-tools.md)。

---

## C. messages 陣列（動態注入）

messages 是**每次請求都不同**的部分。Claude Code 在使用者的 message 前注入多個 `<system-reminder>` 標籤。

### messages[0] — Deferred Tools 列表

```xml
<available-deferred-tools>
AskUserQuestion
CronCreate
CronDelete
CronList
EnterPlanMode
EnterWorktree
ExitPlanMode
ExitWorktree
LSP
NotebookEdit
TaskOutput
TaskStop
TodoWrite
WebFetch
WebSearch
</available-deferred-tools>
```

這些工具的 schema 沒有隨請求送出（省 tokens），需要時 Claude 用 `ToolSearch` 工具動態載入。

完整定義見 [Claude Code Deferred Tools](claude-code-deferred-tools.md)。

### messages[1] — 使用者訊息 + 動態上下文

使用者的訊息被包裝成多個 content blocks：

#### Block 0: Skills 清單（`<system-reminder>`）

```xml
<system-reminder>
The following skills are available for use with the Skill tool:

- update-config: Use this skill to configure the Claude Code harness...
- keybindings-help: Use when the user wants to customize keyboard shortcuts...
- simplify: Review changed code for reuse, quality, and efficiency...
- loop: Run a prompt or slash command on a recurring interval...
- claude-api: Build apps with the Claude API or Anthropic SDK...
</system-reminder>
```

#### Block 1: CLAUDE.md + 日期（`<system-reminder>`）

```xml
<system-reminder>
As you answer the user's questions, you can use the following context:
# claudeMd
Contents of /Users/xxx/.claude/CLAUDE.md (user's private global instructions):
...CLAUDE.md 的實際內容...

# currentDate
Today's date is 2026-03-22.
</system-reminder>
```

**這裡就是 CLAUDE.md 被注入的地方。** 它不在 system 陣列裡，而是在 messages 的 `<system-reminder>` 中。

如果專案目錄也有 CLAUDE.md，它也會在這裡一起注入。

#### Block 2: 使用者的實際訊息

```
say: ok
```

最後一個 block 帶有 `cache_control: { type: "ephemeral", ttl: "1h" }`，這樣下一輪對話時，前面的所有 blocks 都可以被 cache。

#### 附加: Task Reminder（`<system-reminder>`）

有時會在使用者訊息後附加一個 task reminder：

```xml
<system-reminder>
The task tools haven't been used recently...
</system-reminder>
```

### 後續對話輪次

```
messages[2]: role=assistant  → Claude 的回覆
messages[3]: role=user       → 下一輪使用者訊息 + 新的 system-reminders
messages[4]: role=assistant  → ...
```

---

## D. 其他參數

| 參數 | 值 | 說明 |
|------|-----|------|
| `model` | `"claude-opus-4-6"` | 使用的模型 |
| `max_tokens` | `64000` 或 `21333` | 最大輸出 tokens（重試時會調整） |
| `stream` | `true` | 串流回應 |
| `thinking` | `{"type": "adaptive"}` | 自適應思考模式 |
| `context_management` | `{"edits": [...]}` | Context window 管理策略 |
| `output_config` | `{"effort": "medium"}` | 輸出努力程度 |
| `metadata` | `{"user_id": "..."}` | 裝置 ID、帳號 UUID、session ID |

---

## 組合順序圖

```
Claude Code Client
       │
       ├── 1. 組裝 system 陣列
       │     ├── billing header（無 cache）
       │     ├── agent identity（1h cache ⛁）
       │     └── full instructions（1h cache ⛁）
       │
       ├── 2. 組裝 tools 陣列
       │     └── 9 個工具定義（隨 system 一起被 cache）
       │
       ├── 3. 組裝 messages 陣列
       │     ├── <available-deferred-tools>（15 個延遲載入工具名）
       │     ├── <system-reminder> Skills 清單
       │     ├── <system-reminder> CLAUDE.md + currentDate
       │     ├── 使用者訊息（1h cache ⛁）
       │     ├── ... 對話歷史 ...
       │     └── 最新使用者訊息
       │
       ├── 4. 設定其他參數
       │     └── model, max_tokens, thinking, stream, metadata
       │
       └── 5. POST /v1/messages?beta=true
             └── Authorization: Bearer sk-ant-oat01-...
```

---

## 哪些是固定的？哪些會變？

| 組件 | 固定/動態 | 何時改變 |
|------|----------|---------|
| billing header | 半固定 | Claude Code 版本更新時 |
| system[1] agent identity | 固定 | 幾乎不變 |
| system[2] instructions | 固定 | Claude Code 版本更新時 |
| tools | 固定 | Claude Code 版本更新時 |
| deferred tools 列表 | 半固定 | 依環境/設定不同 |
| Skills 清單 | 動態 | 依安裝的 plugins 不同 |
| CLAUDE.md | 動態 | **每個專案不同** |
| currentDate | 動態 | 每天不同 |
| 對話歷史 | 動態 | 每次對話都不同 |
| metadata | 動態 | 每次 session 不同 |

---

## Cache 分層效果

```
                                        cache 層級
┌──────────────────────────────────────┐
│ system + tools                       │ ← 所有請求共享（~14K tokens）
│                                      │   1h TTL
├──────────────────────────────────────┤
│ + deferred tools + skills            │ ← 同環境/設定共享
│ + CLAUDE.md + date                   │   同專案同天共享
├──────────────────────────────────────┤
│ + conversation history               │ ← 同對話共享
│                                      │   每輪遞增
├──────────────────────────────────────┤
│ + latest user message                │ ← 不被 cache（全價）
└──────────────────────────────────────┘
```
