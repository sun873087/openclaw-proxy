/**
 * ChatGPT 風格的 Web UI，透過 inject proxy 呼叫 Claude API。
 *
 * 使用方式：
 *   make inject &                         # 先啟動 inject proxy
 *   make web                              # 啟動 web server
 *   open http://localhost:3000
 */

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ProxyAgent } from "undici";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = dirname(dirname(dirname(__dirname)));

const PORT = parseInt(process.env.WEB_PORT || "3000", 10);
const PROXY_URL = process.env.PROXY_URL || "http://localhost:8888";
const CA_CERT_PATH = join(PROJECT_ROOT, "data", "ca-cert.pem");
const MODEL = process.env.MODEL || "claude-sonnet-4-20250514";

const caCert = readFileSync(CA_CERT_PATH);
const proxyAgent = new ProxyAgent({
  uri: PROXY_URL,
  requestTls: { ca: caCert },
});

// ─── HTML ────────────────────────────────────────────────────

const htmlTemplate = readFileSync(join(__dirname, "index.html"), "utf8");

// ─── API Proxy ───────────────────────────────────────────────

async function handleChat(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { messages } = JSON.parse(Buffer.concat(chunks).toString());

  try {
    // Mark assistant messages with cache_control so Anthropic caches the
    // conversation prefix. API allows up to 4 breakpoints — we use the
    // last 4 assistant turns to maximize cache hits across rounds.
    const CC = { type: "ephemeral", ttl: "1h" };
    const assistantIndices = messages
      .map((m, i) => m.role === "assistant" ? i : -1)
      .filter((i) => i >= 0);
    const breakpoints = new Set(assistantIndices.slice(-4));

    const cachedMessages = messages.map((m, i) => {
      if (breakpoints.has(i)) {
        const content = typeof m.content === "string"
          ? [{ type: "text", text: m.content, cache_control: CC }]
          : m.content;
        return { ...m, content };
      }
      return m;
    });

    const apiRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4096,
        stream: true,
        messages: cachedMessages,
      }),
      dispatcher: proxyAgent,
    });

    if (!apiRes.ok) {
      const err = await apiRes.text();
      res.writeHead(apiRes.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err }));
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const reader = apiRes.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(new TextDecoder().decode(value));
    }
    res.write("data: [DONE]\n\n");
    res.end();
  } catch (err) {
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ─── Server ──────────────────────────────────────────────────

const server = createServer((req, res) => {
  if (req.method === "POST" && req.url === "/api/chat") {
    handleChat(req, res);
  } else if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
    const html = htmlTemplate.replace("{{MODEL}}", MODEL);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  } else {
    res.writeHead(404);
    res.end("Not Found");
  }
});

server.listen(PORT, () => {
  console.log(`\n  Claude Chat Web UI`);
  console.log(`  http://localhost:${PORT}`);
  console.log(`  Proxy: ${PROXY_URL} | Model: ${MODEL}\n`);
});
