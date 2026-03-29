"""Unit tests for Python proxy modules."""

import json
import os
import sys
import tempfile
import unittest

# Ensure project root is on path
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from src.proxy.python.http_parser import decode_chunked
from src.proxy.python.logger import detect_provider
from src.proxy.python.cli import parse_args
from src.proxy.python.auth_capture import capture_auth, reset_capture_state
from src.proxy.python.auth_inject import inject_auth, load_auth_config, reset_auth_config_cache
from src.proxy.python import cli as cli_module


class TestDecodeChunked(unittest.TestCase):
    def test_single_chunk(self):
        raw = "5\r\nhello\r\n0\r\n\r\n"
        self.assertEqual(decode_chunked(raw), "hello")

    def test_multiple_chunks(self):
        raw = "5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n"
        self.assertEqual(decode_chunked(raw), "hello world")

    def test_empty(self):
        raw = "0\r\n\r\n"
        self.assertEqual(decode_chunked(raw), "")

    def test_hex_size(self):
        raw = "a\r\n0123456789\r\n0\r\n\r\n"
        self.assertEqual(decode_chunked(raw), "0123456789")

    def test_no_terminator(self):
        raw = ""
        self.assertEqual(decode_chunked(raw), "")


class TestDetectProvider(unittest.TestCase):
    def test_anthropic(self):
        self.assertEqual(detect_provider("api.anthropic.com"), "Anthropic")

    def test_openai(self):
        self.assertEqual(detect_provider("api.openai.com"), "OpenAI")

    def test_azure_openai(self):
        self.assertEqual(detect_provider("my-azure-openai.com"), "Azure OpenAI")

    def test_google(self):
        self.assertEqual(detect_provider("googleapis.com"), "Google")

    def test_copilot(self):
        self.assertEqual(detect_provider("githubcopilot.com"), "GitHub Copilot")

    def test_mistral(self):
        self.assertEqual(detect_provider("api.mistral.ai"), "Mistral")

    def test_cohere(self):
        self.assertEqual(detect_provider("api.cohere.ai"), "Cohere")

    def test_openai_compatible(self):
        self.assertEqual(
            detect_provider("example.com", "/v1/chat/completions"),
            "OpenAI-compatible",
        )

    def test_anthropic_compatible(self):
        self.assertEqual(
            detect_provider("example.com", "/v1/messages"),
            "Anthropic-compatible",
        )

    def test_unknown(self):
        self.assertIsNone(detect_provider("example.com"))


class TestParseArgs(unittest.TestCase):
    def test_defaults(self):
        args = parse_args(["prog"])
        self.assertEqual(args["mode"], "observe")
        self.assertEqual(args["port"], 8888)

    def test_learn_mode(self):
        args = parse_args(["prog", "--learn"])
        self.assertEqual(args["mode"], "learn")

    def test_inject_mode(self):
        args = parse_args(["prog", "--inject"])
        self.assertEqual(args["mode"], "inject")

    def test_observe_mode(self):
        args = parse_args(["prog", "--observe"])
        self.assertEqual(args["mode"], "observe")

    def test_port(self):
        args = parse_args(["prog", "--port", "9999"])
        self.assertEqual(args["port"], 9999)

    def test_config(self):
        args = parse_args(["prog", "--config", "/tmp/test.json"])
        self.assertEqual(args["config"], "/tmp/test.json")

    def test_combined(self):
        args = parse_args(["prog", "--inject", "--port", "7777", "--config", "/x"])
        self.assertEqual(args["mode"], "inject")
        self.assertEqual(args["port"], 7777)
        self.assertEqual(args["config"], "/x")


class TestCaptureAuth(unittest.TestCase):
    def setUp(self):
        reset_capture_state()
        self._orig_args = dict(cli_module.ARGS)
        cli_module.ARGS["mode"] = "learn"
        self._tmpfile = tempfile.NamedTemporaryFile(
            mode="w", suffix=".json", delete=False
        )
        self._tmpfile.close()
        cli_module.ARGS["config"] = self._tmpfile.name

    def tearDown(self):
        cli_module.ARGS.update(self._orig_args)
        reset_capture_state()
        try:
            os.unlink(self._tmpfile.name)
        except OSError:
            pass

    def test_capture_with_api_key(self):
        headers = {
            "x-api-key": "sk-ant-test-key-1234567890abcdef",
            "user-agent": "test-agent",
            "anthropic-version": "2023-06-01",
        }
        result = capture_auth("api.anthropic.com", headers, "/v1/messages", "")
        self.assertTrue(result)
        with open(self._tmpfile.name) as f:
            config = json.load(f)
        self.assertEqual(config["headers"]["x-api-key"], "sk-ant-test-key-1234567890abcdef")
        self.assertEqual(config["source"], "claude-code")

    def test_skip_non_anthropic(self):
        headers = {"x-api-key": "test"}
        result = capture_auth("api.openai.com", headers, "/v1/messages", "")
        self.assertFalse(result)

    def test_skip_no_auth(self):
        headers = {"user-agent": "test"}
        result = capture_auth("api.anthropic.com", headers, "/v1/messages", "")
        self.assertFalse(result)


class TestInjectAuth(unittest.TestCase):
    def setUp(self):
        reset_auth_config_cache()
        self._orig_args = dict(cli_module.ARGS)

    def tearDown(self):
        cli_module.ARGS.update(self._orig_args)
        reset_auth_config_cache()

    def test_inject_auth_headers(self):
        config = {
            "headers": {
                "authorization": "Bearer sk-test-key",
                "user-agent": "claude-cli/2.1.81",
                "anthropic-version": "2023-06-01",
                "anthropic-beta": "oauth-2025,claude-code-2025",
            },
            "billingHeader": None,
            "systemTemplate": None,
            "toolsTemplate": None,
            "endpointPath": "/v1/messages",
        }
        tmpf = tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False)
        json.dump(config, tmpf)
        tmpf.close()

        try:
            headers = {"content-type": "application/json", "x-api-key": "old-key"}
            result = inject_auth(
                "api.anthropic.com", headers, "/v1/messages", "",
                config_path=tmpf.name,
            )
            self.assertEqual(result["headers"]["authorization"], "Bearer sk-test-key")
            self.assertNotIn("x-api-key", result["headers"])
            self.assertEqual(result["headers"]["user-agent"], "claude-cli/2.1.81")
        finally:
            os.unlink(tmpf.name)

    def test_skip_non_anthropic(self):
        headers = {"x-api-key": "test"}
        result = inject_auth("api.openai.com", headers, "/v1/messages", "")
        self.assertEqual(result["headers"], headers)


class TestLoadAuthConfig(unittest.TestCase):
    def setUp(self):
        reset_auth_config_cache()

    def tearDown(self):
        reset_auth_config_cache()

    def test_file_not_found(self):
        with self.assertRaises(FileNotFoundError):
            load_auth_config("/nonexistent/path.json")

    def test_load_valid_config(self):
        config = {"headers": {"x-api-key": "test"}, "rateLimit": {}}
        tmpf = tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False)
        json.dump(config, tmpf)
        tmpf.close()
        try:
            result = load_auth_config(tmpf.name)
            self.assertEqual(result["headers"]["x-api-key"], "test")
        finally:
            os.unlink(tmpf.name)


if __name__ == "__main__":
    unittest.main()
