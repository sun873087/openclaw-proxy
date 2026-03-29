/**
 * Fork the inject proxy as a child process.
 * Waits for IPC ready signal, returns the port.
 */

import { fork } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = dirname(dirname(dirname(dirname(__dirname))));
const PROXY_ENTRY = join(PROJECT_ROOT, "src", "proxy", "ts", "index.mjs");

let proxyChild = null;

export function startProxy() {
  return new Promise((resolve, reject) => {
    const child = fork(PROXY_ENTRY, ["--inject", "--port", "0"], {
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      env: { ...process.env },
    });

    proxyChild = child;

    child.stdout.on("data", () => {});
    child.stderr.on("data", () => {});

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Proxy startup timeout"));
    }, 15000);

    child.on("message", (msg) => {
      if (msg.type === "ready") {
        clearTimeout(timer);
        resolve({ port: msg.port, mode: msg.mode });
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("exit", (code) => {
      clearTimeout(timer);
      proxyChild = null;
      if (code !== 0 && code !== null) {
        reject(new Error(`Proxy exited with code ${code}`));
      }
    });
  });
}

export function stopProxy() {
  if (proxyChild) {
    proxyChild.kill("SIGTERM");
    proxyChild = null;
  }
}
