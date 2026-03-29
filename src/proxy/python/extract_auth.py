"""
生成或更新 auth-config.json。

取得 token 的方式（優先順序）：
  1. --token TOKEN        直接傳入（搭配 claude setup-token，一年期）
  2. 環境變數              CLAUDE_CODE_OAUTH_TOKEN
  3. macOS Keychain        自動讀取（短期 token）

如果 auth-config.json 已存在（由 make capture 產生），
只替換 token，保留正確的 anthropic-beta、billingHeader 等。

用法：
  claude setup-token                                    # 取得一年期 token（只需一次）
  make auth TOKEN=sk-ant-oat01-...                      # 寫入
  make up                                               # 啟動
"""

import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone

from .constants import DEFAULT_CONFIG_PATH


def get_claude_version():
    try:
        result = subprocess.run(
            ["claude", "--version"], capture_output=True, text=True, timeout=5,
        )
        return result.stdout.strip().split()[0]
    except (FileNotFoundError, subprocess.TimeoutExpired, IndexError):
        return "2.1.81"


def read_keychain_credentials():
    try:
        result = subprocess.run(
            ["security", "find-generic-password", "-s", "Claude Code-credentials", "-w"],
            capture_output=True, text=True, timeout=5,
        )
        if result.returncode != 0:
            return None
        return json.loads(result.stdout.strip())
    except (subprocess.TimeoutExpired, json.JSONDecodeError, FileNotFoundError):
        return None


def resolve_token(token_arg=None):
    """依優先順序取得 token：arg > env > keychain。"""
    if token_arg:
        return token_arg, "setup-token"

    env_token = os.environ.get("CLAUDE_CODE_OAUTH_TOKEN")
    if env_token:
        return env_token, "env"

    creds = read_keychain_credentials()
    if creds:
        oauth = creds.get("claudeAiOauth", {})
        access_token = oauth.get("accessToken")
        expires_at = oauth.get("expiresAt", 0)
        if access_token:
            if expires_at and expires_at < time.time() * 1000:
                print("⚠  Keychain token 已過期")
                print("  建議執行 claude setup-token 取得一年期 token")
                return None, None
            return access_token, "keychain"

    return None, None


def load_existing_config(config_path):
    """讀取現有 config（由 make capture 產生）。"""
    try:
        with open(config_path, "r") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def build_fresh_config(version):
    """完全從零建立 config（無 MITM 捕獲時的 fallback）。"""
    return {
        "billingHeader": (
            f"x-anthropic-billing-header: "
            f"cc_version={version}.df2; "
            f"cc_entrypoint=cli; "
            f"cch=00000"
        ),
        "systemTemplate": None,
        "toolsTemplate": None,
        "endpointPath": "/v1/messages?beta=true",
        "targetHost": "api.anthropic.com",
        "rateLimit": {"minIntervalMs": 1000, "maxConcurrent": 3},
        "_headers_template": {
            "user-agent": f"claude-cli/{version} (external, cli)",
            "anthropic-version": "2023-06-01",
            "anthropic-beta": "claude-code-20250219,oauth-2025-04-20",
            "anthropic-dangerous-direct-browser-access": "true",
        },
    }


def extract_auth(token_arg=None, config_path=None):
    output = config_path or str(DEFAULT_CONFIG_PATH)
    access_token, source = resolve_token(token_arg)
    if not access_token:
        print("✗ 找不到 token")
        print()
        print("  方式 1（推薦）：")
        print("    claude setup-token          # 產生一年期 token")
        print("    make auth TOKEN=sk-ant-...  # 寫入設定")
        print()
        print("  方式 2（自動，macOS）：")
        print("    make auth                   # 從 Keychain 讀取")
        return False

    version = get_claude_version()
    existing = load_existing_config(output)

    if existing and existing.get("billingHeader"):
        # 有 MITM 捕獲的 config → 只替換 token，保留其他一切
        existing["headers"]["authorization"] = f"Bearer {access_token}"
        existing["capturedAt"] = datetime.now(timezone.utc).isoformat()
        existing["source"] = f"{existing.get('source', 'unknown')}+{source}"
        config = existing
        print(f"✓ 更新現有 config 的 token（保留 billingHeader + beta headers）")
    else:
        # 沒有 MITM config → 從零建立（可能缺少正確的 beta headers）
        fresh = build_fresh_config(version)
        config = {
            "capturedAt": datetime.now(timezone.utc).isoformat(),
            "source": source,
            "headers": {
                "authorization": f"Bearer {access_token}",
                **fresh["_headers_template"],
            },
            "billingHeader": fresh["billingHeader"],
            "systemTemplate": fresh["systemTemplate"],
            "toolsTemplate": fresh["toolsTemplate"],
            "endpointPath": fresh["endpointPath"],
            "targetHost": fresh["targetHost"],
            "rateLimit": fresh["rateLimit"],
        }
        print(f"⚠  無 MITM 捕獲紀錄，使用預設 beta headers（可能不完整）")
        print(f"  建議先執行一次 make capture 以取得完整 headers")

    os.makedirs(os.path.dirname(output), exist_ok=True)
    with open(output, "w") as f:
        json.dump(config, f, indent=2)
    try:
        os.chmod(output, 0o600)
    except OSError:
        pass

    masked = access_token[:15] + "..." + access_token[-4:]
    print(f"  Token ({source}): {masked}")
    print(f"  儲存至: {output}")
    print(f"\n  啟動：make up")
    return True


def main():
    token_arg = None
    config_path = None
    argv = sys.argv[1:]
    i = 0
    while i < len(argv):
        if argv[i] == "--token" and i + 1 < len(argv):
            token_arg = argv[i + 1]
            i += 2
        elif argv[i] == "--config" and i + 1 < len(argv):
            config_path = argv[i + 1]
            i += 2
        else:
            if argv[i].startswith("sk-"):
                token_arg = argv[i]
            i += 1

    success = extract_auth(token_arg, config_path)
    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
