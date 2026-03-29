# Web UI

ChatGPT 風格的聊天介面，透過 inject proxy 呼叫 Claude API。

## 啟動

```bash
npm install                              # 首次安裝依賴
make inject &                            # 啟動 inject proxy
node src/client/web/web.mjs              # 啟動 Web UI
open http://localhost:3000               # 打開瀏覽器
```

## 環境變數

| 環境變數 | 預設值 | 說明 |
|----------|--------|------|
| `WEB_PORT` | `3000` | Web server port |
| `PROXY_URL` | `http://localhost:8888` | inject proxy 位址 |
| `MODEL` | `claude-sonnet-4-20250514` | 模型名稱 |

支援串流回應、多輪對話、暗色主題。
