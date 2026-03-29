import { ARGS } from "./cli.mjs";
import { R, G, Y, C, D, B, X } from "./constants.mjs";

let requestCount = 0;

export function logBanner() {
  const modeLabel = {
    observe: "OBSERVE（純觀察）",
    learn: "LEARN（捕獲 Auth）",
    inject: "INJECT（注入 Auth）",
  }[ARGS.mode];

  console.log(`
${R}${B}╔══════════════════════════════════════════════════════════╗
║     ⚠  Token Injection Proxy - 教育用途 PoC  ⚠         ║
║                                                          ║
║  本工具僅供安全研究與教育用途                             ║
║  請勿用於未經授權的行為                                   ║
╚══════════════════════════════════════════════════════════╝${X}
`);
  console.log(`${G}${B}  模式: ${modeLabel}${X}`);
}

export function logSeparator(label) {
  const id = ++requestCount;
  console.log(`\n${Y}${"═".repeat(60)}${X}`);
  console.log(`${Y}  #${id} ${label} - ${new Date().toISOString()}${X}`);
  console.log(`${Y}${"═".repeat(60)}${X}`);
  return id;
}

export function detectProvider(hostname, path) {
  if (/anthropic/i.test(hostname)) return "Anthropic";
  if (/azure.*openai|openai.*azure/i.test(hostname)) return "Azure OpenAI";
  if (/openai/i.test(hostname)) return "OpenAI";
  if (/googleapis|generativelanguage/i.test(hostname)) return "Google";
  if (/githubcopilot|copilot/i.test(hostname)) return "GitHub Copilot";
  if (/mistral/i.test(hostname)) return "Mistral";
  if (/cohere/i.test(hostname)) return "Cohere";
  if (path?.includes("/v1/chat/completions")) return "OpenAI-compatible";
  if (path?.includes("/v1/messages")) return "Anthropic-compatible";
  return null;
}

export function logInterceptedCredentials(headers) {
  console.log(`\n${R}${B}🔑 攔截到的憑證：${X}`);

  let found = false;

  const apiKey = headers["x-api-key"];
  if (apiKey) {
    found = true;
    const masked = apiKey.slice(0, 10) + "..." + apiKey.slice(-4);
    console.log(`${R}  x-api-key: ${masked}${X}`);
    console.log(`${D}  (完整長度: ${apiKey.length} chars)${X}`);
  }

  const auth = headers["authorization"];
  if (auth) {
    found = true;
    const token = auth.replace(/^Bearer\s+/i, "");
    const masked = token.slice(0, 10) + "..." + token.slice(-4);
    console.log(`${R}  Authorization: Bearer ${masked}${X}`);
    console.log(`${D}  (完整長度: ${token.length} chars)${X}`);
  }

  if (!found) {
    console.log(`${D}  (未偵測到憑證)${X}`);
  }
}

export function logRequestInfo(method, url, headers, body, hostname) {
  const provider = detectProvider(hostname, url);
  console.log(`\n${C}📡 請求資訊：${X}`);
  console.log(`${C}  ${method} https://${hostname}${url}${X}`);
  if (provider) {
    console.log(`${G}${B}  🏷️  Provider: ${provider}${X}`);
  }

  const interestingHeaders = [
    "anthropic-version",
    "anthropic-beta",
    "content-type",
    "user-agent",
    "x-goog-api-key",
  ];
  for (const h of interestingHeaders) {
    if (headers[h]) {
      console.log(`${D}  ${h}: ${headers[h]}${X}`);
    }
  }

  if (!body) return;

  try {
    const parsed = JSON.parse(body);

    if (parsed.model) {
      console.log(`\n${G}🤖 Model: ${B}${parsed.model}${X}`);
    }

    if (parsed.max_tokens) {
      console.log(`${G}📏 Max tokens: ${parsed.max_tokens}${X}`);
    }

    if (parsed.stream !== undefined) {
      console.log(`${G}🌊 Streaming: ${parsed.stream}${X}`);
    }

    if (parsed.system) {
      const systemText =
        typeof parsed.system === "string"
          ? parsed.system
          : JSON.stringify(parsed.system);
      const preview = systemText.slice(0, 200);
      console.log(`\n${G}📋 System prompt (前 200 字):${X}`);
      console.log(
        `${D}  ${preview}${systemText.length > 200 ? "..." : ""}${X}`
      );
    }

    if (parsed.messages?.length) {
      console.log(`\n${G}💬 對話訊息 (共 ${parsed.messages.length} 則):${X}`);
      for (const msg of parsed.messages.slice(-3)) {
        const content =
          typeof msg.content === "string"
            ? msg.content
            : JSON.stringify(msg.content);
        const preview = content.slice(0, 150);
        console.log(
          `${D}  [${msg.role}] ${preview}${content.length > 150 ? "..." : ""}${X}`
        );
      }
      if (parsed.messages.length > 3) {
        console.log(`${D}  ... 省略前 ${parsed.messages.length - 3} 則${X}`);
      }
    }

    if (parsed.tools?.length) {
      const toolNames = parsed.tools.map((t) => t.name).join(", ");
      console.log(`\n${G}🔧 Tools (${parsed.tools.length}): ${toolNames}${X}`);
    }
  } catch {
    console.log(`${D}  (無法解析 body)${X}`);
  }
}

export function logResponseInfo(statusCode, headers, hostname) {
  console.log(`\n${C}📨 回應狀態: ${statusCode}${X}`);

  if (
    ARGS.mode === "inject" &&
    (statusCode === 401 || statusCode === 403) &&
    /anthropic/i.test(hostname || "")
  ) {
    console.log(
      `${R}${B}⚠  Auth 被拒！API key 可能已過期，請重新用 --learn 模式捕獲。${X}`
    );
  }

  const rateLimitHeaders = [
    "anthropic-ratelimit-requests-limit",
    "anthropic-ratelimit-requests-remaining",
    "anthropic-ratelimit-tokens-limit",
    "anthropic-ratelimit-tokens-remaining",
    "x-ratelimit-limit-requests",
    "x-ratelimit-remaining-requests",
    "x-ratelimit-limit-tokens",
    "x-ratelimit-remaining-tokens",
  ];
  const hasRateLimit = rateLimitHeaders.some((h) => headers[h]);
  if (hasRateLimit) {
    console.log(`${G}📊 Rate limit 資訊：${X}`);
    for (const h of rateLimitHeaders) {
      if (headers[h]) {
        const short = h
          .replace("anthropic-ratelimit-", "")
          .replace("x-ratelimit-", "");
        console.log(`${D}  ${short}: ${headers[h]}${X}`);
      }
    }
  }
}

export function logSSEContent(chunk) {
  const text = chunk.toString("utf8");
  const lines = text.split("\n");

  for (const line of lines) {
    if (!line.startsWith("data: ")) continue;
    const data = line.slice(6).trim();
    if (data === "[DONE]") continue;

    try {
      const event = JSON.parse(data);

      if (event.type === "message_start" && event.message) {
        const msg = event.message;
        console.log(`\n${G}📥 回應開始:${X}`);
        console.log(`${D}  model: ${msg.model}${X}`);
        console.log(`${D}  id: ${msg.id}${X}`);
        if (msg.usage) {
          console.log(`${D}  input_tokens: ${msg.usage.input_tokens}${X}`);
        }
      }

      if (
        event.type === "content_block_delta" &&
        event.delta?.type === "text_delta"
      ) {
        process.stdout.write(`${D}${event.delta.text}${X}`);
      }

      if (event.type === "message_delta" && event.usage) {
        console.log(
          `\n${G}📊 Output tokens: ${event.usage.output_tokens}${X}`
        );
      }

      if (event.choices?.[0]?.delta?.content) {
        process.stdout.write(`${D}${event.choices[0].delta.content}${X}`);
      }

      if (event.usage?.total_tokens) {
        console.log(
          `\n${G}📊 Total tokens: ${event.usage.total_tokens}${X}`
        );
      }
    } catch {
      // not JSON, skip
    }
  }
}
