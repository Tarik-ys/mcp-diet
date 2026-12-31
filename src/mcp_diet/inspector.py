"""Static manifest parsing and live stdio JSON-RPC 2.0 MCP server introspection."""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Literal

from mcp_diet.types import McpManifest, McpServerConfig, McpServerTools, McpTool

StdioFraming = Literal["auto", "newline", "content-length"]

_CONTENT_LENGTH_HEADER_RE = re.compile(rb"^Content-Length:\s*(\d+)", re.IGNORECASE)
_CONTENT_LENGTH_EXTRACT_RE = re.compile(r"Content-Length:\s*(\d+)", re.IGNORECASE)


def _is_tool_like(value: Any) -> bool:
    return isinstance(value, dict) and isinstance(value.get("name"), str)


def parse_manifest(raw: Any, fallback_server_name: str = "default") -> McpManifest:
    """Parse static MCP tool definitions from any common JSON shape."""
    if isinstance(raw, list):
        return McpManifest(
            servers=[McpServerTools(server=fallback_server_name, tools=[t for t in raw if _is_tool_like(t)])]
        )

    if not isinstance(raw, dict):
        raise ValueError("Invalid MCP tools input: expected JSON object or array.")

    # Shape 1: { servers: [...] }
    if isinstance(raw.get("servers"), list):
        servers: list[McpServerTools] = []
        for entry in raw["servers"]:
            if not isinstance(entry, dict):
                continue
            server_name = (
                entry["server"]
                if isinstance(entry.get("server"), str)
                else entry["name"]
                if isinstance(entry.get("name"), str)
                else fallback_server_name
            )
            raw_tools = entry.get("tools")
            tools = [t for t in raw_tools if _is_tool_like(t)] if isinstance(raw_tools, list) else []
            servers.append(McpServerTools(server=server_name, tools=tools))
        return McpManifest(servers=servers)

    # Shape 2: JSON-RPC envelope { result: { tools: [...] } }
    result = raw.get("result")
    if isinstance(result, dict) and isinstance(result.get("tools"), list):
        tools = [t for t in result["tools"] if _is_tool_like(t)]
        return McpManifest(servers=[McpServerTools(server=fallback_server_name, tools=tools)])

    # Shape 3: { tools: [...] }
    if isinstance(raw.get("tools"), list):
        server_name = (
            raw["server"]
            if isinstance(raw.get("server"), str)
            else raw["name"]
            if isinstance(raw.get("name"), str)
            else fallback_server_name
        )
        tools = [t for t in raw["tools"] if _is_tool_like(t)]
        return McpManifest(servers=[McpServerTools(server=server_name, tools=tools)])

    # Shape 5: Record<serverName, { tools: [...] } | McpTool[]>
    map_servers: list[McpServerTools] = []
    for key, value in raw.items():
        if isinstance(value, list) and all(_is_tool_like(t) for t in value):
            map_servers.append(McpServerTools(server=str(key), tools=value))
        elif isinstance(value, dict) and isinstance(value.get("tools"), list):
            tools = [t for t in value["tools"] if _is_tool_like(t)]
            map_servers.append(McpServerTools(server=str(key), tools=tools))

    if map_servers:
        return McpManifest(servers=map_servers)

    raise ValueError(
        "Unrecognized MCP tools JSON format. Expected { tools: [...] }, "
        "{ result: { tools: [...] } }, { servers: [...] }, or McpTool[]."
    )


def load_manifest_from_file(file_path: str | Path) -> McpManifest:
    """Load a static MCP manifest from a JSON file path."""
    path = Path(file_path)
    raw_text = path.read_text(encoding="utf-8")
    parsed = json.loads(raw_text)
    fallback_name = re.sub(r"\.json$", "", path.name, flags=re.IGNORECASE) or "default"
    manifest = parse_manifest(parsed, fallback_name)
    return McpManifest(
        servers=[
            McpServerTools(server=s.server, tools=s.tools, source=str(path))
            for s in manifest.servers
        ]
    )


def encode_json_rpc(
    payload: dict[str, Any],
    framing: Literal["newline", "content-length"] = "newline",
) -> bytes:
    """Encode a JSON-RPC 2.0 message using newline or Content-Length framing."""
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if framing == "content-length":
        header = f"Content-Length: {len(body)}\r\n\r\n".encode("ascii")
        return header + body
    return body + b"\n"


class JsonRpcStreamParser:
    """Stateful parser accepting both Content-Length and newline-delimited JSON."""

    def __init__(self) -> None:
        self._buffer = bytearray()

    def push(self, chunk: bytes) -> list[dict[str, Any]]:
        self._buffer.extend(chunk)
        messages: list[dict[str, Any]] = []

        while self._buffer:
            head = bytes(self._buffer[:64])
            if _CONTENT_LENGTH_HEADER_RE.match(head):
                crlf_idx = self._buffer.find(b"\r\n\r\n")
                lf_idx = self._buffer.find(b"\n\n")
                if crlf_idx != -1 and (lf_idx == -1 or crlf_idx < lf_idx):
                    sep_idx, sep_len = crlf_idx, 4
                elif lf_idx != -1:
                    sep_idx, sep_len = lf_idx, 2
                else:
                    break

                header_text = self._buffer[:sep_idx].decode("utf-8", errors="replace")
                match = _CONTENT_LENGTH_EXTRACT_RE.search(header_text)
                if not match:
                    del self._buffer[: sep_idx + sep_len]
                    continue

                content_length = int(match.group(1))
                total_length = sep_idx + sep_len + content_length
                if len(self._buffer) < total_length:
                    break

                body_bytes = bytes(self._buffer[sep_idx + sep_len : total_length])
                del self._buffer[:total_length]
                parsed = self._try_parse_json(body_bytes.decode("utf-8", errors="replace"))
                if parsed is not None:
                    messages.append(parsed)
                continue

            nl_idx = self._buffer.find(b"\n")
            if nl_idx == -1:
                break

            line = self._buffer[:nl_idx].decode("utf-8", errors="replace").strip()
            del self._buffer[: nl_idx + 1]
            if not line:
                continue

            parsed = self._try_parse_json(line)
            if parsed is not None:
                messages.append(parsed)

        return messages

    @staticmethod
    def _try_parse_json(text: str) -> dict[str, Any] | None:
        try:
            value = json.loads(text)
            return value if isinstance(value, dict) else None
        except json.JSONDecodeError:
            return None


def _terminate_process(proc: subprocess.Popen[bytes]) -> None:
    if proc.stdin and not proc.stdin.closed:
        try:
            proc.stdin.close()
        except OSError:
            pass
    if proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=0.5)
        except (OSError, subprocess.TimeoutExpired):
            try:
                proc.kill()
                proc.wait(timeout=0.5)
            except (OSError, subprocess.TimeoutExpired):
                pass
    for stream in (proc.stdout, proc.stderr):
        if stream and not stream.closed:
            try:
                stream.close()
            except OSError:
                pass


def inspect_live_stdio_server(
    command: str,
    args: list[str] | tuple[str, ...] | None = None,
    *,
    env: dict[str, str] | None = None,
    timeout_ms: int = 8000,
    framing: StdioFraming = "auto",
    server_name: str | None = None,
) -> McpServerTools:
    """Introspect a live stdio MCP server over JSON-RPC 2.0.

    Performs `initialize` -> `notifications/initialized` -> `tools/list`.
    Supports both newline-delimited and `Content-Length` framed stdio,
    with bounded timeout and deterministic process cleanup.
    """
    wire_framing: Literal["newline", "content-length"] = (
        "content-length" if framing == "content-length" else "newline"
    )
    resolved_name = server_name or Path(command).name
    full_env = {**os.environ, **(env or {})}

    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    try:
        proc = subprocess.Popen(
            [command, *(args or ())],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=full_env,
            creationflags=creationflags,
        )
    except OSError as exc:
        raise RuntimeError(f'Failed to spawn MCP server "{resolved_name}": {exc}') from exc

    stderr_chunks: list[bytes] = []
    stderr_len = 0

    def _drain_stderr() -> None:
        nonlocal stderr_len
        assert proc.stderr is not None
        while True:
            try:
                data = proc.stderr.read1(1024) if hasattr(proc.stderr, "read1") else proc.stderr.read(1024)
            except (OSError, ValueError):
                break
            if not data:
                break
            if stderr_len < 2048:
                stderr_chunks.append(data)
                stderr_len += len(data)

    stderr_thread = threading.Thread(target=_drain_stderr, daemon=True)
    stderr_thread.start()

    done_event = threading.Event()
    result_holder: dict[str, Any] = {}

    def _send(msg: dict[str, Any]) -> None:
        assert proc.stdin is not None
        proc.stdin.write(encode_json_rpc(msg, wire_framing))
        proc.stdin.flush()

    def _reader() -> None:
        assert proc.stdout is not None
        parser = JsonRpcStreamParser()
        initialized_sent = False
        tools_list_sent = False

        try:
            while not done_event.is_set():
                chunk = proc.stdout.read1(4096) if hasattr(proc.stdout, "read1") else proc.stdout.read(4096)
                if not chunk:
                    break
                for msg in parser.push(chunk):
                    if "error" in msg and msg["error"]:
                        err = msg["error"]
                        err_msg = err.get("message") if isinstance(err, dict) else json.dumps(err)
                        result_holder["error"] = RuntimeError(
                            f'MCP server "{resolved_name}" RPC error: {err_msg}'
                        )
                        done_event.set()
                        return

                    if msg.get("id") == 1 and not tools_list_sent:
                        if not initialized_sent:
                            initialized_sent = True
                            _send({"jsonrpc": "2.0", "method": "notifications/initialized"})
                        tools_list_sent = True
                        _send({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})
                        continue

                    if msg.get("id") == 2:
                        res = msg.get("result")
                        raw_tools = res.get("tools") if isinstance(res, dict) else None
                        tools: list[McpTool] = (
                            [t for t in raw_tools if _is_tool_like(t)]
                            if isinstance(raw_tools, list)
                            else []
                        )
                        result_holder["tools"] = tools
                        done_event.set()
                        return
        except (OSError, ValueError) as exc:
            if not done_event.is_set():
                result_holder["error"] = exc
        finally:
            done_event.set()

    reader_thread = threading.Thread(target=_reader, daemon=True)
    reader_thread.start()

    try:
        _send(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": {"name": "mcp-diet", "version": "1.0.0"},
                },
            }
        )
    except OSError as exc:
        _terminate_process(proc)
        raise RuntimeError(f'Failed to write to MCP server "{resolved_name}": {exc}') from exc

    deadline = timeout_ms / 1000.0
    start = time.monotonic()
    finished = done_event.wait(timeout=deadline)
    _terminate_process(proc)
    reader_thread.join(timeout=0.5)
    stderr_thread.join(timeout=0.5)

    stderr_text = b"".join(stderr_chunks).decode("utf-8", errors="replace").strip()
    stderr_suffix = f" stderr: {stderr_text[:200]}" if stderr_text else ""

    if not finished or (time.monotonic() - start >= deadline and "tools" not in result_holder and "error" not in result_holder):
        raise TimeoutError(
            f'MCP server "{resolved_name}" timed out after {timeout_ms}ms during '
            f"JSON-RPC introspection.{stderr_suffix}"
        )

    if "error" in result_holder:
        raise result_holder["error"]

    if "tools" not in result_holder:
        code = proc.returncode if proc.returncode is not None else "unknown"
        raise RuntimeError(
            f'MCP server "{resolved_name}" exited with code {code} before returning '
            f"tools/list.{stderr_suffix}"
        )

    return McpServerTools(
        server=resolved_name,
        tools=result_holder["tools"],
        source=f"stdio:{command}",
    )


def inspect_discovered_servers(
    configs: list[McpServerConfig] | tuple[McpServerConfig, ...],
    timeout_ms: int = 8000,
) -> tuple[McpManifest, list[dict[str, str]]]:
    """Introspect all stdio-capable discovered server configs."""
    servers: list[McpServerTools] = []
    errors: list[dict[str, str]] = []

    for cfg in configs:
        if not cfg.command:
            errors.append({"server": cfg.name, "error": "Skipped (no stdio command configured)."})
            continue
        try:
            inspected = inspect_live_stdio_server(
                cfg.command,
                cfg.args,
                timeout_ms=timeout_ms,
                server_name=cfg.name,
            )
            servers.append(inspected)
        except Exception as exc:  # noqa: BLE001
            errors.append({"server": cfg.name, "error": str(exc)})

    return McpManifest(servers=servers), errors
