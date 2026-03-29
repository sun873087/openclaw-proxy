.PHONY: help install learn inject observe web client test clean stop \
       py-learn py-inject py-observe py-test \
       up up-py capture capture-py auth

PORT     ?= 8888
MODEL    ?= claude-sonnet-4-20250514
WEB_PORT ?= 3000
CA_CERT   = data/ca-cert.pem

help: ## 顯示所有可用指令
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

install: ## 安裝 npm 依賴（cli + web + proxy）
	cd src/client/cli && npm install
	cd src/client/web && npm install
	cd src/proxy/ts && npm install

# ─── Proxy（零依賴）──────────────────────────────────────────

learn: ## 啟動 proxy（learn 模式，捕獲 auth）
	node src/proxy/ts/index.mjs --learn --port $(PORT)

inject: ## 啟動 proxy（inject 模式，注入 auth）
	node src/proxy/ts/index.mjs --inject --port $(PORT)

observe: ## 啟動 proxy（observe 模式，純觀察）
	node src/proxy/ts/index.mjs --observe --port $(PORT)

# ─── Python Proxy（零依賴）─────────────────────────────────────

py-learn: ## 啟動 Python proxy（learn 模式）
	python3 -m src.proxy.python --learn --port $(PORT)

py-inject: ## 啟動 Python proxy（inject 模式）
	python3 -m src.proxy.python --inject --port $(PORT)

py-observe: ## 啟動 Python proxy（observe 模式）
	python3 -m src.proxy.python --observe --port $(PORT)

py-test: ## 執行 Python proxy 單元測試
	python3 -m unittest discover -s tests -p "test_python_*.py" -v

# ─── Auth ──────────────────────────────────────────────────────

auth: ## 設定 auth：make auth TOKEN=sk-ant-...（或自動讀 Keychain）
	python3 -m src.proxy.python.extract_auth $(if $(TOKEN),--token $(TOKEN),)

# ─── 一鍵啟動 ─────────────────────────────────────────────────

up: stop ## 一鍵：inject proxy + web UI（需先完成 capture）
	@node src/proxy/ts/index.mjs --inject --port $(PORT) & echo $$! > .proxy.pid
	@sleep 1
	@echo "\033[32m✓ Proxy (inject) 已在背景啟動 PID $$(cat .proxy.pid)\033[0m"
	WEB_PORT=$(WEB_PORT) MODEL=$(MODEL) node src/client/web/web.mjs; make stop

up-py: stop ## 一鍵：Python inject proxy + web UI
	@python3 -m src.proxy.python --inject --port $(PORT) & echo $$! > .proxy.pid
	@sleep 1
	@echo "\033[32m✓ Python Proxy (inject) 已在背景啟動 PID $$(cat .proxy.pid)\033[0m"
	WEB_PORT=$(WEB_PORT) MODEL=$(MODEL) node src/client/web/web.mjs; make stop

capture: stop ## 一鍵：learn proxy + Claude Code（捕獲 auth）
	@node src/proxy/ts/index.mjs --learn --port $(PORT) & echo $$! > .proxy.pid
	@sleep 1
	@echo "\033[32m✓ Proxy (learn) 已在背景啟動 PID $$(cat .proxy.pid)\033[0m"
	@echo "\033[33m  捕獲 auth 後按 Ctrl+C 離開，再執行 make up\033[0m"
	https_proxy=http://localhost:$(PORT) NODE_EXTRA_CA_CERTS=./$(CA_CERT) claude; make stop

capture-py: stop ## 一鍵：Python learn proxy + Claude Code
	@python3 -m src.proxy.python --learn --port $(PORT) & echo $$! > .proxy.pid
	@sleep 1
	@echo "\033[32m✓ Python Proxy (learn) 已在背景啟動 PID $$(cat .proxy.pid)\033[0m"
	@echo "\033[33m  捕獲 auth 後按 Ctrl+C 離開，再執行 make up-py\033[0m"
	https_proxy=http://localhost:$(PORT) NODE_EXTRA_CA_CERTS=./$(CA_CERT) claude; make stop

# ─── Claude Code 走 proxy ────────────────────────────────────

claude: ## 透過 proxy 啟動 Claude Code（搭配 learn 使用）
	https_proxy=http://localhost:$(PORT) NODE_EXTRA_CA_CERTS=./$(CA_CERT) claude

# ─── Web UI ──────────────────────────────────────────────────

web: ## 啟動 Chat Web UI（需先 make inject）
	WEB_PORT=$(WEB_PORT) MODEL=$(MODEL) node src/client/web/web.mjs

# ─── SDK Client ──────────────────────────────────────────────

client: ## 互動式 SDK client（需先 make inject）
	node src/client/cli/index.mjs

ask: ## 單次提問：make ask Q="你的問題"
	node src/client/cli/index.mjs "$(Q)"

stream: ## 串流提問：make stream Q="你的問題"
	node src/client/cli/index.mjs --stream "$(Q)"

# ─── curl 快捷 ───────────────────────────────────────────────

curl-test: ## 用 curl 透過 proxy 發送測試請求
	curl --proxy http://localhost:$(PORT) --cacert $(CA_CERT) \
		https://api.anthropic.com/v1/messages \
		-H "content-type: application/json" \
		-d '{"model":"$(MODEL)","max_tokens":100,"messages":[{"role":"user","content":"hi"}]}'

# ─── 測試 ────────────────────────────────────────────────────

test: ## 執行自動化測試（32 tests）
	node --test tests/test-proxy.mjs

# ─── 清理 ────────────────────────────────────────────────────

clean: ## 清除執行期產生的檔案（CA 憑證、auth-config）
	rm -f data/ca-cert.pem data/ca-key.pem data/ca-cert.srl data/auth-config.json

stop: ## 停止所有背景 proxy / web 程序
	-pkill -f "node src/proxy" 2>/dev/null || true
	-pkill -f "node src/client/web" 2>/dev/null || true
	-pkill -f "python.*src.proxy.python" 2>/dev/null || true
	-rm -f .proxy.pid
	@echo "已停止所有程序"
