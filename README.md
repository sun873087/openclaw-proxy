# Token Injection Proxy

HTTPS MITM Proxy，可攔截 Claude Code Max 的認證資訊並注入到其他工具的請求中。

**僅供安全研究與教育用途。**

## 快速開始

```bash
# 首次設定（做一次就好）
make install                        # 安裝 npm 依賴
make capture                        # 捕獲 auth（背景 proxy + Claude Code）
                                    #   在 Claude Code 中發一則訊息 → Ctrl+C
claude setup-token                  # 產生一年期 token，複製它
make auth TOKEN=sk-ant-oat01-...    # 寫入 auth-config（保留捕獲的 headers）

# 日常使用
make up                             # 一鍵：inject proxy + web UI
```

也可以用 Python 版：`make capture-py` → `make auth TOKEN=...` → `make up-py`。

## 指令一覽

```bash
make help           # 顯示所有可用指令
```

### 一鍵操作

| 指令 | 說明 |
|------|------|
| `make auth TOKEN=...` | 設定 auth（或不帶 TOKEN 自動讀 macOS Keychain） |
| `make up` | inject proxy + web UI（TS 版） |
| `make up-py` | inject proxy + web UI（Python 版） |
| `make capture` | 捕獲 auth：背景 learn proxy + Claude Code（TS 版） |
| `make capture-py` | 捕獲 auth：背景 learn proxy + Claude Code（Python 版） |
| `make stop` | 停止所有背景 proxy / web 程序 |

### Proxy（個別操作）

| 指令 | 說明 |
|------|------|
| `make learn` | TS proxy — learn 模式 |
| `make inject` | TS proxy — inject 模式 |
| `make observe` | TS proxy — observe 模式 |
| `make py-learn` | Python proxy — learn 模式 |
| `make py-inject` | Python proxy — inject 模式 |
| `make py-observe` | Python proxy — observe 模式 |

### Client

| 指令 | 說明 |
|------|------|
| `make web` | 啟動 Chat Web UI（需先啟動 inject proxy） |
| `make claude` | 透過 proxy 啟動 Claude Code |
| `make client` | 互動式 SDK client |
| `make ask Q="問題"` | 單次提問 |
| `make stream Q="問題"` | 串流提問 |
| `make curl-test` | curl 測試請求 |

### 測試與清理

| 指令 | 說明 |
|------|------|
| `make test` | Node.js 自動化測試（32 tests） |
| `make py-test` | Python 單元測試（29 tests） |
| `make clean` | 清除 CA 憑證與 auth-config |

可用環境變數：`PORT`（預設 8888）、`MODEL`、`WEB_PORT`（預設 3000）。

```bash
make up PORT=9999                    # 自訂 port
make ask Q="what is 2+2?"           # 單次提問
make stream Q="寫一首詩" MODEL=claude-opus-4-0-20250514  # 串流 + 指定模型
```

## 注意事項

- 首次需 `make capture` 捕獲正確的 `anthropic-beta` headers 和 billing header
- 之後用 `claude setup-token` 取得一年期 token，`make auth TOKEN=...` 只替換 token
- Token 過期後只需重新 `claude setup-token` + `make auth TOKEN=...`
- 若 `anthropic-beta` headers 過期（Claude Code 大版本更新），需重新 `make capture`
- inject 模式有內建 rate limit（預設 1 秒最小間隔），避免觸發異常偵測
- 401/403 回應時 proxy 會提示 token 可能過期
- Claude Code Max 認證三要素：OAuth Bearer token + `anthropic-beta` headers + billing header，缺一不可

## Proxy 雙版本

| | Node.js (TS) | Python |
|---|---|---|
| 路徑 | `src/proxy/ts/` | `src/proxy/python/` |
| 依賴 | 零 npm 依賴 | 零 pip 依賴（純 stdlib） |
| 執行 | `make up` | `make up-py` |
| 測試 | `make test`（32 tests） | `make py-test`（29 tests） |
| 互通 | 共用 `data/auth-config.json`，TS 捕獲 → Python 注入，反之亦然 |

## 文件

| 文件 | 說明 |
|------|------|
| [架構與原理](docs/architecture.md) | 原理、流程圖、專案結構、零依賴說明 |
| [auth-config.json](docs/auth-config.md) | 設定檔格式、欄位說明、CA 憑證 |
| [inject 偽裝機制](docs/inject-disguise.md) | 6 項偽裝策略、Prompt Caching 實測 |
| [偵測風險分析](docs/detection-analysis.md) | 6 個偵測向量的處理狀態與細節 |
| [Web UI](docs/web-ui.md) | Chat 介面啟動方式與環境變數 |
| [SDK Client](docs/sdk-client.md) | SDK client 使用模式、環境變數、原理 |
| [測試](docs/testing.md) | 自動化測試與端對端測試結果 |
