import asyncio


async def parse_http_from_reader(reader):
    """Parse an HTTP request from an asyncio.StreamReader.

    Returns dict with keys: method, path, httpVersion, headers, body.
    """
    buffer = b""

    # Read headers
    async def _read_until_headers():
        nonlocal buffer
        while b"\r\n\r\n" not in buffer:
            chunk = await reader.read(65536)
            if not chunk:
                if buffer:
                    raise ConnectionError("Connection closed before headers received")
                raise ConnectionError("Connection closed before headers received")
            buffer += chunk

    await asyncio.wait_for(_read_until_headers(), timeout=30.0)

    header_end = buffer.index(b"\r\n\r\n")
    header_bytes = buffer[:header_end]
    body_start = header_end + 4

    header_str = header_bytes.decode("utf-8", errors="replace")
    lines = header_str.split("\r\n")

    request_line = lines[0].split(" ", 2)
    method = request_line[0]
    path = request_line[1] if len(request_line) > 1 else "/"
    http_version = request_line[2] if len(request_line) > 2 else "HTTP/1.1"

    headers = {}
    for line in lines[1:]:
        colon_idx = line.find(":")
        if colon_idx == -1:
            continue
        key = line[:colon_idx].strip().lower()
        val = line[colon_idx + 1:].strip()
        headers[key] = val

    content_length_str = headers.get("content-length")
    is_chunked = headers.get("transfer-encoding", "").lower() == "chunked"

    # Methods that typically have no body
    if method in ("GET", "HEAD", "DELETE"):
        if content_length_str is None and not is_chunked:
            return {"method": method, "path": path, "httpVersion": http_version,
                    "headers": headers, "body": ""}

    remaining = buffer[body_start:]

    if content_length_str is not None:
        content_length = int(content_length_str)
        while len(remaining) < content_length:
            chunk = await asyncio.wait_for(reader.read(65536), timeout=30.0)
            if not chunk:
                break
            remaining += chunk
        body = remaining[:content_length].decode("utf-8", errors="replace")
    elif is_chunked:
        while b"0\r\n\r\n" not in remaining:
            chunk = await asyncio.wait_for(reader.read(65536), timeout=30.0)
            if not chunk:
                break
            remaining += chunk
        body = decode_chunked(remaining.decode("utf-8", errors="replace"))
    else:
        body = ""

    return {"method": method, "path": path, "httpVersion": http_version,
            "headers": headers, "body": body}


def decode_chunked(raw):
    """Decode chunked transfer encoding to plain text."""
    parts = []
    pos = 0
    while pos < len(raw):
        line_end = raw.find("\r\n", pos)
        if line_end == -1:
            break
        size_str = raw[pos:line_end]
        try:
            size = int(size_str, 16)
        except ValueError:
            break
        if size == 0:
            break
        pos = line_end + 2
        parts.append(raw[pos:pos + size])
        pos += size + 2
    return "".join(parts)
