import json
import sys
from pathlib import Path

import pytest

from mcp_diet.inspector import (
    JsonRpcStreamParser,
    encode_json_rpc,
    inspect_discovered_servers,
    inspect_live_stdio_server,
    load_manifest_from_file,
    parse_manifest,
)
from mcp_diet.types import McpServerConfig

MOCK_SERVER_NEWLINE = """
import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    if msg.get("method") == "initialize":
        resp = {"jsonrpc": "2.0", "id": msg["id"], "result": {"protocolVersion": "2024-11-05", "capabilities": {}}}
        sys.stdout.write(json.dumps(resp) + "\\n")
        sys.stdout.flush()
    elif msg.get("method") == "tools/list":
        resp = {
            "jsonrpc": "2.0",
            "id": msg["id"],
            "result": {
                "tools": [
                    {
                        "name": "ping_tool",
                        "description": "Ping the mock server.",
                        "inputSchema": {"type": "object", "properties": {"host": {"type": "string"}}},
                    }
                ]
            },
        }
        sys.stdout.write(json.dumps(resp) + "\\n")
        sys.stdout.flush()
"""

MOCK_SERVER_CONTENT_LENGTH = """
import json, sys

def read_msg():
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        if line in (b"\\r\\n", b"\\n"):
            break
        key, _, val = line.decode("utf-8").partition(":")
        headers[key.strip().lower()] = val.strip()
    length = int(headers.get("content-length", "0"))
    body = sys.stdin.buffer.read(length)
    return json.loads(body.decode("utf-8"))

def write_msg(obj):
    data = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(f"Content-Length: {len(data)}\\r\\n\\r\\n".encode("ascii") + data)
    sys.stdout.buffer.flush()

while True:
    msg = read_msg()
    if msg is None:
        break
    if msg.get("method") == "initialize":
        write_msg({"jsonrpc": "2.0", "id": msg["id"], "result": {"protocolVersion": "2024-11-05", "capabilities": {}}})
    elif msg.get("method") == "tools/list":
        write_msg({
            "jsonrpc": "2.0",
            "id": msg["id"],
            "result": {
                "tools": [
                    {"name": "cl_tool", "description": "Content-length framed tool.", "inputSchema": {"type": "object"}}
                ]
            },
        })
"""

MOCK_SERVER_RPC_ERROR = """
import json, sys
for line in sys.stdin:
    if line.strip():
        msg = json.loads(line)
        resp = {"jsonrpc": "2.0", "id": msg.get("id", 1), "error": {"code": -32601, "message": "Method denied"}}
        sys.stdout.write(json.dumps(resp) + "\\n")
        sys.stdout.flush()
        break
"""

MOCK_SERVER_HANG = """
import time
time.sleep(10)
"""


def test_parse_manifest_multi_server_shape() -> None:
    m = parse_manifest({"servers": [{"server": "gh", "tools": [{"name": "a"}]}]})
    assert len(m.servers) == 1
    assert m.servers[0].server == "gh"


def test_parse_manifest_json_rpc_envelope() -> None:
    m = parse_manifest({"result": {"tools": [{"name": "a"}]}}, "srv")
    assert m.servers[0].server == "srv"
    assert m.servers[0].tools[0]["name"] == "a"


def test_parse_manifest_direct_tools_object() -> None:
    m = parse_manifest({"server": "pg", "tools": [{"name": "query"}]})
    assert m.servers[0].server == "pg"


def test_parse_manifest_plain_array() -> None:
    m = parse_manifest([{"name": "one"}, {"name": "two"}], "arr")
    assert m.servers[0].server == "arr"
    assert len(m.servers[0].tools) == 2


def test_parse_manifest_server_map_shape() -> None:
    m = parse_manifest({"github": [{"name": "a"}], "slack": {"tools": [{"name": "b"}]}})
    assert {s.server for s in m.servers} == {"github", "slack"}


def test_parse_manifest_rejects_unrecognized() -> None:
    with pytest.raises(ValueError, match="Unrecognized"):
        parse_manifest({"hello": "world"})
    with pytest.raises(ValueError, match="Invalid"):
        parse_manifest("not-an-object")


def test_load_manifest_from_file(tmp_path: Path) -> None:
    p = tmp_path / "sample.json"
    p.write_text(json.dumps([{"name": "t1"}]), encoding="utf-8")
    m = load_manifest_from_file(p)
    assert m.servers[0].server == "sample"
    assert m.servers[0].source == str(p)


def test_encode_json_rpc_framings() -> None:
    nl = encode_json_rpc({"jsonrpc": "2.0", "id": 1}, "newline")
    assert nl.endswith(b"\n")
    cl = encode_json_rpc({"jsonrpc": "2.0", "id": 1}, "content-length")
    assert cl.startswith(b"Content-Length: ")
    assert b"\r\n\r\n" in cl


def test_stream_parser_handles_chunked_content_length_and_newline() -> None:
    parser = JsonRpcStreamParser()
    msg1 = encode_json_rpc({"id": 1, "ok": True}, "content-length")
    msg2 = encode_json_rpc({"id": 2, "ok": True}, "newline")
    combined = msg1 + msg2
    out = []
    for i in range(0, len(combined), 7):
        out.extend(parser.push(combined[i : i + 7]))
    assert [m["id"] for m in out] == [1, 2]


def test_inspect_live_stdio_newline_framing(tmp_path: Path) -> None:
    script = tmp_path / "mock_nl.py"
    script.write_text(MOCK_SERVER_NEWLINE, encoding="utf-8")
    srv = inspect_live_stdio_server(
        sys.executable, [str(script)], framing="newline", server_name="mock-nl"
    )
    assert srv.server == "mock-nl"
    assert [t["name"] for t in srv.tools] == ["ping_tool"]


def test_inspect_live_stdio_content_length_framing(tmp_path: Path) -> None:
    script = tmp_path / "mock_cl.py"
    script.write_text(MOCK_SERVER_CONTENT_LENGTH, encoding="utf-8")
    srv = inspect_live_stdio_server(
        sys.executable, [str(script)], framing="content-length", server_name="mock-cl"
    )
    assert srv.server == "mock-cl"
    assert [t["name"] for t in srv.tools] == ["cl_tool"]


def test_inspect_live_stdio_rpc_error(tmp_path: Path) -> None:
    script = tmp_path / "mock_err.py"
    script.write_text(MOCK_SERVER_RPC_ERROR, encoding="utf-8")
    with pytest.raises(RuntimeError, match="Method denied"):
        inspect_live_stdio_server(sys.executable, [str(script)], server_name="mock-err")


def test_inspect_live_stdio_timeout_and_cleanup(tmp_path: Path) -> None:
    script = tmp_path / "mock_hang.py"
    script.write_text(MOCK_SERVER_HANG, encoding="utf-8")
    with pytest.raises(TimeoutError, match="timed out"):
        inspect_live_stdio_server(
            sys.executable, [str(script)], timeout_ms=250, server_name="mock-hang"
        )


def test_inspect_discovered_servers_skips_http(tmp_path: Path) -> None:
    script = tmp_path / "mock_nl.py"
    script.write_text(MOCK_SERVER_NEWLINE, encoding="utf-8")
    configs = [
        McpServerConfig(name="http-only", url="https://x.test/mcp", source_path="x", ide="IDE"),
        McpServerConfig(
            name="stdio-ok",
            command=sys.executable,
            args=(str(script),),
            source_path="x",
            ide="IDE",
        ),
    ]
    manifest, errors = inspect_discovered_servers(configs)
    assert len(manifest.servers) == 1
    assert manifest.servers[0].server == "stdio-ok"
    assert len(errors) == 1
    assert "Skipped" in errors[0]["error"]
