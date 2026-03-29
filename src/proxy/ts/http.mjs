export function parseHTTPFromSocket(socket) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let headersParsed = false;
    let method, path, httpVersion;
    let headers = {};
    let headerEndIndex = -1;

    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      if (!headersParsed) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;

        headersParsed = true;
        headerEndIndex = headerEnd + 4;

        const headerStr = buffer.subarray(0, headerEnd).toString("utf8");
        const lines = headerStr.split("\r\n");

        const [m, p, v] = lines[0].split(" ");
        method = m;
        path = p;
        httpVersion = v;

        for (let i = 1; i < lines.length; i++) {
          const colonIdx = lines[i].indexOf(":");
          if (colonIdx === -1) continue;
          const key = lines[i].substring(0, colonIdx).trim().toLowerCase();
          const val = lines[i].substring(colonIdx + 1).trim();
          headers[key] = val;
        }

        const contentLength = parseInt(headers["content-length"], 10);
        const isChunked =
          headers["transfer-encoding"]?.toLowerCase() === "chunked";

        if (method === "GET" || method === "HEAD" || method === "DELETE") {
          if (!contentLength && !isChunked) {
            socket.removeListener("data", onData);
            resolve({ method, path, httpVersion, headers, body: "" });
            return;
          }
        }

        if (contentLength >= 0 && !isNaN(contentLength)) {
          const bodyReceived = buffer.length - headerEndIndex;
          if (bodyReceived >= contentLength) {
            socket.removeListener("data", onData);
            const body = buffer
              .subarray(headerEndIndex, headerEndIndex + contentLength)
              .toString("utf8");
            resolve({ method, path, httpVersion, headers, body });
            return;
          }
        } else if (isChunked) {
          if (buffer.includes("0\r\n\r\n", headerEndIndex)) {
            socket.removeListener("data", onData);
            const rawBody = buffer.subarray(headerEndIndex).toString("utf8");
            const body = decodeChunked(rawBody);
            resolve({ method, path, httpVersion, headers, body });
            return;
          }
        } else {
          socket.removeListener("data", onData);
          resolve({ method, path, httpVersion, headers, body: "" });
          return;
        }
      }

      if (headersParsed) {
        const contentLength = parseInt(headers["content-length"], 10);
        const isChunked =
          headers["transfer-encoding"]?.toLowerCase() === "chunked";

        if (contentLength >= 0 && !isNaN(contentLength)) {
          const bodyReceived = buffer.length - headerEndIndex;
          if (bodyReceived >= contentLength) {
            socket.removeListener("data", onData);
            const body = buffer
              .subarray(headerEndIndex, headerEndIndex + contentLength)
              .toString("utf8");
            resolve({ method, path, httpVersion, headers, body });
            return;
          }
        } else if (isChunked) {
          if (buffer.includes("0\r\n\r\n", headerEndIndex)) {
            socket.removeListener("data", onData);
            const rawBody = buffer.subarray(headerEndIndex).toString("utf8");
            const body = decodeChunked(rawBody);
            resolve({ method, path, httpVersion, headers, body });
            return;
          }
        }
      }
    };

    const timeout = setTimeout(() => {
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("end", onEnd);
      reject(new Error("parseHTTPFromSocket timeout (30s)"));
    }, 30000);

    const onError = (err) => {
      clearTimeout(timeout);
      socket.removeListener("data", onData);
      reject(err);
    };

    const onEnd = () => {
      clearTimeout(timeout);
      socket.removeListener("data", onData);
      if (headersParsed) {
        const body = buffer.subarray(headerEndIndex).toString("utf8");
        resolve({ method, path, httpVersion, headers, body });
      } else {
        reject(new Error("Connection closed before headers received"));
      }
    };

    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("end", onEnd);
  });
}

export function decodeChunked(raw) {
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
