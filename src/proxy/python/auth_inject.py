import json
import os
import re

from .cli import ARGS
from .constants import G, X

_auth_config_cache = None


def load_auth_config(config_path=None):
    global _auth_config_cache
    if _auth_config_cache is not None:
        return _auth_config_cache

    path = config_path or ARGS["config"]
    if not os.path.exists(path):
        raise FileNotFoundError(
            f"auth-config.json 不存在: {path}\n請先用 --learn 模式捕獲認證。"
        )

    with open(path, "r") as f:
        _auth_config_cache = json.load(f)
    return _auth_config_cache


def reset_auth_config_cache():
    global _auth_config_cache
    _auth_config_cache = None


def inject_auth(hostname, headers, request_path, body, config_path=None):
    if not re.search(r"anthropic", hostname, re.IGNORECASE):
        return {"headers": headers, "path": request_path, "body": body}

    try:
        config = load_auth_config(config_path)
    except (FileNotFoundError, json.JSONDecodeError):
        return {"headers": headers, "path": request_path, "body": body}

    new_headers = dict(headers)

    # Remove original auth
    new_headers.pop("x-api-key", None)
    new_headers.pop("authorization", None)

    # Inject captured auth
    cfg_headers = config.get("headers", {})
    if cfg_headers.get("authorization"):
        new_headers["authorization"] = cfg_headers["authorization"]
    elif cfg_headers.get("x-api-key"):
        new_headers["x-api-key"] = cfg_headers["x-api-key"]

    # Override user-agent
    if cfg_headers.get("user-agent"):
        new_headers["user-agent"] = cfg_headers["user-agent"]

    # Ensure anthropic-version
    if "anthropic-version" not in new_headers:
        new_headers["anthropic-version"] = cfg_headers.get("anthropic-version", "2023-06-01")

    # anthropic-beta: merge claude-code + oauth betas
    captured_betas = [b for b in cfg_headers.get("anthropic-beta", "").split(",") if b]
    required_betas = [b for b in captured_betas if "oauth" in b or "claude-code" in b]
    if required_betas:
        existing_beta = new_headers.get("anthropic-beta", "")
        existing_set = set(b for b in existing_beta.split(",") if b)
        for b in required_betas:
            existing_set.add(b)
        new_headers["anthropic-beta"] = ",".join(existing_set)

    # Inject billing header into request body system prompt
    effective_body = body
    if config.get("billingHeader") and re.match(r"^/v1/messages", request_path) and body:
        try:
            parsed = json.loads(body)
            system = parsed.get("system")
            if isinstance(system, list):
                system_arr = list(system)
            elif isinstance(system, str):
                system_arr = [{"type": "text", "text": system}]
            else:
                system_arr = []

            has_billing = any(
                s.get("type") == "text"
                and isinstance(s.get("text"), str)
                and s["text"].startswith("x-anthropic-billing-header:")
                for s in system_arr
            )
            if not has_billing:
                system_arr.insert(0, {"type": "text", "text": config["billingHeader"]})
                print(f"{G}  [inject] 已注入 billing header{X}")

            # Inject system prompt template if user request is missing/short
            sys_template = config.get("systemTemplate") or []
            if len(sys_template) > 0 and len(system_arr) <= 1:
                system_arr.extend(sys_template)
                print(f"{G}  [inject] 已注入 system prompt 模板 ({len(sys_template)} blocks){X}")

            parsed["system"] = system_arr

            # Inject tools if missing
            tools_template = config.get("toolsTemplate") or []
            if len(tools_template) > 0 and not parsed.get("tools"):
                parsed["tools"] = tools_template
                print(f"{G}  [inject] 已注入 tools 模板 ({len(tools_template)} tools){X}")

            effective_body = json.dumps(parsed)
        except (json.JSONDecodeError, TypeError):
            pass

    # Append captured query string
    effective_path = request_path
    endpoint_path = config.get("endpointPath", "")
    if endpoint_path and re.match(r"^/v1/messages$", request_path):
        if "?" in endpoint_path:
            captured_query = endpoint_path.split("?", 1)[1]
            effective_path = f"{request_path}?{captured_query}"
            print(f"{G}  [inject] 補充 query: {request_path} → {effective_path}{X}")

    return {"headers": new_headers, "path": effective_path, "body": effective_body}
