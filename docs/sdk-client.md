# SDK Client（src/client/cli/index.mjs）

透過 Anthropic SDK 使用 inject proxy，不需要設定任何 API key。

## 前置

```bash
npm install                              # 首次安裝 @anthropic-ai/sdk + undici
make inject &                            # 先啟動 inject proxy
```

## 三種使用模式

```bash
node src/client/cli/index.mjs "what is 2+2?"       # 單次提問
node src/client/cli/index.mjs --stream "寫一首詩"   # 串流輸出
node src/client/cli/index.mjs                       # 互動式 REPL
```

## 環境變數

| 變數 | 預設值 | 說明 |
|------|--------|------|
| `PROXY_URL` | `http://localhost:8888` | inject proxy 位址 |
| `MODEL` | `claude-sonnet-4-20250514` | 模型名稱 |
| `MAX_TOKENS` | `1024` | 最大輸出 tokens |

## 原理

```javascript
// SDK 設定 dummy key，實際認證由 proxy 注入
const client = new Anthropic({
  apiKey: "dummy-key-injected-by-proxy",
  fetchOptions: { dispatcher: proxyAgent },  // undici ProxyAgent → 走 proxy
});
```

SDK 發出的請求經過 inject proxy 時，proxy 自動注入 OAuth token、billing header、system prompt 模板、tools 定義，使請求看起來像真正的 Claude Code。
