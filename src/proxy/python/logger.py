import re
import sys
import json
from datetime import datetime, timezone

from .cli import ARGS
from .constants import R, G, Y, C, D, B, X

_request_count = 0


def log_banner():
    mode_label = {
        "observe": "OBSERVE（純觀察）",
        "learn": "LEARN（捕獲 Auth）",
        "inject": "INJECT（注入 Auth）",
    }.get(ARGS["mode"], ARGS["mode"])

    print(f"""
{R}{B}╔══════════════════════════════════════════════════════════╗
║     ⚠  Token Injection Proxy - 教育用途 PoC  ⚠         ║
║                                                          ║
║  本工具僅供安全研究與教育用途                             ║
║  請勿用於未經授權的行為                                   ║
╚══════════════════════════════════════════════════════════╝{X}
""")
    print(f"{G}{B}  模式: {mode_label}{X}")


def log_separator(label):
    global _request_count
    _request_count += 1
    req_id = _request_count
    print(f"\n{Y}{'═' * 60}{X}")
    print(f"{Y}  #{req_id} {label} - {datetime.now(timezone.utc).isoformat()}{X}")
    print(f"{Y}{'═' * 60}{X}")
    return req_id


def detect_provider(hostname, path=None):
    if re.search(r"anthropic", hostname, re.IGNORECASE):
        return "Anthropic"
    if re.search(r"azure.*openai|openai.*azure", hostname, re.IGNORECASE):
        return "Azure OpenAI"
    if re.search(r"openai", hostname, re.IGNORECASE):
        return "OpenAI"
    if re.search(r"googleapis|generativelanguage", hostname, re.IGNORECASE):
        return "Google"
    if re.search(r"githubcopilot|copilot", hostname, re.IGNORECASE):
        return "GitHub Copilot"
    if re.search(r"mistral", hostname, re.IGNORECASE):
        return "Mistral"
    if re.search(r"cohere", hostname, re.IGNORECASE):
        return "Cohere"
    if path and "/v1/chat/completions" in path:
        return "OpenAI-compatible"
    if path and "/v1/messages" in path:
        return "Anthropic-compatible"
    return None


def log_intercepted_credentials(headers):
    print(f"\n{R}{B}🔑 攔截到的憑證：{X}")

    found = False

    api_key = headers.get("x-api-key")
    if api_key:
        found = True
        masked = api_key[:10] + "..." + api_key[-4:]
        print(f"{R}  x-api-key: {masked}{X}")
        print(f"{D}  (完整長度: {len(api_key)} chars){X}")

    auth = headers.get("authorization")
    if auth:
        found = True
        token = re.sub(r"^Bearer\s+", "", auth, flags=re.IGNORECASE)
        masked = token[:10] + "..." + token[-4:]
        print(f"{R}  Authorization: Bearer {masked}{X}")
        print(f"{D}  (完整長度: {len(token)} chars){X}")

    if not found:
        print(f"{D}  (未偵測到憑證){X}")


def log_request_info(method, url, headers, body, hostname):
    provider = detect_provider(hostname, url)
    print(f"\n{C}📡 請求資訊：{X}")
    print(f"{C}  {method} https://{hostname}{url}{X}")
    if provider:
        print(f"{G}{B}  🏷️  Provider: {provider}{X}")

    interesting_headers = [
        "anthropic-version",
        "anthropic-beta",
        "content-type",
        "user-agent",
        "x-goog-api-key",
    ]
    for h in interesting_headers:
        if h in headers:
            print(f"{D}  {h}: {headers[h]}{X}")

    if not body:
        return

    try:
        parsed = json.loads(body)

        if parsed.get("model"):
            print(f"\n{G}🤖 Model: {B}{parsed['model']}{X}")

        if parsed.get("max_tokens"):
            print(f"{G}📏 Max tokens: {parsed['max_tokens']}{X}")

        if "stream" in parsed:
            print(f"{G}🌊 Streaming: {parsed['stream']}{X}")

        system = parsed.get("system")
        if system:
            system_text = system if isinstance(system, str) else json.dumps(system)
            preview = system_text[:200]
            ellipsis = "..." if len(system_text) > 200 else ""
            print(f"\n{G}📋 System prompt (前 200 字):{X}")
            print(f"{D}  {preview}{ellipsis}{X}")

        messages = parsed.get("messages", [])
        if messages:
            print(f"\n{G}💬 對話訊息 (共 {len(messages)} 則):{X}")
            for msg in messages[-3:]:
                content = msg.get("content", "")
                content = content if isinstance(content, str) else json.dumps(content)
                preview = content[:150]
                ellipsis = "..." if len(content) > 150 else ""
                print(f"{D}  [{msg.get('role', '?')}] {preview}{ellipsis}{X}")
            if len(messages) > 3:
                print(f"{D}  ... 省略前 {len(messages) - 3} 則{X}")

        tools = parsed.get("tools", [])
        if tools:
            tool_names = ", ".join(t.get("name", "?") for t in tools)
            print(f"\n{G}🔧 Tools ({len(tools)}): {tool_names}{X}")
    except (json.JSONDecodeError, TypeError):
        print(f"{D}  (無法解析 body){X}")


def log_response_info(status_code, headers, hostname):
    print(f"\n{C}📨 回應狀態: {status_code}{X}")

    if (
        ARGS["mode"] == "inject"
        and status_code in (401, 403)
        and re.search(r"anthropic", hostname or "", re.IGNORECASE)
    ):
        print(f"{R}{B}⚠  Auth 被拒！API key 可能已過期，請重新用 --learn 模式捕獲。{X}")

    rate_limit_headers = [
        "anthropic-ratelimit-requests-limit",
        "anthropic-ratelimit-requests-remaining",
        "anthropic-ratelimit-tokens-limit",
        "anthropic-ratelimit-tokens-remaining",
        "x-ratelimit-limit-requests",
        "x-ratelimit-remaining-requests",
        "x-ratelimit-limit-tokens",
        "x-ratelimit-remaining-tokens",
    ]
    has_rate_limit = any(h in headers for h in rate_limit_headers)
    if has_rate_limit:
        print(f"{G}📊 Rate limit 資訊：{X}")
        for h in rate_limit_headers:
            if h in headers:
                short = h.replace("anthropic-ratelimit-", "").replace("x-ratelimit-", "")
                print(f"{D}  {short}: {headers[h]}{X}")


def log_sse_content(chunk):
    text = chunk.decode("utf-8", errors="replace") if isinstance(chunk, bytes) else chunk
    lines = text.split("\n")

    for line in lines:
        if not line.startswith("data: "):
            continue
        data = line[6:].strip()
        if data == "[DONE]":
            continue

        try:
            event = json.loads(data)

            if event.get("type") == "message_start" and event.get("message"):
                msg = event["message"]
                print(f"\n{G}📥 回應開始:{X}")
                print(f"{D}  model: {msg.get('model')}{X}")
                print(f"{D}  id: {msg.get('id')}{X}")
                usage = msg.get("usage")
                if usage:
                    print(f"{D}  input_tokens: {usage.get('input_tokens')}{X}")

            if (
                event.get("type") == "content_block_delta"
                and event.get("delta", {}).get("type") == "text_delta"
            ):
                sys.stdout.write(f"{D}{event['delta']['text']}{X}")

            if event.get("type") == "message_delta" and event.get("usage"):
                print(f"\n{G}📊 Output tokens: {event['usage'].get('output_tokens')}{X}")

            choices = event.get("choices", [])
            if choices and choices[0].get("delta", {}).get("content"):
                sys.stdout.write(f"{D}{choices[0]['delta']['content']}{X}")

            if event.get("usage", {}).get("total_tokens"):
                print(f"\n{G}📊 Total tokens: {event['usage']['total_tokens']}{X}")
        except (json.JSONDecodeError, TypeError, IndexError, KeyError):
            pass
