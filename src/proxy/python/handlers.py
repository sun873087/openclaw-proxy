import asyncio
import json
import os
import socket as socket_mod
import ssl
import tempfile

from .http_parser import parse_http_from_reader
from .upstream import forward_to_upstream, stream_response_back
from .logger import (
    log_separator, log_intercepted_credentials, log_request_info,
)
from .auth_capture import capture_auth
from .auth_inject import inject_auth
from .rate_limit import acquire_slot, get_active_count
from .init_sequence import replay_init_sequence
from .ca import generate_cert_for_domain, get_ca_cert
from .cli import ARGS
from .constants import R, G, Y, D, X


class _MITMStreamProtocol(asyncio.StreamReaderProtocol):
    """StreamReaderProtocol that returns False from eof_received.

    The default StreamReaderProtocol returns True, which conflicts with
    SSL transports and causes premature connection closure.
    """

    def eof_received(self):
        super().eof_received()
        return False


async def handle_tls_connection(reader, writer, hostname, port):
    while True:
        try:
            req = await parse_http_from_reader(reader)
        except (ConnectionError, asyncio.TimeoutError, OSError):
            break
        except Exception:
            break

        try:
            req_id = log_separator(f"{req['method']} https://{hostname}{req['path']}")

            log_intercepted_credentials(req["headers"])
            log_request_info(req["method"], req["path"], req["headers"], req["body"], hostname)

            effective_headers = req["headers"]
            effective_path = req["path"]
            effective_body = req["body"]

            if ARGS["mode"] == "learn":
                capture_auth(hostname, req["headers"], req["path"], req["body"])

            release_slot = lambda: None

            if ARGS["mode"] == "inject":
                injected = inject_auth(hostname, req["headers"], req["path"], req["body"])
                effective_headers = injected["headers"]
                effective_path = injected["path"]
                effective_body = injected["body"]

                await replay_init_sequence()
                release_slot = await acquire_slot()
                print(f"{G}  [inject] 已注入認證 (active: {get_active_count()}){X}")

            connection_close = (
                req["headers"].get("connection", "").lower() == "close"
            )

            upstream_resp = await forward_to_upstream(
                hostname, port,
                req["method"], effective_path,
                effective_headers, effective_body,
            )

            upstream_close = (
                upstream_resp["headers"].get("connection", "").lower() == "close"
            )

            await stream_response_back(
                writer, upstream_resp, req_id,
                connection_close or upstream_close, hostname,
            )

            release_slot()

            if connection_close or upstream_close:
                break

        except Exception as err:
            err_msg = str(err)
            if (
                "Connection closed before headers received" in err_msg
                or "timeout" in err_msg.lower()
                or "ECONNRESET" in err_msg
                or isinstance(err, ConnectionResetError)
            ):
                break
            print(f"{R}TLS 處理錯誤: {err_msg}{X}")
            try:
                error_response = (
                    "HTTP/1.1 502 Bad Gateway\r\n"
                    "Content-Type: application/json\r\n"
                    "Connection: close\r\n\r\n"
                    + json.dumps({"error": "proxy_error", "message": err_msg})
                )
                writer.write(error_response.encode("utf-8"))
                await writer.drain()
            except Exception:
                pass
            break


async def handle_connect(initial_line, client_reader, client_writer):
    """Handle CONNECT tunnel request."""
    parts = initial_line.split()
    if len(parts) < 2:
        client_writer.close()
        return

    host_port = parts[1]
    if ":" in host_port:
        hostname, port_str = host_port.rsplit(":", 1)
        try:
            port = int(port_str)
        except ValueError:
            port = 443
    else:
        hostname = host_port
        port = 443

    print(f"{D}🔗 CONNECT {hostname}:{port}{X}")

    # Consume remaining headers until empty line
    while True:
        line = await client_reader.readline()
        if line in (b"\r\n", b"\n", b""):
            break

    # Generate cert for domain
    try:
        key_bytes, cert_bytes = generate_cert_for_domain(hostname)
    except Exception as err:
        print(f"{R}憑證生成失敗 ({hostname}): {err}{X}")
        client_writer.write(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
        await client_writer.drain()
        client_writer.close()
        return

    # Send 200 Connection Established
    client_writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
    await client_writer.drain()

    ca_cert = get_ca_cert()

    key_tmp = tempfile.NamedTemporaryFile(suffix=".pem", delete=False)
    cert_tmp = tempfile.NamedTemporaryFile(suffix=".pem", delete=False)
    try:
        key_tmp.write(key_bytes)
        key_tmp.flush()
        key_tmp.close()

        cert_tmp.write(cert_bytes)
        cert_tmp.write(ca_cert)
        cert_tmp.flush()
        cert_tmp.close()

        ssl_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ssl_ctx.load_cert_chain(cert_tmp.name, key_tmp.name)

        # TLS upgrade using start_tls with a custom protocol
        # that overrides eof_received to avoid the SSL conflict
        loop = asyncio.get_event_loop()
        transport = client_writer.transport

        tls_reader = asyncio.StreamReader()
        tls_protocol = _MITMStreamProtocol(tls_reader)

        new_transport = await loop.start_tls(
            transport, tls_protocol, ssl_ctx, server_side=True,
        )

        tls_writer = asyncio.StreamWriter(
            new_transport, tls_protocol, tls_reader, loop,
        )

        await handle_tls_connection(tls_reader, tls_writer, hostname, port)

    except ssl.SSLError as err:
        if "ECONNRESET" not in str(err) and "EPIPE" not in str(err):
            print(f"{R}TLS socket 錯誤 ({hostname}): {err}{X}")
    except (ConnectionResetError, BrokenPipeError, OSError):
        pass
    except Exception as err:
        print(f"{R}TLS 升級錯誤 ({hostname}): {err}{X}")
    finally:
        os.unlink(key_tmp.name)
        os.unlink(cert_tmp.name)


async def handle_http_request(initial_line, client_reader, client_writer):
    """Handle plain HTTP request (non-CONNECT)."""
    # Parse the request line
    parts = initial_line.split(" ", 2)
    method = parts[0]
    url = parts[1] if len(parts) > 1 else "/"

    req_id = log_separator(f"HTTP {method} {url}")
    print(f"{D}  (非 HTTPS 請求，直接轉發){X}")

    # Read remaining headers
    headers = {}
    while True:
        line = await client_reader.readline()
        line_str = line.decode("utf-8", errors="replace").strip()
        if not line_str:
            break
        colon_idx = line_str.find(":")
        if colon_idx != -1:
            key = line_str[:colon_idx].strip().lower()
            val = line_str[colon_idx + 1:].strip()
            headers[key] = val

    # Read body
    body = ""
    content_length_str = headers.get("content-length")
    if content_length_str:
        content_length = int(content_length_str)
        body_bytes = await client_reader.readexactly(content_length)
        body = body_bytes.decode("utf-8", errors="replace")

    log_intercepted_credentials(headers)

    try:
        # Parse URL
        from urllib.parse import urlparse
        parsed_url = urlparse(url)
        hostname = parsed_url.hostname or "localhost"
        port = parsed_url.port or 80
        path = parsed_url.path + ("?" + parsed_url.query if parsed_url.query else "")

        headers.pop("proxy-connection", None)
        headers["host"] = hostname

        # Plain HTTP forward (not HTTPS)
        reader, writer = await asyncio.open_connection(hostname, port)

        request_line = f"{method} {path} HTTP/1.1\r\n"
        header_lines = "".join(f"{k}: {v}\r\n" for k, v in headers.items())
        if body:
            body_bytes = body.encode("utf-8")
            header_lines += f"content-length: {len(body_bytes)}\r\n"
        else:
            body_bytes = b""

        writer.write((request_line + header_lines + "\r\n").encode("utf-8"))
        if body_bytes:
            writer.write(body_bytes)
        await writer.drain()

        # Read and forward response
        response_data = await reader.read(65536)
        while response_data:
            client_writer.write(response_data)
            await client_writer.drain()
            try:
                response_data = await asyncio.wait_for(reader.read(65536), timeout=10.0)
            except asyncio.TimeoutError:
                break

        print(f"\n{Y}── #{req_id} 完成 ──{X}\n")
        writer.close()

    except Exception as err:
        print(f"{R}HTTP 轉發失敗: {err}{X}")
        error_body = json.dumps({"error": "proxy_error", "message": str(err)})
        response = (
            "HTTP/1.1 502 Bad Gateway\r\n"
            f"Content-Length: {len(error_body)}\r\n"
            "Content-Type: application/json\r\n"
            "Connection: close\r\n\r\n"
            + error_body
        )
        try:
            client_writer.write(response.encode("utf-8"))
            await client_writer.drain()
        except Exception:
            pass


async def handle_client(reader, writer):
    """Main callback for asyncio.start_server."""
    try:
        first_line = await asyncio.wait_for(reader.readline(), timeout=30.0)
        if not first_line:
            writer.close()
            return
        first_line_str = first_line.decode("utf-8", errors="replace").strip()
        if not first_line_str:
            writer.close()
            return

        if first_line_str.startswith("CONNECT"):
            await handle_connect(first_line_str, reader, writer)
        else:
            await handle_http_request(first_line_str, reader, writer)
    except (asyncio.TimeoutError, ConnectionResetError, BrokenPipeError):
        pass
    except Exception as err:
        print(f"{R}Client 處理錯誤: {err}{X}")
    finally:
        try:
            writer.close()
        except Exception:
            pass
