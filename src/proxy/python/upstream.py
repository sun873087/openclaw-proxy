import asyncio
import json
import ssl

from .logger import log_response_info, log_sse_content
from .constants import G, Y, D, R, X


async def forward_to_upstream(hostname, port, method, path, headers, body):
    """Connect to upstream HTTPS server and send the request.

    Returns (status_code, status_message, response_headers, reader).
    """
    ssl_ctx = ssl.create_default_context()
    reader, writer = await asyncio.open_connection(hostname, port or 443, ssl=ssl_ctx)

    # Build headers, removing hop-by-hop
    send_headers = dict(headers)
    send_headers["host"] = hostname
    for key in ("connection", "proxy-connection", "keep-alive", "transfer-encoding"):
        send_headers.pop(key, None)

    if body and len(body) > 0:
        body_bytes = body.encode("utf-8") if isinstance(body, str) else body
        send_headers["content-length"] = str(len(body_bytes))
    else:
        body_bytes = b""

    # Build raw HTTP request
    request_line = f"{method} {path} HTTP/1.1\r\n"
    header_lines = "".join(f"{k}: {v}\r\n" for k, v in send_headers.items())
    request_data = (request_line + header_lines + "\r\n").encode("utf-8")

    writer.write(request_data)
    if body_bytes:
        writer.write(body_bytes)
    await writer.drain()

    # Read response status line
    status_line = await asyncio.wait_for(reader.readline(), timeout=60.0)
    status_str = status_line.decode("utf-8", errors="replace").strip()
    parts = status_str.split(" ", 2)
    status_code = int(parts[1]) if len(parts) > 1 else 502
    status_message = parts[2] if len(parts) > 2 else ""

    # Read response headers
    response_headers = {}
    raw_header_lines = []
    while True:
        line = await asyncio.wait_for(reader.readline(), timeout=30.0)
        line_str = line.decode("utf-8", errors="replace").strip()
        if not line_str:
            break
        raw_header_lines.append(line_str)
        colon_idx = line_str.find(":")
        if colon_idx != -1:
            key = line_str[:colon_idx].strip()
            val = line_str[colon_idx + 1:].strip()
            response_headers[key.lower()] = val

    return {
        "status_code": status_code,
        "status_message": status_message,
        "headers": response_headers,
        "raw_header_lines": raw_header_lines,
        "reader": reader,
        "writer": writer,
    }


async def stream_response_back(client_writer, upstream_resp, req_id, connection_close, hostname):
    """Stream the upstream response back to the client using chunked encoding."""
    status_code = upstream_resp["status_code"]
    status_message = upstream_resp["status_message"]
    resp_headers = upstream_resp["headers"]
    raw_header_lines = upstream_resp["raw_header_lines"]
    upstream_reader = upstream_resp["reader"]
    upstream_writer = upstream_resp["writer"]

    # Build response headers
    header_output = [f"HTTP/1.1 {status_code} {status_message}"]
    for line in raw_header_lines:
        key = line.split(":")[0].strip().lower()
        if key in ("transfer-encoding", "content-length"):
            continue
        header_output.append(line)
    header_output.append("Transfer-Encoding: chunked")
    header_output.append("")
    header_output.append("")

    client_writer.write("\r\n".join(header_output).encode("utf-8"))
    await client_writer.drain()

    log_response_info(status_code, resp_headers, hostname)

    content_type = resp_headers.get("content-type", "")
    is_streaming = "text/event-stream" in content_type or "application/x-ndjson" in content_type

    if is_streaming:
        print(f"\n{G}🌊 Streaming 回應內容：{X}")

    response_chunks = []

    # Determine how to read the body
    is_chunked = resp_headers.get("transfer-encoding", "").lower() == "chunked"
    content_length_str = resp_headers.get("content-length")

    if is_chunked:
        # Read chunked body from upstream
        while True:
            size_line = await asyncio.wait_for(upstream_reader.readline(), timeout=60.0)
            size_str = size_line.decode("utf-8", errors="replace").strip()
            if not size_str:
                continue
            try:
                chunk_size = int(size_str, 16)
            except ValueError:
                break
            if chunk_size == 0:
                # Read trailing \r\n
                await upstream_reader.readline()
                break
            chunk_data = await asyncio.wait_for(
                _read_exactly(upstream_reader, chunk_size), timeout=60.0
            )
            # Read trailing \r\n after chunk
            await upstream_reader.readline()

            if is_streaming:
                log_sse_content(chunk_data)
            else:
                response_chunks.append(chunk_data)

            # Write chunk to client in chunked encoding
            hex_size = format(len(chunk_data), "x")
            client_writer.write(f"{hex_size}\r\n".encode("utf-8"))
            client_writer.write(chunk_data)
            client_writer.write(b"\r\n")
            await client_writer.drain()
    elif content_length_str is not None:
        remaining = int(content_length_str)
        while remaining > 0:
            read_size = min(remaining, 65536)
            chunk_data = await asyncio.wait_for(upstream_reader.read(read_size), timeout=60.0)
            if not chunk_data:
                break
            remaining -= len(chunk_data)

            if is_streaming:
                log_sse_content(chunk_data)
            else:
                response_chunks.append(chunk_data)

            hex_size = format(len(chunk_data), "x")
            client_writer.write(f"{hex_size}\r\n".encode("utf-8"))
            client_writer.write(chunk_data)
            client_writer.write(b"\r\n")
            await client_writer.drain()
    else:
        # Read until connection closes (for responses with no content-length or chunked)
        while True:
            chunk_data = await asyncio.wait_for(upstream_reader.read(65536), timeout=60.0)
            if not chunk_data:
                break

            if is_streaming:
                log_sse_content(chunk_data)
            else:
                response_chunks.append(chunk_data)

            hex_size = format(len(chunk_data), "x")
            client_writer.write(f"{hex_size}\r\n".encode("utf-8"))
            client_writer.write(chunk_data)
            client_writer.write(b"\r\n")
            await client_writer.drain()

    # Write final chunk
    client_writer.write(b"0\r\n\r\n")
    await client_writer.drain()

    if not is_streaming and response_chunks:
        full_body = b"".join(response_chunks).decode("utf-8", errors="replace")
        try:
            parsed = json.loads(full_body)
            if parsed.get("content") or parsed.get("choices"):
                preview = full_body[:300]
                ellipsis = "..." if len(full_body) > 300 else ""
                print(f"\n{G}📥 回應內容 (前 300 字):{X}")
                print(f"{D}  {preview}{ellipsis}{X}")
        except (json.JSONDecodeError, TypeError):
            pass

    print(f"\n{Y}── #{req_id} 完成 ──{X}\n")

    if connection_close:
        try:
            client_writer.close()
        except Exception:
            pass

    # Close upstream
    try:
        upstream_writer.close()
    except Exception:
        pass


async def _read_exactly(reader, n):
    """Read exactly n bytes from reader."""
    data = b""
    while len(data) < n:
        chunk = await reader.read(n - len(data))
        if not chunk:
            break
        data += chunk
    return data
