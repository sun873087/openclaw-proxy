import { TLSSocket, createSecureContext } from "node:tls";
import { parseHTTPFromSocket } from "./http.mjs";
import { forwardToUpstream, streamResponseBack } from "./upstream.mjs";
import {
  logSeparator,
  logInterceptedCredentials,
  logRequestInfo,
} from "./logger.mjs";
import { captureAuth } from "./auth-capture.mjs";
import { injectAuth } from "./auth-inject.mjs";
import { acquireSlot, getActiveCount } from "./rate-limit.mjs";
import { replayInitSequence } from "./init-sequence.mjs";
import { generateCertForDomain, getCaCert } from "./ca.mjs";
import { ARGS } from "./cli.mjs";
import { R, G, Y, D, X } from "./constants.mjs";

export async function handleTLSConnection(tlsSocket, hostname, port) {
  while (!tlsSocket.destroyed) {
    try {
      const req = await parseHTTPFromSocket(tlsSocket);
      const reqId = logSeparator(
        `${req.method} https://${hostname}${req.path}`
      );

      // Log intercepted data
      logInterceptedCredentials(req.headers);
      logRequestInfo(req.method, req.path, req.headers, req.body, hostname);

      // ─── 模式分支 ───
      let effectiveHeaders = req.headers;
      let effectivePath = req.path;
      let effectiveBody = req.body;

      if (ARGS.mode === "learn") {
        captureAuth(hostname, req.headers, req.path, req.body);
      }

      let releaseSlot = () => {};

      if (ARGS.mode === "inject") {
        const injected = injectAuth(hostname, req.headers, req.path, req.body);
        effectiveHeaders = injected.headers;
        effectivePath = injected.path;
        effectiveBody = injected.body;

        // 初始化序列 + 並發控制
        await replayInitSequence();
        releaseSlot = await acquireSlot();
        console.log(`${G}  [inject] 已注入認證 (active: ${getActiveCount()})${X}`);
      }

      const connectionClose =
        req.headers["connection"]?.toLowerCase() === "close";

      // Forward to upstream
      const proxyRes = await forwardToUpstream(
        hostname,
        port,
        req.method,
        effectivePath,
        effectiveHeaders,
        effectiveBody
      );

      const upstreamClose =
        proxyRes.headers["connection"]?.toLowerCase() === "close";

      await streamResponseBack(
        tlsSocket,
        proxyRes,
        reqId,
        connectionClose || upstreamClose,
        hostname
      );

      releaseSlot();

      if (connectionClose || upstreamClose) {
        break;
      }
    } catch (err) {
      if (
        err.message === "Connection closed before headers received" ||
        err.message === "parseHTTPFromSocket timeout (30s)" ||
        err.code === "ECONNRESET"
      ) {
        break;
      }
      console.error(`${R}TLS 處理錯誤: ${err.message}${X}`);
      try {
        tlsSocket.end(
          "HTTP/1.1 502 Bad Gateway\r\n" +
            "Content-Type: application/json\r\n" +
            "Connection: close\r\n\r\n" +
            JSON.stringify({ error: "proxy_error", message: err.message })
        );
      } catch {}
      break;
    }
  }
}

export function handleConnect(req, clientSocket, head) {
  const [hostname, portStr] = req.url.split(":");
  const port = parseInt(portStr, 10) || 443;

  console.log(`${D}🔗 CONNECT ${hostname}:${port}${X}`);

  let domainCert;
  try {
    domainCert = generateCertForDomain(hostname);
  } catch (err) {
    console.error(`${R}憑證生成失敗 (${hostname}): ${err.message}${X}`);
    clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    clientSocket.end();
    return;
  }

  clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");

  const caCert = getCaCert();
  const secureContext = createSecureContext({
    key: domainCert.key,
    cert: Buffer.concat([domainCert.cert, caCert]),
  });

  const tlsSocket = new TLSSocket(clientSocket, {
    isServer: true,
    secureContext,
  });

  tlsSocket.on("error", (err) => {
    if (err.code === "ECONNRESET" || err.code === "EPIPE") return;
    console.error(`${R}TLS socket 錯誤 (${hostname}): ${err.message}${X}`);
  });

  handleTLSConnection(tlsSocket, hostname, port);
}

export async function handleHTTPRequest(req, res) {
  const reqId = logSeparator(`HTTP ${req.method} ${req.url}`);
  console.log(`${D}  (非 HTTPS 請求，直接轉發)${X}`);

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const bodyBuffer = Buffer.concat(chunks);

  logInterceptedCredentials(req.headers);

  try {
    const url = new URL(req.url);
    const options = {
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname + url.search,
      method: req.method,
      headers: { ...req.headers, host: url.host },
    };
    delete options.headers["proxy-connection"];

    const { request: httpReq } = await import("node:http");
    const proxyReq = httpReq(options, (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
      proxyRes.on("end", () => {
        console.log(`\n${Y}── #${reqId} 完成 ──${X}\n`);
      });
    });

    proxyReq.on("error", (err) => {
      console.error(`${R}HTTP 轉發失敗: ${err.message}${X}`);
      res.writeHead(502);
      res.end(JSON.stringify({ error: "proxy_error", message: err.message }));
    });

    if (bodyBuffer.length > 0) {
      proxyReq.write(bodyBuffer);
    }
    proxyReq.end();
  } catch (err) {
    console.error(`${R}HTTP 請求處理失敗: ${err.message}${X}`);
    res.writeHead(502);
    res.end(JSON.stringify({ error: "proxy_error", message: err.message }));
  }
}
