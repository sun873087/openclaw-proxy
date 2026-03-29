# Claude Code Deferred Tools 定義

> Claude Code 的「延遲載入工具」— 只在 `<available-deferred-tools>` 中列出名稱，
> 不隨每次請求送出完整 schema（節省 tokens）。需要時由模型用 `ToolSearch` 動態載入。

## 機制說明

```
每次請求送出的 tools（9 個，完整 schema）：
  Agent, Bash, Glob, Grep, Read, Edit, Write, Skill, ToolSearch

每次請求只送名稱的 deferred tools（15 個，無 schema）：
  <available-deferred-tools>
  AskUserQuestion, CronCreate, CronDelete, CronList,
  EnterPlanMode, EnterWorktree, ExitPlanMode, ExitWorktree,
  LSP, NotebookEdit, TaskCreate, TaskGet, TaskList,
  TaskOutput, TaskStop, TaskUpdate,
  TodoWrite, WebFetch, WebSearch
  </available-deferred-tools>

當模型需要使用 deferred tool 時：
  1. 呼叫 ToolSearch（query="select:WebFetch"）
  2. 取得完整 schema
  3. 才能呼叫該工具
```

這樣設計的好處：每次請求省下 ~15 個工具的 schema tokens（估計 ~8,000 tokens），
只在真正需要時才載入。

---

## 總覽

| # | Tool | 類別 | 說明 |
|---|------|------|------|
| 1 | [AskUserQuestion](#askuserquestion) | 互動 | 向使用者提問（單選/多選） |
| 2 | [CronCreate](#croncreate) | 排程 | 建立定時任務（cron 排程） |
| 3 | [CronDelete](#crondelete) | 排程 | 刪除定時任務 |
| 4 | [CronList](#cronlist) | 排程 | 列出所有定時任務 |
| 5 | [EnterPlanMode](#enterplanmode) | 規劃 | 進入計畫模式 |
| 6 | [ExitPlanMode](#exitplanmode) | 規劃 | 退出計畫模式（提交計畫供審核） |
| 7 | [EnterWorktree](#enterworktree) | Git | 建立隔離的 git worktree |
| 8 | [ExitWorktree](#exitworktree) | Git | 退出 worktree |
| 9 | [LSP](#lsp) | 程式碼智慧 | Language Server Protocol 操作 |
| 10 | [NotebookEdit](#notebookedit) | 編輯 | 編輯 Jupyter notebook cell |
| 11 | [TaskCreate](#taskcreate) | 任務管理 | 建立任務 |
| 12 | [TaskGet](#taskget) | 任務管理 | 取得任務詳情 |
| 13 | [TaskList](#tasklist) | 任務管理 | 列出所有任務 |
| 14 | [TaskUpdate](#taskupdate) | 任務管理 | 更新任務狀態 |
| 15 | [TaskOutput](#taskoutput) | 任務管理 | 取得背景任務輸出 |
| 16 | [TaskStop](#taskstop) | 任務管理 | 停止背景任務 |
| 17 | [WebFetch](#webfetch) | 網路 | 抓取網頁內容 |
| 18 | [WebSearch](#websearch) | 網路 | 搜尋網路 |

> 注：`TodoWrite` 已棄用（被 Task 系列取代），`SendMessage` 是 Agent 的內部功能，兩者均無獨立 schema。

---

## AskUserQuestion

**類別：互動**

向使用者提問，支援單選、多選、預覽比較。最多 4 題，每題 2-4 個選項（自動加上「Other」）。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "questions": {
      "description": "要問的問題（1-4 題）",
      "type": "array",
      "minItems": 1,
      "maxItems": 4,
      "items": {
        "type": "object",
        "properties": {
          "question": {
            "description": "問題內容",
            "type": "string"
          },
          "header": {
            "description": "短標籤（最多 12 字元），如 'Auth method'",
            "type": "string"
          },
          "options": {
            "description": "可選選項（2-4 個）",
            "type": "array",
            "minItems": 2,
            "maxItems": 4,
            "items": {
              "type": "object",
              "properties": {
                "label": { "type": "string" },
                "description": { "type": "string" },
                "preview": { "type": "string" }
              },
              "required": ["label", "description"]
            }
          },
          "multiSelect": {
            "description": "是否允許多選",
            "type": "boolean",
            "default": false
          }
        },
        "required": ["question", "header", "options", "multiSelect"]
      }
    }
  },
  "required": ["questions"]
}
```

---

## CronCreate

**類別：排程**

建立定時任務。使用標準 5 欄位 cron 表達式（使用者本地時區）。支援一次性提醒和週期性任務。

- 週期性任務 7 天後自動過期
- 只在 session 內有效（不寫入磁碟）
- 避免 :00 和 :30 分鐘（分散 API 負載）

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "cron": {
      "description": "5 欄位 cron: 分 時 日 月 週（如 '*/5 * * * *' = 每 5 分鐘）",
      "type": "string"
    },
    "prompt": {
      "description": "觸發時要執行的 prompt",
      "type": "string"
    },
    "recurring": {
      "description": "true=週期性（預設），false=一次性",
      "type": "boolean"
    }
  },
  "required": ["cron", "prompt"]
}
```

---

## CronDelete

**類別：排程**

取消由 CronCreate 建立的定時任務。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "id": {
      "description": "CronCreate 回傳的 Job ID",
      "type": "string"
    }
  },
  "required": ["id"]
}
```

---

## CronList

**類別：排程**

列出此 session 中所有已排程的 cron 任務。

### Input Schema

```json
{
  "type": "object",
  "properties": {}
}
```

---

## EnterPlanMode

**類別：規劃**

進入計畫模式。用於非簡單的實作任務 — 在寫程式碼前先探索 codebase、設計方案、取得使用者確認。

**使用時機：** 新功能、多種方案可選、架構決策、多檔案修改、需求不清楚。
**不使用：** 單行修正、明確指令、純研究任務。

### Input Schema

```json
{
  "type": "object",
  "properties": {}
}
```

---

## ExitPlanMode

**類別：規劃**

退出計畫模式，將計畫提交給使用者審核。計畫內容從已寫入的 plan file 讀取。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "allowedPrompts": {
      "description": "實作計畫所需的權限描述",
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "tool": { "enum": ["Bash"] },
          "prompt": {
            "description": "動作描述，如 'run tests'、'install dependencies'",
            "type": "string"
          }
        },
        "required": ["tool", "prompt"]
      }
    }
  }
}
```

---

## EnterWorktree

**類別：Git**

建立隔離的 git worktree（在 `.claude/worktrees/` 下），切換 session 到新 worktree。

**僅在使用者明確說「worktree」時使用。**

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "name": {
      "description": "Worktree 名稱（可選，未提供則隨機生成）",
      "type": "string"
    }
  }
}
```

---

## ExitWorktree

**類別：Git**

退出由 EnterWorktree 建立的 worktree，回到原始工作目錄。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "action": {
      "description": "'keep' 保留 worktree，'remove' 刪除",
      "enum": ["keep", "remove"],
      "type": "string"
    },
    "discard_changes": {
      "description": "remove 時若有未提交變更，需設為 true 才能刪除",
      "type": "boolean"
    }
  },
  "required": ["action"]
}
```

---

## LSP

**類別：程式碼智慧**

透過 Language Server Protocol 取得程式碼智慧功能。

支援操作：`goToDefinition`、`findReferences`、`hover`、`documentSymbol`、`workspaceSymbol`、`goToImplementation`、`prepareCallHierarchy`、`incomingCalls`、`outgoingCalls`。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "operation": {
      "description": "LSP 操作",
      "enum": [
        "goToDefinition", "findReferences", "hover",
        "documentSymbol", "workspaceSymbol", "goToImplementation",
        "prepareCallHierarchy", "incomingCalls", "outgoingCalls"
      ],
      "type": "string"
    },
    "filePath": {
      "description": "檔案路徑",
      "type": "string"
    },
    "line": {
      "description": "行號（1-based）",
      "type": "integer"
    },
    "character": {
      "description": "字元偏移（1-based）",
      "type": "integer"
    }
  },
  "required": ["operation", "filePath", "line", "character"]
}
```

---

## NotebookEdit

**類別：編輯**

編輯 Jupyter notebook（.ipynb）的 cell 內容。支援 replace、insert、delete 模式。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "notebook_path": {
      "description": "notebook 的絕對路徑",
      "type": "string"
    },
    "new_source": {
      "description": "cell 的新內容",
      "type": "string"
    },
    "cell_id": {
      "description": "要編輯的 cell ID",
      "type": "string"
    },
    "cell_type": {
      "description": "cell 類型",
      "enum": ["code", "markdown"],
      "type": "string"
    },
    "edit_mode": {
      "description": "編輯模式",
      "enum": ["replace", "insert", "delete"],
      "type": "string"
    }
  },
  "required": ["notebook_path", "new_source"]
}
```

---

## TaskCreate

**類別：任務管理**

建立結構化任務。用於追蹤複雜的多步驟工作。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "subject": {
      "description": "任務標題（祈使句，如 'Fix authentication bug'）",
      "type": "string"
    },
    "description": {
      "description": "詳細描述",
      "type": "string"
    },
    "activeForm": {
      "description": "進行中時顯示的文字（如 'Running tests'）",
      "type": "string"
    },
    "metadata": {
      "description": "附加的 metadata",
      "type": "object"
    }
  },
  "required": ["subject", "description"]
}
```

---

## TaskGet

**類別：任務管理**

根據 ID 取得任務的完整詳情（subject、description、status、blocks、blockedBy）。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "taskId": {
      "description": "任務 ID",
      "type": "string"
    }
  },
  "required": ["taskId"]
}
```

---

## TaskList

**類別：任務管理**

列出所有任務的摘要（id、subject、status、owner、blockedBy）。

### Input Schema

```json
{
  "type": "object",
  "properties": {}
}
```

---

## TaskUpdate

**類別：任務管理**

更新任務的狀態、標題、描述、擁有者、依賴關係等。

狀態流程：`pending` → `in_progress` → `completed`（或 `deleted`）。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "taskId": { "type": "string" },
    "status": {
      "description": "新狀態",
      "enum": ["pending", "in_progress", "completed", "deleted"]
    },
    "subject": { "type": "string" },
    "description": { "type": "string" },
    "activeForm": { "type": "string" },
    "owner": { "type": "string" },
    "metadata": { "type": "object" },
    "addBlocks": {
      "description": "此任務完成前不能開始的任務 ID",
      "type": "array",
      "items": { "type": "string" }
    },
    "addBlockedBy": {
      "description": "此任務被哪些任務阻擋",
      "type": "array",
      "items": { "type": "string" }
    }
  },
  "required": ["taskId"]
}
```

---

## TaskOutput

**類別：任務管理**

取得背景任務（shell、agent、remote session）的輸出。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "task_id": {
      "description": "任務 ID",
      "type": "string"
    },
    "block": {
      "description": "是否等待完成（預設 true）",
      "type": "boolean",
      "default": true
    },
    "timeout": {
      "description": "最大等待時間（ms，預設 30000，最大 600000）",
      "type": "number"
    }
  },
  "required": ["task_id", "block", "timeout"]
}
```

---

## TaskStop

**類別：任務管理**

停止正在執行的背景任務。

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "task_id": {
      "description": "要停止的任務 ID",
      "type": "string"
    }
  }
}
```

---

## WebFetch

**類別：網路**

抓取網頁內容，轉換為 markdown，用小模型處理並回傳結果。

- 不支援需要認證的 URL（Google Docs、Jira 等）
- HTTP 自動升級為 HTTPS
- 15 分鐘 cache
- GitHub URL 建議用 `gh` CLI 代替

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "url": {
      "description": "要抓取的 URL",
      "type": "string",
      "format": "uri"
    },
    "prompt": {
      "description": "對抓取內容要做的處理指令",
      "type": "string"
    }
  },
  "required": ["url", "prompt"]
}
```

---

## WebSearch

**類別：網路**

搜尋網路，回傳搜尋結果。回應後必須附上 Sources 連結。

- 僅在美國可用
- 支援 domain 過濾

### Input Schema

```json
{
  "type": "object",
  "properties": {
    "query": {
      "description": "搜尋關鍵字",
      "type": "string",
      "minLength": 2
    },
    "allowed_domains": {
      "description": "只包含這些網域的結果",
      "type": "array",
      "items": { "type": "string" }
    },
    "blocked_domains": {
      "description": "排除這些網域的結果",
      "type": "array",
      "items": { "type": "string" }
    }
  },
  "required": ["query"]
}
```
