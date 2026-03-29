import { request as httpsRequest } from "node:https";
import { logResponseInfo, logSSEContent } from "./logger.mjs";
import { G, Y, D, R, X } from "./constants.mjs";

export function forwardToUpstream(hostname, port, method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname,
      port: port || 443,
      path,
      method,
      headers: { ...headers, host: hostname },
    };

    delete options.headers["connection"];
    delete options.headers["proxy-connection"];
    delete options.headers["keep-alive"];
    delete options.headers["transfer-encoding"];

    if (body && body.length > 0) {
      options.headers["content-length"] = Buffer.byteLength(body).toString();
    }

    const proxyReq = httpsRequest(options, (proxyRes) => {
      resolve(proxyRes);
    });

    proxyReq.on("error", reject);

    if (body && body.length > 0) {
      proxyReq.write(body);
    }
    proxyReq.end();
  });
}

export function streamResponseBack(tlsSocket, proxyRes, reqId, connectionClose, hostname) {
  return new Promise((resolve, reject) => {
    const statusLine = `HTTP/1.1 ${proxyRes.statusCode} ${proxyRes.statusMessage || ""}`;
    const headerLines = [statusLine];

    const rawHeaders = proxyRes.rawHeaders;
    for (let i = 0; i < rawHeaders.length; i += 2) {
      const name = rawHeaders[i];
      const value = rawHeaders[i + 1];
      if (name.toLowerCase() === "transfer-encoding") continue;
      headerLines.push(`${name}: ${value}`);
    }

    const finalHeaders = headerLines.filter(
      (l) => !l.toLowerCase().startsWith("content-length:")
    );
    finalHeaders.push("Transfer-Encoding: chunked");
    finalHeaders.push("");
    finalHeaders.push("");

    tlsSocket.write(finalHeaders.join("\r\n"));

    logResponseInfo(proxyRes.statusCode, proxyRes.headers, hostname);

    const isStreaming =
      proxyRes.headers["content-type"]?.includes("text/event-stream") ||
      proxyRes.headers["content-type"]?.includes("application/x-ndjson");

    if (isStreaming) {
      console.log(`\n${G}🌊 Streaming 回應內容：${X}`);
    }

    const responseChunks = [];

    proxyRes.on("data", (chunk) => {
      if (isStreaming) {
        logSSEContent(chunk);
      } else {
        responseChunks.push(chunk);
      }
      const hex = chunk.length.toString(16);
      tlsSocket.write(`${hex}\r\n`);
      tlsSocket.write(chunk);
      tlsSocket.write("\r\n");
    });

    proxyRes.on("end", () => {
      tlsSocket.write("0\r\n\r\n");

      if (!isStreaming && responseChunks.length > 0) {
        const fullBody = Buffer.concat(responseChunks).toString("utf8");
        try {
          const parsed = JSON.parse(fullBody);
          if (parsed.content || parsed.choices) {
            const preview = fullBody.slice(0, 300);
            console.log(`\n${G}📥 回應內容 (前 300 字):${X}`);
            console.log(
              `${D}  ${preview}${fullBody.length > 300 ? "..." : ""}${X}`
            );
          }
        } catch {}
      }

      console.log(`\n${Y}── #${reqId} 完成 ──${X}\n`);
      if (connectionClose) {
        tlsSocket.end();
      }
      resolve();
    });

    proxyRes.on("error", (err) => {
      console.error(`${R}上游回應錯誤: ${err.message}${X}`);
      tlsSocket.end();
      reject(err);
    });
  });
}
