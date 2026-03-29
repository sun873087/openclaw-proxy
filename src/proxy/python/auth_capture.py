import json
import os
import re
from datetime import datetime, timezone

from .cli import ARGS
from .constants import G, Y, B, X

_auth_captured = False
_auth_captured_from_messages = False


def capture_auth(hostname, headers, request_path, body):
    global _auth_captured, _auth_captured_from_messages

    if ARGS["mode"] != "learn":
        return False
    if not re.search(r"anthropic", hostname, re.IGNORECASE):
        return False

    api_key = headers.get("x-api-key")
    auth = headers.get("authorization")
    if not api_key and not auth:
        return False

    is_messages_request = bool(re.match(r"^/v1/messages", request_path))

    if _auth_captured_from_messages:
        return False
    if _auth_captured and not is_messages_request:
        return False

    # Extract interesting headers
    captured = {}
    interesting_keys = [
        "x-api-key",
        "authorization",
        "user-agent",
        "anthropic-version",
        "anthropic-beta",
        "anthropic-dangerous-direct-browser-access",
    ]
    for key in interesting_keys:
        if key in headers:
            captured[key] = headers[key]
    # Also capture all anthropic-* headers
    for key, val in headers.items():
        if key.startswith("anthropic-") and key not in captured:
            captured[key] = val

    # Extract billing header, system template, tools from body
    billing_header = None
    system_template = None
    tools_template = None
    if body and is_messages_request:
        try:
            parsed = json.loads(body)
            system = parsed.get("system")
            if isinstance(system, list):
                system_arr = system
            elif isinstance(system, str):
                system_arr = [{"type": "text", "text": system}]
            else:
                system_arr = []

            for item in system_arr:
                if (
                    item.get("type") == "text"
                    and isinstance(item.get("text"), str)
                    and item["text"].startswith("x-anthropic-billing-header:")
                ):
                    billing_header = item["text"]
                    break

            system_template = [
                s for s in system_arr
                if not (
                    s.get("type") == "text"
                    and isinstance(s.get("text"), str)
                    and s["text"].startswith("x-anthropic-billing-header:")
                )
            ]

            tools = parsed.get("tools")
            if tools and len(tools) > 0:
                tools_template = tools
        except (json.JSONDecodeError, TypeError):
            pass

    config = {
        "capturedAt": datetime.now(timezone.utc).isoformat(),
        "source": "claude-code",
        "headers": captured,
        "billingHeader": billing_header,
        "systemTemplate": system_template,
        "toolsTemplate": tools_template,
        "endpointPath": request_path or None,
        "targetHost": "api.anthropic.com",
        "rateLimit": {
            "minIntervalMs": 1000,
            "maxConcurrent": 3,
        },
    }

    config_path = ARGS["config"]
    with open(config_path, "w") as f:
        json.dump(config, f, indent=2)
    try:
        os.chmod(config_path, 0o600)
    except OSError:
        pass

    _auth_captured = True
    if is_messages_request:
        _auth_captured_from_messages = True

    masked = (api_key[:10] + "..." + api_key[-4:]) if api_key else "(authorization header)"
    label = (
        "✓ Auth 已捕獲（從 /v1/messages）！"
        if is_messages_request
        else "⏳ Auth 已捕獲（等待 /v1/messages 覆蓋...）"
    )
    print(f"\n{G}{B}{label}{X}")
    print(f"{G}  Key: {masked}{X}")
    print(f"{G}  Path: {request_path}{X}")
    print(f"{G}  儲存至: {config_path}{X}")
    if is_messages_request:
        print(f"{Y}  現在可以切換到 inject 模式：python -m src.proxy.python --inject{X}\n")

    return True


def reset_capture_state():
    global _auth_captured, _auth_captured_from_messages
    _auth_captured = False
    _auth_captured_from_messages = False
