# 架構與原理

## 原理

Claude Code Max 登入後取得 OAuth Bearer token（`sk-ant-oat01-...`），透過 `Authorization` header 打 `api.anthropic.com/v1/messages?beta=true`，同時在 system prompt 中夾帶 `x-anthropic-billing-header` 作為計費標記。

本 proxy 透過 MITM 攔截這些認證資訊，再自動注入到任何其他工具的請求中。

## 呼叫流程圖

```mermaid
sequenceDiagram
    participant CC as Claude Code
    participant P as Proxy :8888
    participant A as api.anthropic.com

    rect rgb(255, 240, 230)
    Note over CC,A: Learn 模式 — 捕獲認證
    CC->>P: CONNECT api.anthropic.com:443
    P-->>CC: 200 Connection Established
    Note over P: TLS MITM（動態憑證）
    CC->>P: POST /v1/messages?beta=true<br/>Authorization: Bearer sk-ant-oat01-...<br/>anthropic-beta: claude-code-...,oauth-...<br/>body: { system: [billing-header], ... }
    P->>P: captureAuth()<br/>→ 寫入 data/auth-config.json
    P->>A: 原封轉發
    A-->>P: 200 streaming response
    P-->>CC: 原封回傳
    end

    rect rgb(230, 255, 230)
    Note over CC,A: Inject 模式 — 注入認證
    participant T as 任意工具 (curl 等)
    T->>P: CONNECT api.anthropic.com:443
    P-->>T: 200 Connection Established
    T->>P: POST /v1/messages<br/>（不帶任何 key）<br/>body: { messages: [...] }
    P->>P: injectAuth()<br/>→ 注入 Authorization header<br/>→ 注入 billing-header 到 system<br/>→ 補充 ?beta=true
    P->>A: POST /v1/messages?beta=true<br/>Authorization: Bearer sk-ant-oat01-...<br/>anthropic-beta: claude-code-...,oauth-...<br/>body: { system: [billing-header], ... }
    A-->>P: 200 response
    P-->>T: 原封回傳
    end
```

## 專案結構

```
├── src/
│   ├── proxy/                    # 後端：MITM proxy 核心
│   │   ├── ts/                   # TypeScript/Node.js 版（零 npm 依賴）
│   │   │   ├── package.json      # "type": "module"，無依賴
│   │   │   ├── index.mjs         # re-export + server 啟動 + IPC
│   │   │   ├── constants.mjs     # PROJECT_ROOT, DATA_DIR, ANSI 顏色
│   │   │   ├── cli.mjs           # parseArgs(), ARGS singleton
│   │   │   ├── ca.mjs            # setupCA(), generateCertForDomain()
│   │   │   ├── auth-capture.mjs  # captureAuth()
│   │   │   ├── auth-inject.mjs   # injectAuth(), loadAuthConfig()
│   │   │   ├── rate-limit.mjs    # acquireSlot(), rateLimitWait()
│   │   │   ├── init-sequence.mjs # replayInitSequence()
│   │   │   ├── http.mjs          # parseHTTPFromSocket(), decodeChunked()
│   │   │   ├── upstream.mjs      # forwardToUpstream(), streamResponseBack()
│   │   │   ├── handlers.mjs      # handleTLSConnection(), handleConnect()
│   │   │   └── logger.mjs        # logBanner(), detectProvider(), 所有 log*
│   │   │
│   │   └── python/               # Python 版（零 pip 依賴，純 stdlib）
│   │       ├── __init__.py       # 空，支援 python -m
│   │       ├── __main__.py       # 入口：asyncio server 啟動 + IPC ready
│   │       ├── constants.py      # PROJECT_ROOT, DATA_DIR, ANSI 顏色
│   │       ├── cli.py            # parse_args(), ARGS dict singleton
│   │       ├── ca.py             # setup_ca(), generate_cert_for_domain()
│   │       ├── auth_capture.py   # capture_auth(), reset_capture_state()
│   │       ├── auth_inject.py    # inject_auth(), load_auth_config()
│   │       ├── rate_limit.py     # acquire_slot(), rate_limit_wait()
│   │       ├── init_sequence.py  # replay_init_sequence()
│   │       ├── http_parser.py    # parse_http_from_reader(), decode_chunked()
│   │       ├── upstream.py       # forward_to_upstream(), stream_response_back()
│   │       ├── handlers.py       # handle_tls_connection(), handle_connect()
│   │       └── logger.py         # log_banner(), detect_provider(), 所有 log_*
│   │
│   └── client/                   # Client 端（共用 @anthropic-ai/sdk + undici）
│       ├── package.json          # npm 依賴
│       ├── cli/
│       │   └── index.mjs         # SDK CLI client
│       └── web/
│           ├── web.mjs           # Chat Web UI server
│           └── index.html        # Chat UI HTML
│
├── tests/
│   ├── test-proxy.mjs            # Node.js 自動化測試（32 tests）
│   └── test_python_proxy.py      # Python 單元測試（29 tests）
├── data/                         # 執行期產生的檔案（CA 憑證、auth-config）
│   └── .gitkeep
├── docs/                         # 文件
├── Makefile                      # 所有操作的進入點
└── README.md
```

## 零依賴

**Node.js 版** — 純 Node.js 內建模組（`http`、`https`、`tls`、`crypto`），不需要 `npm install`。

**Python 版** — 純 Python 標準庫（`asyncio`、`ssl`、`subprocess`、`json`、`os`、`pathlib`），不需要 `pip install`。Python 3.10+。

兩個版本共用 `data/` 目錄（CA 憑證、`auth-config.json` 互通）。可用 TS learn → Python inject，反之亦然。

Web UI 和 SDK Client 需要 `undici` 和 `@anthropic-ai/sdk`。
