"""
Token Injection Proxy (Python) — 教育用途

三種運行模式：
  python -m src.proxy.python              # observe — 純觀察（預設）
  python -m src.proxy.python --learn      # learn   — 攔截並儲存 Claude Code 的 auth
  python -m src.proxy.python --inject     # inject  — 對所有 Anthropic 請求注入已儲存的 auth

零 pip 依賴，純 Python 標準庫。
"""

import asyncio
import json
import sys

from .cli import ARGS
from .constants import CA_CERT_PATH, G, D, Y, R, B, X
from .ca import setup_ca
from .auth_inject import load_auth_config
from .logger import log_banner
from .handlers import handle_client


async def main():
    setup_ca()

    # Validate inject config at startup
    if ARGS["mode"] == "inject":
        try:
            config = load_auth_config()
            key = config.get("headers", {}).get("x-api-key", "")
            if key:
                masked = key[:10] + "..." + key[-4:]
            else:
                masked = "(no x-api-key, using authorization)"
            print(f"{G}✓ 已載入認證設定: {masked}{X}")
            print(f"{D}  捕獲時間: {config.get('capturedAt')}{X}")
        except Exception as err:
            print(f"{R}{B}✗ {err}{X}")
            sys.exit(1)

    server = await asyncio.start_server(
        handle_client, "127.0.0.1", ARGS["port"],
    )

    addr = server.sockets[0].getsockname()
    actual_port = addr[1]

    log_banner()
    print(f"{G}{B}✓ Proxy 監聽中: http://localhost:{actual_port}{X}")

    if ARGS["mode"] == "observe":
        print(f"\n{Y}使用方式：{X}")
        print(f"{D}  https_proxy=http://localhost:{actual_port} NODE_EXTRA_CA_CERTS={CA_CERT_PATH} claude{X}")
    elif ARGS["mode"] == "learn":
        print(f"\n{Y}請在另一個 terminal 啟動 Claude Code，指向此 proxy：{X}")
        print(f"{D}  https_proxy=http://localhost:{actual_port} NODE_EXTRA_CA_CERTS={CA_CERT_PATH} claude{X}")
        print(f"{D}  在 Claude Code 中發送任意請求，即可捕獲 auth。{X}")
    elif ARGS["mode"] == "inject":
        print(f"\n{Y}所有經過此 proxy 的 Anthropic 請求將自動注入已儲存的認證。{X}")
        print(f"{D}  範例：{X}")
        print(f"{D}  curl --proxy http://localhost:{actual_port} --cacert {CA_CERT_PATH} \\{X}")
        print(f"{D}    https://api.anthropic.com/v1/messages \\{X}")
        print(f"{D}    -H \"content-type: application/json\" \\{X}")
        print(f"{D}    -d '{{\"model\":\"claude-sonnet-4-20250514\",\"max_tokens\":100,\"messages\":[{{\"role\":\"user\",\"content\":\"hi\"}}]}}'{X}")

    print()

    # IPC ready notification
    ready_msg = {"type": "ready", "port": actual_port, "mode": ARGS["mode"]}
    print(f"__IPC__:{json.dumps(ready_msg)}", flush=True)

    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
