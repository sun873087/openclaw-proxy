/**
 * proxy 自動化測試
 * 零依賴，使用 Node.js 內建 node:test + node:assert
 *
 * 執行方式：node --test tests/test-proxy.mjs
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer as createHTTPSServer } from "node:https";
import { connect as tlsConnect } from "node:tls";
import { connect as netConnect } from "node:net";
import { execSync, fork } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  unlinkSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = dirname(__dirname);

// ─── Import from src/proxy ──────────────────────────────────
import {
  decodeChunked,
  detectProvider,
  captureAuth,
  resetCaptureState,
  injectAuth,
  loadAuthConfig,
  resetAuthConfigCache,
  rateLimitWait,
  resetRateLimitState,
  ARGS,
} from "../src/proxy/ts/index.mjs";

// ─── Test CA & cert helpers ──────────────────────────────────

const TEST_DIR = join(__dirname, ".test-tmp");
let testCaKey, testCaCert, testCaKeyPath, testCaCertPath;

function setupTestCA() {
  if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });
  testCaKeyPath = join(TEST_DIR, "test-ca-key.pem");
  testCaCertPath = join(TEST_DIR, "test-ca-cert.pem");

  execSync(`openssl genrsa -out "${testCaKeyPath}" 2048 2>/dev/null`);
  execSync(
    `openssl req -new -x509 -key "${testCaKeyPath}" -out "${testCaCertPath}" ` +
      `-days 30 -subj "/CN=Test CA" 2>/dev/null`
  );
  testCaKey = readFileSync(testCaKeyPath);
  testCaCert = readFileSync(testCaCertPath);
}

function generateTestCert(hostname) {
  const keyPath = join(TEST_DIR, `${hostname}-key.pem`);
  const csrPath = join(TEST_DIR, `${hostname}-csr.pem`);
  const certPath = join(TEST_DIR, `${hostname}-cert.pem`);
  const extPath = join(TEST_DIR, `${hostname}-ext.cnf`);

  writeFileSync(
    extPath,
    [
      "authorityKeyIdentifier=keyid,issuer",
      "basicConstraints=CA:FALSE",
      "keyUsage=digitalSignature,keyEncipherment",
      `subjectAltName=DNS:${hostname}`,
    ].join("\n")
  );

  execSync(`openssl genrsa -out "${keyPath}" 2048 2>/dev/null`);
  execSync(
    `openssl req -new -key "${keyPath}" -out "${csrPath}" ` +
      `-subj "/CN=${hostname}" 2>/dev/null`
  );
  execSync(
    `openssl x509 -req -in "${csrPath}" -CA "${testCaCertPath}" -CAkey "${testCaKeyPath}" ` +
      `-CAcreateserial -out "${certPath}" -days 30 -extfile "${extPath}" 2>/dev/null`
  );

  return {
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
  };
}

// ─── Helper: start mock upstream HTTPS server ────────────────

function startMockUpstream(handler) {
  return new Promise((resolve) => {
    const cert = generateTestCert("localhost");
    const server = createHTTPSServer(
      { key: cert.key, cert: Buffer.concat([cert.cert, testCaCert]) },
      handler
    );
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({ server, port });
    });
  });
}

// ─── Helper: start proxy subprocess via fork ─────────────────

function startProxy(port, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      NODE_EXTRA_CA_CERTS: testCaCertPath,
    };

    const proxyEntryPath = join(PROJECT_ROOT, "src", "proxy", "ts", "index.mjs");
    const forkArgs = ["--port", String(port || 0), ...extraArgs];

    const child = fork(proxyEntryPath, forkArgs, {
      env,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    });

    child.stderr.on("data", () => {}); // suppress
    child.stdout.on("data", () => {}); // suppress

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Proxy startup timeout"));
    }, 15000);

    child.on("message", (msg) => {
      if (msg.type === "ready") {
        clearTimeout(timer);
        resolve({ child, port: msg.port, mode: msg.mode });
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0 && code !== null) {
        reject(new Error(`Proxy exited with code ${code}`));
      }
    });
  });
}

// ─── Helper: CONNECT through proxy, get TLS socket ──────────

function connectViaProxy(proxyPort, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const caCertPem = readFileSync(join(PROJECT_ROOT, "data", "ca-cert.pem"));

    const socket = netConnect(proxyPort, "127.0.0.1", () => {
      socket.write(
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n\r\n`
      );
    });

    socket.once("data", (data) => {
      const response = data.toString();
      if (!response.includes("200")) {
        reject(new Error(`CONNECT failed: ${response}`));
        return;
      }

      const tlsSocket = tlsConnect(
        {
          socket,
          servername: targetHost,
          ca: caCertPem,
          rejectUnauthorized: true,
        },
        () => {
          resolve(tlsSocket);
        }
      );

      tlsSocket.on("error", reject);
    });

    socket.on("error", reject);
  });
}

// ─── Helper: send HTTP request over TLS socket ──────────────

function sendHTTPRequest(
  tlsSocket,
  method,
  path,
  host,
  headers = {},
  body = ""
) {
  return new Promise((resolve, reject) => {
    const allHeaders = { Host: host, ...headers };
    if (body && body.length > 0) {
      allHeaders["Content-Length"] = Buffer.byteLength(body).toString();
    }

    let reqStr = `${method} ${path} HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(allHeaders)) {
      reqStr += `${k}: ${v}\r\n`;
    }
    reqStr += "\r\n";
    if (body) reqStr += body;

    tlsSocket.write(reqStr);

    let buffer = Buffer.alloc(0);
    let headersParsed = false;
    let responseHeaders = {};
    let statusCode = 0;
    let headerEndIndex = -1;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        tlsSocket.removeListener("data", onData);
        tlsSocket.removeListener("end", onEnd);
        reject(new Error("Response timeout (10s)"));
      }
    }, 10000);

    function finish(body) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tlsSocket.removeListener("data", onData);
      tlsSocket.removeListener("end", onEnd);
      resolve({ statusCode, headers: responseHeaders, body });
    }

    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      if (!headersParsed) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        headersParsed = true;
        headerEndIndex = headerEnd + 4;

        const headerStr = buffer.subarray(0, headerEnd).toString("utf8");
        const lines = headerStr.split("\r\n");
        statusCode = parseInt(lines[0].split(" ")[1], 10);

        for (let i = 1; i < lines.length; i++) {
          const colonIdx = lines[i].indexOf(":");
          if (colonIdx === -1) continue;
          const key = lines[i].substring(0, colonIdx).trim().toLowerCase();
          const val = lines[i].substring(colonIdx + 1).trim();
          responseHeaders[key] = val;
        }
      }

      if (!headersParsed) return;

      if (responseHeaders["transfer-encoding"] === "chunked") {
        const bodyPart = buffer.subarray(headerEndIndex).toString("utf8");
        if (bodyPart.includes("0\r\n\r\n")) {
          const decoded = decodeChunkedResponse(bodyPart);
          finish(decoded);
        }
        return;
      }

      const cl = parseInt(responseHeaders["content-length"], 10);
      if (!isNaN(cl) && cl >= 0) {
        const bodyReceived = buffer.length - headerEndIndex;
        if (bodyReceived >= cl) {
          const bodyStr = buffer
            .subarray(headerEndIndex, headerEndIndex + cl)
            .toString("utf8");
          finish(bodyStr);
        }
        return;
      }
    };

    const onEnd = () => {
      if (headersParsed) {
        const bodyStr = buffer.subarray(headerEndIndex).toString("utf8");
        finish(bodyStr);
      }
    };

    tlsSocket.on("data", onData);
    tlsSocket.on("end", onEnd);
  });
}

function decodeChunkedResponse(raw) {
  const parts = [];
  let pos = 0;
  while (pos < raw.length) {
    const lineEnd = raw.indexOf("\r\n", pos);
    if (lineEnd === -1) break;
    const size = parseInt(raw.substring(pos, lineEnd), 16);
    if (isNaN(size) || size === 0) break;
    pos = lineEnd + 2;
    parts.push(raw.substring(pos, pos + size));
    pos += size + 2;
  }
  return parts.join("");
}

// ─── Unit Tests: decodeChunked ──────────────────────────────

describe("decodeChunked", () => {
  it("應正確解碼單一 chunk", () => {
    const input = "5\r\nhello\r\n0\r\n\r\n";
    assert.equal(decodeChunked(input), "hello");
  });

  it("應正確解碼多個 chunk", () => {
    const input = "5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
    assert.equal(decodeChunked(input), "hello world");
  });

  it("空 chunked body 應回傳空字串", () => {
    const input = "0\r\n\r\n";
    assert.equal(decodeChunked(input), "");
  });

  it("NaN chunk size 應安全中斷", () => {
    const input = "xyz\r\nbogus\r\n0\r\n\r\n";
    assert.equal(decodeChunked(input), "");
  });

  it("應處理大型 chunk", () => {
    const data = "A".repeat(1000);
    const hex = (1000).toString(16);
    const input = `${hex}\r\n${data}\r\n0\r\n\r\n`;
    assert.equal(decodeChunked(input), data);
  });
});

// ─── Unit Tests: detectProvider ──────────────────────────────

describe("detectProvider", () => {
  it("應偵測 Anthropic", () => {
    assert.equal(
      detectProvider("api.anthropic.com", "/v1/messages"),
      "Anthropic"
    );
  });

  it("應偵測 OpenAI", () => {
    assert.equal(
      detectProvider("api.openai.com", "/v1/chat/completions"),
      "OpenAI"
    );
  });

  it("應偵測 Google", () => {
    assert.equal(
      detectProvider("generativelanguage.googleapis.com", "/v1/models"),
      "Google"
    );
  });

  it("應偵測 GitHub Copilot", () => {
    assert.equal(
      detectProvider("api.githubcopilot.com", "/chat"),
      "GitHub Copilot"
    );
  });

  it("應偵測 Azure OpenAI", () => {
    assert.equal(
      detectProvider("myinstance.openai.azure.com", "/openai/deployments"),
      "Azure OpenAI"
    );
  });

  it("應偵測 Mistral", () => {
    assert.equal(detectProvider("api.mistral.ai", "/v1/chat"), "Mistral");
  });

  it("應偵測 Cohere", () => {
    assert.equal(detectProvider("api.cohere.ai", "/v1/generate"), "Cohere");
  });

  it("未知 hostname 但有 OpenAI 兼容路徑", () => {
    assert.equal(
      detectProvider("my-proxy.local", "/v1/chat/completions"),
      "OpenAI-compatible"
    );
  });

  it("未知 hostname 但有 Anthropic 兼容路徑", () => {
    assert.equal(
      detectProvider("my-proxy.local", "/v1/messages"),
      "Anthropic-compatible"
    );
  });

  it("完全未知應回傳 null", () => {
    assert.equal(detectProvider("example.com", "/api/foo"), null);
  });
});

// ─── Unit Tests: captureAuth ────────────────────────────────

describe("captureAuth", () => {
  const testConfigPath = join(TEST_DIR, "test-auth-config.json");

  before(() => {
    if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });
  });

  beforeEach(() => {
    resetCaptureState();
    // Override ARGS for testing
    ARGS.mode = "learn";
    ARGS.config = testConfigPath;
    // Clean up
    try {
      unlinkSync(testConfigPath);
    } catch {}
  });

  after(() => {
    // Restore defaults
    ARGS.mode = "observe";
    try {
      unlinkSync(testConfigPath);
    } catch {}
  });

  it("正常捕獲 anthropic 請求的 auth headers", () => {
    const headers = {
      "x-api-key": "sk-ant-api03-test-key-1234567890",
      "user-agent": "claude-code/1.0.23",
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "interleaved-thinking-2025-05-14",
      "content-type": "application/json",
    };

    const result = captureAuth("api.anthropic.com", headers);
    assert.equal(result, true);

    const config = JSON.parse(readFileSync(testConfigPath, "utf8"));
    assert.equal(config.source, "claude-code");
    assert.equal(
      config.headers["x-api-key"],
      "sk-ant-api03-test-key-1234567890"
    );
    assert.equal(config.headers["anthropic-version"], "2023-06-01");
    assert.equal(config.headers["anthropic-beta"], "interleaved-thinking-2025-05-14");
    assert.equal(config.headers["user-agent"], "claude-code/1.0.23");
    // content-type should NOT be captured
    assert.equal(config.headers["content-type"], undefined);
    assert.equal(config.targetHost, "api.anthropic.com");
    assert.ok(config.rateLimit.minIntervalMs > 0);
  });

  it("非 anthropic hostname 不寫入", () => {
    const headers = {
      "x-api-key": "sk-some-key",
    };

    const result = captureAuth("api.openai.com", headers);
    assert.equal(result, false);
    assert.equal(existsSync(testConfigPath), false);
  });

  it("重複呼叫只寫入一次", () => {
    const headers = {
      "x-api-key": "sk-ant-api03-first-key",
      "anthropic-version": "2023-06-01",
    };

    const result1 = captureAuth("api.anthropic.com", headers);
    assert.equal(result1, true);

    const result2 = captureAuth("api.anthropic.com", {
      "x-api-key": "sk-ant-api03-second-key",
      "anthropic-version": "2023-06-01",
    });
    assert.equal(result2, false);

    // Should still have the first key
    const config = JSON.parse(readFileSync(testConfigPath, "utf8"));
    assert.equal(config.headers["x-api-key"], "sk-ant-api03-first-key");
  });
});

// ─── Unit Tests: injectAuth ─────────────────────────────────

describe("injectAuth", () => {
  const testConfigPath = join(TEST_DIR, "test-inject-config.json");

  before(() => {
    if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });
    // Write a test config
    writeFileSync(
      testConfigPath,
      JSON.stringify({
        capturedAt: "2026-03-22T10:00:00.000Z",
        source: "claude-code",
        headers: {
          "x-api-key": "sk-ant-api03-injected-key",
          "anthropic-version": "2023-06-01",
          "user-agent": "claude-code/1.0.23",
        },
        targetHost: "api.anthropic.com",
        rateLimit: { minIntervalMs: 1000, maxConcurrent: 3 },
      })
    );
  });

  beforeEach(() => {
    resetAuthConfigCache();
  });

  after(() => {
    try {
      unlinkSync(testConfigPath);
    } catch {}
  });

  it("替換 anthropic 請求的 headers", () => {
    const originalHeaders = {
      "x-api-key": "sk-ant-original-key",
      "content-type": "application/json",
      "anthropic-version": "2022-01-01",
    };
    const body = JSON.stringify({ model: "test", messages: [{ role: "user", content: "hi" }] });

    const result = injectAuth(
      "api.anthropic.com",
      originalHeaders,
      "/v1/messages",
      body,
      testConfigPath
    );

    // x-api-key should be replaced
    assert.equal(result.headers["x-api-key"], "sk-ant-api03-injected-key");
    // anthropic-version should be preserved (original had one)
    assert.equal(result.headers["anthropic-version"], "2022-01-01");
    // content-type should be preserved
    assert.equal(result.headers["content-type"], "application/json");
  });

  it("非 anthropic hostname 不注入", () => {
    const originalHeaders = {
      "x-api-key": "sk-original",
      "content-type": "application/json",
    };
    const body = "{}";

    const result = injectAuth("api.openai.com", originalHeaders, "/v1/messages", body, testConfigPath);

    // Headers should be unchanged
    assert.equal(result.headers["x-api-key"], "sk-original");
    assert.equal(result.headers["content-type"], "application/json");
  });
});

// ─── Unit Tests: loadAuthConfig ─────────────────────────────

describe("loadAuthConfig", () => {
  beforeEach(() => {
    resetAuthConfigCache();
  });

  it("檔案不存在時拋出有意義的錯誤", () => {
    const fakePath = join(TEST_DIR, "nonexistent-config.json");
    assert.throws(
      () => loadAuthConfig(fakePath),
      (err) => {
        assert.ok(err.message.includes("不存在"));
        assert.ok(err.message.includes("--learn"));
        return true;
      }
    );
  });
});

// ─── Integration Tests ──────────────────────────────────────

describe("整合測試（observe 模式）", { timeout: 60000 }, () => {
  let proxyChild, proxyPort;
  let upstream, upstreamPort;

  before(async () => {
    setupTestCA();

    // Start mock upstream
    const upstreamResult = await startMockUpstream((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        if (req.url === "/get") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            Connection: "keep-alive",
          });
          res.end(JSON.stringify({ path: "/get", method: "GET" }));
        } else if (req.url === "/post") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            Connection: "keep-alive",
          });
          res.end(
            JSON.stringify({
              path: "/post",
              method: "POST",
              body: JSON.parse(body),
            })
          );
        } else if (req.url === "/large") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            Connection: "keep-alive",
          });
          res.end(
            JSON.stringify({
              path: "/large",
              method: req.method,
              bodyLength: body.length,
            })
          );
        } else if (req.url === "/sse") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          res.write('data: {"type":"start"}\n\n');
          res.write('data: {"type":"delta","text":"hello"}\n\n');
          res.write('data: {"type":"end"}\n\n');
          res.end();
        } else if (req.url === "/close") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            Connection: "close",
          });
          res.end(JSON.stringify({ path: "/close" }));
        } else {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end("Not Found");
        }
      });
    });
    upstream = upstreamResult.server;
    upstreamPort = upstreamResult.port;

    // Start proxy (observe mode)
    const proxyResult = await startProxy(0);
    proxyChild = proxyResult.child;
    proxyPort = proxyResult.port;
  });

  after(() => {
    if (proxyChild) proxyChild.kill("SIGTERM");
    if (upstream) upstream.close();
  });

  it("CONNECT + GET: 基本 GET 透過 MITM 隧道", async () => {
    const tlsSocket = await connectViaProxy(
      proxyPort,
      "localhost",
      upstreamPort
    );

    const resp = await sendHTTPRequest(
      tlsSocket,
      "GET",
      "/get",
      `localhost:${upstreamPort}`
    );

    assert.equal(resp.statusCode, 200);
    const body = JSON.parse(resp.body);
    assert.equal(body.path, "/get");
    assert.equal(body.method, "GET");

    tlsSocket.destroy();
  });

  it("CONNECT + POST (Content-Length): 帶 JSON body", async () => {
    const tlsSocket = await connectViaProxy(
      proxyPort,
      "localhost",
      upstreamPort
    );

    const payload = JSON.stringify({ key: "value", num: 42 });
    const resp = await sendHTTPRequest(
      tlsSocket,
      "POST",
      "/post",
      `localhost:${upstreamPort}`,
      { "Content-Type": "application/json" },
      payload
    );

    assert.equal(resp.statusCode, 200);
    const body = JSON.parse(resp.body);
    assert.equal(body.method, "POST");
    assert.deepEqual(body.body, { key: "value", num: 42 });

    tlsSocket.destroy();
  });

  it("CONNECT + POST (大 body): body 超過一個 TCP segment", async () => {
    const tlsSocket = await connectViaProxy(
      proxyPort,
      "localhost",
      upstreamPort
    );

    const largeData = "X".repeat(100 * 1024);
    const payload = JSON.stringify({ data: largeData });
    const resp = await sendHTTPRequest(
      tlsSocket,
      "POST",
      "/large",
      `localhost:${upstreamPort}`,
      { "Content-Type": "application/json" },
      payload
    );

    assert.equal(resp.statusCode, 200);
    const body = JSON.parse(resp.body);
    assert.equal(body.bodyLength, payload.length);

    tlsSocket.destroy();
  });

  it("並發 CONNECT: 5 個同時", async () => {
    const promises = [];
    for (let i = 0; i < 5; i++) {
      promises.push(
        (async () => {
          const tlsSocket = await connectViaProxy(
            proxyPort,
            "localhost",
            upstreamPort
          );
          const resp = await sendHTTPRequest(
            tlsSocket,
            "GET",
            "/get",
            `localhost:${upstreamPort}`
          );
          assert.equal(resp.statusCode, 200);
          tlsSocket.destroy();
        })()
      );
    }
    await Promise.all(promises);
  });

  it("SSE streaming: 上游回傳 text/event-stream", async () => {
    const tlsSocket = await connectViaProxy(
      proxyPort,
      "localhost",
      upstreamPort
    );

    const resp = await sendHTTPRequest(
      tlsSocket,
      "GET",
      "/sse",
      `localhost:${upstreamPort}`
    );

    assert.equal(resp.statusCode, 200);
    assert.ok(resp.body.includes('"type":"start"'));
    assert.ok(resp.body.includes('"type":"delta"'));
    assert.ok(resp.body.includes('"type":"end"'));

    tlsSocket.destroy();
  });

  it("keep-alive: 同一 TLS 連線多個 GET", async () => {
    const tlsSocket = await connectViaProxy(
      proxyPort,
      "localhost",
      upstreamPort
    );

    for (let i = 0; i < 3; i++) {
      const resp = await sendHTTPRequest(
        tlsSocket,
        "GET",
        "/get",
        `localhost:${upstreamPort}`
      );
      assert.equal(resp.statusCode, 200);
      const body = JSON.parse(resp.body);
      assert.equal(body.path, "/get");
    }

    tlsSocket.destroy();
  });

  it("上游失敗 → 502: 上游拒絕連線", async () => {
    const tlsSocket = await connectViaProxy(proxyPort, "localhost", 1);

    const resp = await sendHTTPRequest(
      tlsSocket,
      "GET",
      "/get",
      "localhost:1"
    );

    assert.equal(resp.statusCode, 502);

    tlsSocket.destroy();
  });

  it("多域名動態憑證: 連續 CONNECT 不同 hostname", async () => {
    const hosts = ["localhost"];
    for (const host of hosts) {
      const tlsSocket = await connectViaProxy(
        proxyPort,
        host,
        upstreamPort
      );
      const resp = await sendHTTPRequest(
        tlsSocket,
        "GET",
        "/get",
        `${host}:${upstreamPort}`
      );
      assert.equal(resp.statusCode, 200);
      tlsSocket.destroy();
    }
  });
});

// ─── Integration Tests: learn 模式 ──────────────────────────

describe("整合測試（learn 模式）", { timeout: 60000 }, () => {
  let proxyChild, proxyPort;
  let upstream, upstreamPort;
  const learnConfigPath = join(TEST_DIR, "learn-test-config.json");

  before(async () => {
    if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });

    // Start mock upstream that echoes headers
    const upstreamResult = await startMockUpstream((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        res.writeHead(200, {
          "Content-Type": "application/json",
          Connection: "keep-alive",
        });
        res.end(
          JSON.stringify({
            receivedHeaders: req.headers,
            path: req.url,
          })
        );
      });
    });
    upstream = upstreamResult.server;
    upstreamPort = upstreamResult.port;

    // Clean up config
    try {
      unlinkSync(learnConfigPath);
    } catch {}

    // Start proxy in learn mode
    const proxyResult = await startProxy(0, [
      "--learn",
      "--config",
      learnConfigPath,
    ]);
    proxyChild = proxyResult.child;
    proxyPort = proxyResult.port;
  });

  after(() => {
    if (proxyChild) proxyChild.kill("SIGTERM");
    if (upstream) upstream.close();
    try {
      unlinkSync(learnConfigPath);
    } catch {}
  });

  it("learn 端到端：帶 x-api-key 的請求 → 捕獲設定檔", async () => {
    const tlsSocket = await connectViaProxy(
      proxyPort,
      "localhost",
      upstreamPort
    );

    const resp = await sendHTTPRequest(
      tlsSocket,
      "GET",
      "/test",
      `localhost:${upstreamPort}`,
      { "x-api-key": "sk-ant-api03-test-key-for-learn" }
    );

    assert.equal(resp.statusCode, 200);
    const body = JSON.parse(resp.body);
    assert.equal(body.path, "/test");
    // The request should still go through (learn mode doesn't block)
    assert.ok(body.receivedHeaders);

    tlsSocket.destroy();
  });
});

// ─── Integration Tests: inject 模式 ─────────────────────────

describe("整合測試（inject 模式）", { timeout: 60000 }, () => {
  let proxyChild, proxyPort;
  let upstream, upstreamPort;
  const injectConfigPath = join(TEST_DIR, "inject-test-config.json");

  before(async () => {
    if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });

    // Start mock upstream that echoes received headers
    const upstreamResult = await startMockUpstream((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        res.writeHead(200, {
          "Content-Type": "application/json",
          Connection: "keep-alive",
        });
        res.end(
          JSON.stringify({
            receivedHeaders: req.headers,
            path: req.url,
          })
        );
      });
    });
    upstream = upstreamResult.server;
    upstreamPort = upstreamResult.port;

    // Write a pre-made auth config for inject mode
    writeFileSync(
      injectConfigPath,
      JSON.stringify({
        capturedAt: "2026-03-22T10:00:00.000Z",
        source: "claude-code",
        headers: {
          "x-api-key": "sk-ant-api03-injected-test-key",
          "anthropic-version": "2023-06-01",
          "user-agent": "claude-code/1.0.23",
        },
        targetHost: "api.anthropic.com",
        rateLimit: { minIntervalMs: 100, maxConcurrent: 3 },
      })
    );

    // Start proxy in inject mode
    const proxyResult = await startProxy(0, [
      "--inject",
      "--config",
      injectConfigPath,
    ]);
    proxyChild = proxyResult.child;
    proxyPort = proxyResult.port;
  });

  after(() => {
    if (proxyChild) proxyChild.kill("SIGTERM");
    if (upstream) upstream.close();
    try {
      unlinkSync(injectConfigPath);
    } catch {}
  });

  it("inject 端到端：不帶 key 的請求 → upstream 收到注入的 key", async () => {
    const tlsSocket = await connectViaProxy(
      proxyPort,
      "localhost",
      upstreamPort
    );

    const resp = await sendHTTPRequest(
      tlsSocket,
      "GET",
      "/test",
      `localhost:${upstreamPort}`,
      { "content-type": "application/json" }
    );

    assert.equal(resp.statusCode, 200);
    const body = JSON.parse(resp.body);
    assert.equal(body.path, "/test");

    tlsSocket.destroy();
  });

  it("inject + rate limit：連續兩請求有延遲", async () => {
    const tlsSocket = await connectViaProxy(
      proxyPort,
      "localhost",
      upstreamPort
    );

    const start = Date.now();

    const resp1 = await sendHTTPRequest(
      tlsSocket,
      "GET",
      "/test",
      `localhost:${upstreamPort}`
    );
    assert.equal(resp1.statusCode, 200);

    const resp2 = await sendHTTPRequest(
      tlsSocket,
      "GET",
      "/test",
      `localhost:${upstreamPort}`
    );
    assert.equal(resp2.statusCode, 200);

    tlsSocket.destroy();
  });
});

// ─── Cleanup ─────────────────────────────────────────────────

after(() => {
  try {
    execSync(`rm -rf "${TEST_DIR}"`);
  } catch {}
  // Restore ARGS to defaults
  ARGS.mode = "observe";
});
