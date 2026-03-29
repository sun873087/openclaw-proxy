/**
 * 透過 inject proxy 使用 Anthropic SDK 的範例 client。
 *
 * 使用方式（proxy 需先在 inject 模式運行）：
 *   make inject &
 *   make client
 *   make ask Q="你的問題"
 *   make stream Q="你的問題"
 *
 * 不需要設定任何 API key，proxy 會自動注入。
 */

import Anthropic from "@anthropic-ai/sdk";
import { ProxyAgent } from "undici";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = dirname(dirname(dirname(__dirname)));

// ─── 設定 ───────────────────────────────────────────────────

const PROXY_URL = process.env.PROXY_URL || "http://localhost:8888";
const CA_CERT_PATH = join(PROJECT_ROOT, "data", "ca-cert.pem");
const MODEL = process.env.MODEL || "claude-sonnet-4-20250514";
const MAX_TOKENS = parseInt(process.env.MAX_TOKENS || "1024", 10);

// ─── 解析 CLI 參數 ──────────────────────────────────────────

const args = process.argv.slice(2);
const streaming = args.includes("--stream");
const filteredArgs = args.filter((a) => a !== "--stream");
const userQuestion = filteredArgs.join(" ");

// ─── 建立 SDK client（走 proxy，不帶 key）────────────────────

const caCert = readFileSync(CA_CERT_PATH);

const proxyAgent = new ProxyAgent({
  uri: PROXY_URL,
  requestTls: {
    ca: caCert,
  },
});

const client = new Anthropic({
  apiKey: "dummy-key-injected-by-proxy",
  fetchOptions: {
    dispatcher: proxyAgent,
  },
});

// ─── 發送請求 ────────────────────────────────────────────────

async function ask(question) {
  if (streaming) {
    process.stdout.write("\n");
    const stream = client.messages.stream({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      messages: [{ role: "user", content: question }],
    });
    for await (const event of stream) {
      if (
        event.type === "content_block_delta" &&
        event.delta?.type === "text_delta"
      ) {
        process.stdout.write(event.delta.text);
      }
    }
    const final = await stream.finalMessage();
    console.log(
      `\n\n[${final.usage.input_tokens} in / ${final.usage.output_tokens} out]`
    );
  } else {
    const message = await client.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      messages: [{ role: "user", content: question }],
    });
    const text = message.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    console.log(`\n${text}`);
    console.log(
      `\n[${message.usage.input_tokens} in / ${message.usage.output_tokens} out]`
    );
  }
}

// ─── 主程式 ──────────────────────────────────────────────────

if (userQuestion) {
  await ask(userQuestion);
} else {
  console.log(`Proxy: ${PROXY_URL} | Model: ${MODEL}`);
  console.log('輸入問題，按 Enter 送出。Ctrl+C 離開。\n');

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const prompt = () => {
    rl.question("> ", async (line) => {
      const q = line.trim();
      if (!q) {
        prompt();
        return;
      }
      try {
        await ask(q);
      } catch (err) {
        console.error(`Error: ${err.message}`);
      }
      console.log();
      prompt();
    });
  };

  prompt();
}
