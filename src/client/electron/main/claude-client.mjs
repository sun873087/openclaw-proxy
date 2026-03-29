/**
 * Claude API Client with tool execution loop.
 * Handles SSE streaming, tool_use parsing, and automatic tool execution.
 */

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ProxyAgent } from "undici";
import { executeTool } from "./tools/executor.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = dirname(dirname(dirname(dirname(__dirname))));
const CA_CERT_PATH = join(PROJECT_ROOT, "data", "ca-cert.pem");

let proxyAgent = null;

function getToolDescription(name, input) {
  switch (name) {
    case "Bash": return input.description || (input.command || "").slice(0, 60);
    case "Read": return `Read ${(input.file_path || "").split("/").pop()}`;
    case "Write": return `Create ${(input.file_path || "").split("/").pop()}`;
    case "Edit": return `Edit ${(input.file_path || "").split("/").pop()}`;
    case "Glob": return `Search ${input.pattern || ""}`;
    case "Grep": return `Search for "${(input.pattern || "").slice(0, 40)}"`;
    default: return name;
  }
}

function getToolIcon(name) {
  switch (name) {
    case "Bash": return "\u{1F4DD}"; // 📝
    case "Read": return "\u{1F4C4}"; // 📄
    case "Write": return "\u{1F4CE}"; // 📎
    case "Edit": return "\u{270F}\uFE0F"; // ✏️
    case "Glob": return "\u{1F50D}"; // 🔍
    case "Grep": return "\u{1F50E}"; // 🔎
    default: return "\u{1F527}"; // 🔧
  }
}

export function initProxyAgent(proxyPort) {
  const caCert = readFileSync(CA_CERT_PATH);
  proxyAgent = new ProxyAgent({
    uri: `http://localhost:${proxyPort}`,
    requestTls: { ca: caCert },
  });
}

/**
 * Run a full conversation turn with tool execution loop.
 * Emits events via the callback as the conversation progresses.
 *
 * @param {Array} messages - conversation history
 * @param {string} model - model name
 * @param {string} cwd - working directory for tools
 * @param {Function} emit - (event) => void
 * @returns {Promise<void>}
 */
export async function runConversationTurn(messages, model, cwd, emit) {
  let loopCount = 0;
  const MAX_LOOPS = 25;

  while (loopCount++ < MAX_LOOPS) {
    const assistantMessage = await streamClaudeAPI(messages, model, emit);
    messages.push({ role: "assistant", content: assistantMessage.content });

    if (assistantMessage.stopReason === "end_turn" || assistantMessage.stopReason === "max_tokens") {
      emit({ type: "turn_complete", stopReason: assistantMessage.stopReason });
      break;
    }

    if (assistantMessage.stopReason === "tool_use") {
      const toolUseBlocks = assistantMessage.content.filter((b) => b.type === "tool_use");
      const toolResults = [];

      for (const toolUse of toolUseBlocks) {
        const toolDesc = getToolDescription(toolUse.name, toolUse.input);
        emit({ type: "tool_executing", id: toolUse.id, name: toolUse.name, input: toolUse.input, description: toolDesc });

        const result = await executeTool(toolUse.name, toolUse.input, cwd);

        emit({
          type: "tool_result",
          id: toolUse.id,
          name: toolUse.name,
          output: result.output,
          isError: result.isError,
        });

        // Image results use image content block for Claude vision
        const toolResultContent = result.isImage
          ? [
              { type: "image", source: { type: "base64", media_type: result.mediaType, data: result.output } },
              { type: "text", text: `Image: ${toolUse.input.file_path}` },
            ]
          : result.output;

        toolResults.push({
          type: "tool_result",
          tool_use_id: toolUse.id,
          content: toolResultContent,
          is_error: result.isError,
        });
      }

      messages.push({ role: "user", content: toolResults });
      // Signal renderer to start a new assistant message for the next response
      emit({ type: "new_response" });
      continue;
    }

    // Unknown stop reason
    emit({ type: "turn_complete", stopReason: assistantMessage.stopReason });
    break;
  }

  if (loopCount >= MAX_LOOPS) {
    emit({ type: "error", message: "Tool execution loop limit reached (25)" });
  }
}

/**
 * Stream a single Claude API call. Returns the full assistant message.
 */
async function streamClaudeAPI(messages, model, emit) {
  if (!proxyAgent) throw new Error("Proxy agent not initialized");

  // Add cache_control to last 4 assistant messages
  const CC = { type: "ephemeral", ttl: "1h" };
  const assistantIndices = messages
    .map((m, i) => (m.role === "assistant" ? i : -1))
    .filter((i) => i >= 0);
  const breakpoints = new Set(assistantIndices.slice(-4));

  const cachedMessages = messages.map((m, i) => {
    if (breakpoints.has(i) && typeof m.content === "string") {
      return { ...m, content: [{ type: "text", text: m.content, cache_control: CC }] };
    }
    return m;
  });

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      max_tokens: 16384,
      stream: true,
      messages: cachedMessages,
    }),
    dispatcher: proxyAgent,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`API ${res.status}: ${errText}`);
  }

  // Parse SSE stream
  const contentBlocks = [];
  let currentBlockIdx = -1;
  let currentToolInput = "";
  let stopReason = "end_turn";
  let usage = null;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop(); // keep incomplete line

    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const data = line.slice(6).trim();
      if (data === "[DONE]") continue;

      let event;
      try { event = JSON.parse(data); } catch { continue; }

      switch (event.type) {
        case "content_block_start": {
          currentBlockIdx = event.index;
          const block = event.content_block;
          if (block.type === "text") {
            contentBlocks[currentBlockIdx] = { type: "text", text: "" };
          } else if (block.type === "tool_use") {
            contentBlocks[currentBlockIdx] = {
              type: "tool_use",
              id: block.id,
              name: block.name,
              input: {},
            };
            currentToolInput = "";
            emit({ type: "tool_use_start", id: block.id, name: block.name, icon: getToolIcon(block.name) });
          }
          break;
        }

        case "content_block_delta": {
          const delta = event.delta;
          if (delta.type === "text_delta") {
            contentBlocks[currentBlockIdx].text += delta.text;
            emit({ type: "text_delta", text: delta.text });
          } else if (delta.type === "input_json_delta") {
            currentToolInput += delta.partial_json;
          }
          break;
        }

        case "content_block_stop": {
          const block = contentBlocks[currentBlockIdx];
          if (block?.type === "tool_use") {
            try {
              block.input = JSON.parse(currentToolInput);
            } catch {
              block.input = {};
            }
            const desc = getToolDescription(block.name, block.input);
            emit({ type: "tool_use_complete", id: block.id, name: block.name, input: block.input, description: desc, icon: getToolIcon(block.name) });
          }
          break;
        }

        case "message_start": {
          if (event.message?.usage) {
            usage = event.message.usage;
          }
          break;
        }

        case "message_delta": {
          if (event.delta?.stop_reason) {
            stopReason = event.delta.stop_reason;
          }
          if (event.usage) {
            usage = { ...usage, ...event.usage };
          }
          break;
        }
      }
    }
  }

  emit({ type: "message_usage", usage });

  return { content: contentBlocks, stopReason };
}
