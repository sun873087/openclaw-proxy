# 偵測風險分析

> 本 proxy 僅供研究理解機制之用。

Anthropic 可從多個 signal 偵測異常使用。以下列出 6 個偵測向量與目前的處理狀態：

| # | 偵測向量 | 狀態 | 處理方式 |
|---|----------|------|----------|
| 1 | User-Agent 不一致 | **已解** | inject 時自動用捕獲的 `claude-cli/x.x.x` 覆蓋 curl 等工具的 UA |
| 2 | Billing header 固定重放 | **未解** | 每次 inject 送同一組 billing header，Anthropic 可偵測靜態 session |
| 3 | 請求模式差異 | **已解** | learn 時捕獲完整 system prompt 模板 + 9 個 tools 定義，inject 時自動注入 |
| 4 | 缺少初始化序列 | **已解** | inject 模式首次請求前自動重放 4 個 init API（client_data、penguin_mode、grove、account/settings） |
| 5 | Token/IP 綁定 | **未解** | OAuth token 可能綁裝置 ID + IP，proxy 層無法處理 |
| 6 | 並發模式異常 | **已解** | semaphore 並發控制（預設 maxConcurrent=3）+ minInterval + 隨機 jitter |

## 已解決的 4 個（詳細）

### 1. User-Agent 覆蓋

```
修改前：user-agent: curl/8.7.1 ← 與 billing header 的 claude-cli 矛盾
修改後：user-agent: claude-cli/2.1.81 (external, cli) ← 從 learn 捕獲
```

### 3. System Prompt + Tools 注入

learn 模式捕獲 Claude Code 的完整 system prompt（2 blocks）和 9 個 tools 定義（Agent, Bash, Glob, Grep, Read, Edit, Write, Skill, ToolSearch），inject 時自動注入到用戶的裸請求中，使 request fingerprint 近似真實 Claude Code。

### 4. 初始化序列重放

inject 模式啟動後的第一個請求前，自動依序呼叫：

```
GET /api/oauth/claude_cli/client_data  → 200
GET /api/claude_code_penguin_mode      → 200
GET /api/claude_code_grove             → 200
GET /api/oauth/account/settings        → 200
```

每個請求之間加 50-200ms 隨機延遲，模擬真實啟動行為。

### 6. 並發控制 + Jitter

```javascript
// 請求佇列 + semaphore，避免超出 maxConcurrent
// minInterval（預設 1s）+ 0~500ms 隨機 jitter，避免規律化模式
```

## 仍未解決的 2 個

**2. Billing header 靜態重放**：每次送同一組 `cc_version=2.1.81; cc_entrypoint=cli; cch=00000`，Anthropic 可偵測 session 資訊從不更新。需要逆向 billing header 的生成邏輯才能解。

**5. Token/IP 綁定**：OAuth token 可能在 server side 綁定 device ID（`~/Library/Application Support/Claude/ant-did`）和來源 IP。從不同環境使用同一 token 是 proxy 層無法偽造的。
