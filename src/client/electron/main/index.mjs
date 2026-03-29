import { app, BrowserWindow, ipcMain, dialog } from "electron";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readdirSync, readFileSync, writeFileSync, mkdirSync, unlinkSync, existsSync,
} from "node:fs";
import { startProxy, stopProxy } from "./proxy-manager.mjs";
import { initProxyAgent, runConversationTurn } from "./claude-client.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

let mainWindow = null;
let proxyPort = null;
let projectPath = null;

// Conversation state (in-memory cache)
const conversations = new Map(); // id -> { id, title, model, createdAt, updatedAt, messages }
let activeConvId = null;

// ─── Persistence helpers ───────────────────────────────────

function convDir() {
  if (!projectPath) return null;
  const dir = join(projectPath, ".cowork", "conversations");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function saveConversation(id) {
  const conv = conversations.get(id);
  if (!conv || !projectPath) return;
  const dir = convDir();
  if (!dir) return;
  conv.updatedAt = new Date().toISOString();
  // Auto-title from first user message
  if (!conv.title) {
    const firstUser = conv.messages.find((m) => m.role === "user" && typeof m.content === "string");
    conv.title = firstUser ? firstUser.content.slice(0, 40) : "New conversation";
  }
  writeFileSync(join(dir, id + ".json"), JSON.stringify(conv, null, 2));
}

function listConversationsFromDisk() {
  const dir = convDir();
  if (!dir || !existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try {
          const data = JSON.parse(readFileSync(join(dir, f), "utf8"));
          return { id: data.id, title: data.title, updatedAt: data.updatedAt, model: data.model };
        } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  } catch { return []; }
}

function loadConversationFromDisk(id) {
  const dir = convDir();
  if (!dir) return null;
  try {
    const data = JSON.parse(readFileSync(join(dir, id + ".json"), "utf8"));
    conversations.set(id, data);
    return data;
  } catch { return null; }
}

// ─── Window ────────────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    title: "CoWork IDE",
    webPreferences: {
      preload: join(__dirname, "..", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(join(__dirname, "..", "renderer", "index.html"));
  mainWindow.webContents.openDevTools({ mode: "bottom" });
}

// ─── IPC Handlers ──────────────────────────────────────────

ipcMain.handle("get-status", () => ({
  proxyPort,
  projectPath,
  activeConvId,
}));

ipcMain.handle("open-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"],
  });
  if (!result.canceled && result.filePaths.length > 0) {
    projectPath = result.filePaths[0];
    return projectPath;
  }
  return null;
});

ipcMain.handle("set-project-path", (_, path) => {
  projectPath = path;
});

ipcMain.handle("read-directory", (_, dirPath) => {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => !e.name.startsWith(".") && e.name !== "node_modules")
      .map((e) => ({ name: e.name, path: join(dirPath, e.name), isDirectory: e.isDirectory() }))
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  } catch { return []; }
});

ipcMain.handle("read-file", (_, filePath) => {
  try { return readFileSync(filePath, "utf8"); }
  catch (err) { return `Error: ${err.message}`; }
});

// ─── Conversation IPC ──────────────────────────────────────

ipcMain.handle("create-conversation", (_, model) => {
  const id = `conv-${Date.now()}`;
  const conv = {
    id,
    title: null,
    model: model || "claude-sonnet-4-20250514",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
  };
  conversations.set(id, conv);
  activeConvId = id;
  saveConversation(id);
  return id;
});

ipcMain.handle("list-conversations", () => {
  return listConversationsFromDisk();
});

ipcMain.handle("load-conversation", (_, id) => {
  let conv = conversations.get(id);
  if (!conv) conv = loadConversationFromDisk(id);
  if (!conv) return null;
  activeConvId = id;

  // Build a UI-friendly representation with tool steps
  const uiMessages = [];
  for (const m of conv.messages) {
    if (m.role === "user") {
      if (typeof m.content === "string") {
        uiMessages.push({ role: "user", text: m.content });
      }
      // tool_result messages (Array with type: "tool_result") are skipped in UI
      continue;
    }
    if (m.role === "assistant" && Array.isArray(m.content)) {
      const textParts = [];
      const toolCalls = [];
      for (const block of m.content) {
        if (block.type === "text") textParts.push(block.text);
        if (block.type === "tool_use") {
          toolCalls.push({
            id: block.id,
            name: block.name,
            input: block.input,
          });
        }
      }
      // Find matching tool_results from the next user message
      const myIdx = conv.messages.indexOf(m);
      const nextMsg = conv.messages[myIdx + 1];
      if (nextMsg?.role === "user" && Array.isArray(nextMsg.content)) {
        for (const tr of nextMsg.content) {
          if (tr.type === "tool_result") {
            const tc = toolCalls.find((t) => t.id === tr.tool_use_id);
            if (tc) {
              tc.output = tr.content;
              tc.isError = tr.is_error || false;
            }
          }
        }
      }
      uiMessages.push({
        role: "assistant",
        text: textParts.join("\n"),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      });
    }
  }

  return { id: conv.id, title: conv.title, model: conv.model, messages: uiMessages };
});

ipcMain.handle("delete-conversation", (_, id) => {
  conversations.delete(id);
  const dir = convDir();
  if (dir) try { unlinkSync(join(dir, id + ".json")); } catch {}
  if (activeConvId === id) activeConvId = null;
});

ipcMain.handle("send-message", async (event, { convId, text }) => {
  const conv = conversations.get(convId);
  if (!conv) throw new Error("Conversation not found");

  conv.messages.push({ role: "user", content: text });

  const emit = (evt) => {
    if (!mainWindow?.isDestroyed()) {
      mainWindow.webContents.send("stream-event", { convId, ...evt });
    }
  };

  try {
    await runConversationTurn(
      conv.messages, conv.model,
      projectPath || process.cwd(), emit,
    );
  } catch (err) {
    emit({ type: "error", message: err.message });
  }

  // Auto-save after each turn
  saveConversation(convId);
});

ipcMain.handle("stop-generation", (_, convId) => {
  // TODO: implement abort controller
});

// ─── App Lifecycle ─────────────────────────────────────────

app.whenReady().then(async () => {
  createWindow();

  try {
    const proxy = await startProxy();
    proxyPort = proxy.port;
    console.log(`Proxy started on port ${proxyPort}`);
    initProxyAgent(proxyPort);
  } catch (err) {
    console.error("Failed to start proxy:", err.message);
    dialog.showErrorBox("Proxy Error",
      `無法啟動 inject proxy:\n${err.message}\n\n請確認已執行 make auth TOKEN=...`);
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => { stopProxy(); app.quit(); });
app.on("before-quit", () => { stopProxy(); });
