import asyncio
import random

from .cli import ARGS
from .auth_inject import load_auth_config
from .upstream import forward_to_upstream
from .constants import G, D, X

_init_sequence_done = False

INIT_ENDPOINTS = [
    {"method": "GET", "path": "/api/oauth/claude_cli/client_data"},
    {"method": "GET", "path": "/api/claude_code_penguin_mode"},
    {"method": "GET", "path": "/api/claude_code_grove"},
    {"method": "GET", "path": "/api/oauth/account/settings"},
]


async def replay_init_sequence(config_path=None):
    global _init_sequence_done

    if ARGS["mode"] != "inject":
        return
    if _init_sequence_done:
        return
    _init_sequence_done = True

    try:
        config = load_auth_config(config_path)
    except (FileNotFoundError, Exception):
        return

    print(f"{G}  [inject] 重放初始化序列 ({len(INIT_ENDPOINTS)} requests)...{X}")

    cfg_headers = config.get("headers", {})
    headers = {
        "authorization": cfg_headers.get("authorization", ""),
        "user-agent": cfg_headers.get("user-agent", "claude-cli/2.1.81 (external, cli)"),
        "content-type": "application/json",
    }
    # Init requests only need oauth beta
    captured_betas = [b for b in cfg_headers.get("anthropic-beta", "").split(",") if b]
    oauth_beta = next((b for b in captured_betas if "oauth" in b), None)
    if oauth_beta:
        headers["anthropic-beta"] = oauth_beta

    for ep in INIT_ENDPOINTS:
        try:
            resp = await asyncio.wait_for(
                forward_to_upstream(
                    "api.anthropic.com", 443,
                    ep["method"], ep["path"],
                    headers, ""
                ),
                timeout=10.0,
            )
            # Consume response body
            upstream_reader = resp["reader"]
            try:
                while True:
                    data = await asyncio.wait_for(upstream_reader.read(65536), timeout=5.0)
                    if not data:
                        break
            except (asyncio.TimeoutError, Exception):
                pass
            # Close upstream writer
            try:
                resp["writer"].close()
            except Exception:
                pass
            print(f"{D}    {ep['method']} {ep['path']} → {resp['status_code']}{X}")
            # Random delay to simulate real startup
            await asyncio.sleep(0.05 + random.random() * 0.15)
        except asyncio.TimeoutError:
            print(f"{D}    {ep['method']} {ep['path']} → timeout{X}")
        except Exception as err:
            print(f"{D}    {ep['method']} {ep['path']} → error: {err}{X}")

    print(f"{G}  [inject] 初始化序列完成{X}")


def reset_init_sequence():
    global _init_sequence_done
    _init_sequence_done = False
