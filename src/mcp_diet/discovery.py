"""Cross-IDE MCP configuration discovery with automatic secret redaction."""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any

from mcp_diet.types import DiscoveredConfig, McpServerConfig

REDACTED_VALUE = "***REDACTED***"

_SENSITIVE_KEY_PATTERN = re.compile(
    r"(key|token|secret|password|passphrase|credential|auth|bearer|private|cookie|session|webhook|dsn|connection_string)",
    re.IGNORECASE,
)

_SENSITIVE_VALUE_PATTERN = re.compile(
    r"^(gh[pousr]_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9_\-]{10,}|xox[baprs]-[A-Za-z0-9\-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_\-]{20,}|Bearer\s+\S+)"
)

_URL_CREDS_PATTERN = re.compile(r"^[a-z]+://[^:\s]+:[^@\s]+@", re.IGNORECASE)


def redact_env(env: dict[str, Any] | None) -> dict[str, str] | None:
    """Redact sensitive environment variable values before returning or logging configs."""
    if not isinstance(env, dict):
        return None
    out: dict[str, str] = {}
    for key, value in env.items():
        str_val = value if isinstance(value, str) else ("" if value is None else str(value))
        if (
            _SENSITIVE_KEY_PATTERN.search(key)
            or _SENSITIVE_VALUE_PATTERN.match(str_val)
            or _URL_CREDS_PATTERN.match(str_val)
        ):
            out[key] = REDACTED_VALUE
        else:
            out[key] = str_val
    return out


def get_candidate_config_paths(
    cwd: str | Path | None = None,
    home: str | Path | None = None,
) -> list[tuple[str, Path]]:
    """Return standard MCP config file paths across popular AI coding IDEs."""
    cwd_path = Path(cwd) if cwd is not None else Path.cwd()
    home_path = Path(home) if home is not None else Path.home()

    candidates: list[tuple[str, Path]] = [
        ("Project (.mcp.json)", cwd_path / ".mcp.json"),
        ("Project (mcp.json)", cwd_path / "mcp.json"),
        ("Cursor (Project)", cwd_path / ".cursor" / "mcp.json"),
        ("VS Code (Project)", cwd_path / ".vscode" / "mcp.json"),
        ("Cursor (Global)", home_path / ".cursor" / "mcp.json"),
        ("Windsurf (Global)", home_path / ".codeium" / "windsurf" / "mcp_config.json"),
        ("Windsurf (Home)", home_path / ".windsurf" / "mcp_config.json"),
        ("Gemini / Antigravity", home_path / ".gemini" / "antigravity" / "mcp_config.json"),
        ("Claude Code (Global)", home_path / ".claude" / "mcp.json"),
    ]

    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA") or str(home_path / "AppData" / "Roaming")
        candidates.append(
            ("Claude Desktop", Path(appdata) / "Claude" / "claude_desktop_config.json")
        )
    elif sys.platform == "darwin":
        candidates.append(
            (
                "Claude Desktop",
                home_path / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json",
            )
        )
    else:
        candidates.append(
            ("Claude Desktop", home_path / ".config" / "Claude" / "claude_desktop_config.json")
        )

    return candidates


def parse_config_content(raw: Any, ide: str, source_path: str) -> list[McpServerConfig]:
    """Parse an MCP config JSON object supporting both `mcpServers` and `servers`."""
    if not isinstance(raw, dict):
        return []
    mapping = raw.get("mcpServers") or raw.get("servers")
    if not isinstance(mapping, dict):
        return []

    servers: list[McpServerConfig] = []
    for name, value in mapping.items():
        if not isinstance(value, dict):
            continue
        command = value.get("command") if isinstance(value.get("command"), str) else None
        raw_args = value.get("args")
        args = tuple(str(a) for a in raw_args) if isinstance(raw_args, list) else None
        url = value.get("url") if isinstance(value.get("url"), str) else None
        srv_type = value.get("type") if isinstance(value.get("type"), str) else None
        raw_env = value.get("env")
        env = redact_env(raw_env) if isinstance(raw_env, dict) else None
        servers.append(
            McpServerConfig(
                name=str(name),
                command=command,
                args=args,
                url=url,
                type=srv_type,
                env=env,
                source_path=source_path,
                ide=ide,
            )
        )
    return servers


def discover_mcp_configs(
    *,
    cwd: str | Path | None = None,
    home: str | Path | None = None,
    extra_paths: list[str | Path] | None = None,
) -> list[DiscoveredConfig]:
    """Scan candidate IDE config paths and return discovered configs with redacted secrets."""
    candidates = get_candidate_config_paths(cwd, home)
    if extra_paths:
        for extra in extra_paths:
            candidates.append(("Custom", Path(extra).resolve()))

    seen: set[Path] = set()
    discovered: list[DiscoveredConfig] = []

    for ide, path in candidates:
        normalized = path.resolve()
        if normalized in seen:
            continue
        seen.add(normalized)

        if not normalized.is_file():
            continue

        try:
            content = normalized.read_text(encoding="utf-8")
            parsed = json.loads(content)
            servers = parse_config_content(parsed, ide, str(normalized))
            if servers:
                discovered.append(
                    DiscoveredConfig(ide=ide, path=str(normalized), servers=tuple(servers))
                )
        except (OSError, json.JSONDecodeError):
            continue

    return discovered
