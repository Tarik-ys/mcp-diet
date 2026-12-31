"""Deterministic, idempotent description & JSON Schema slimmer."""

from __future__ import annotations

import json
import re
from typing import Any

from mcp_diet.tokenizer import estimate_text_tokens, estimate_tool_tokens
from mcp_diet.types import JsonSchema, McpManifest, McpServerTools, McpTool, SlimChange, SlimResult

_BOILERPLATE_PREFIXES = (
    re.compile(r"^this tool allows (?:you|the user|the agent) to\s+", re.IGNORECASE),
    re.compile(r"^use this tool to\s+", re.IGNORECASE),
    re.compile(r"^this endpoint\s+", re.IGNORECASE),
    re.compile(r"^call this (?:tool|function) when you (?:want|need) to\s+", re.IGNORECASE),
    re.compile(r"^helper (?:tool|function) (?:that|to)\s+", re.IGNORECASE),
    re.compile(r"^please note that\s+", re.IGNORECASE),
    re.compile(r"^note:\s+", re.IGNORECASE),
)

_EXAMPLE_SECTION_RE = re.compile(
    r"(?:\n+|\s+)(?:examples?|sample usage|for example|e\.g\.|usage notes?|remarks?|see also|documentation|more info|important notes?)\s*:[\s\S]*$",
    re.IGNORECASE,
)
_CODE_FENCE_RE = re.compile(r"```[\s\S]*?```")
_MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)\]\(https?://[^)]+\)")
_BARE_URL_RE = re.compile(r"\s*https?://\S+")
_REDUNDANT_PHRASES_RE = re.compile(
    r"\b(?:please\s+|simply\s+|easily\s+|currently\s+|in order to\s+|make sure to\s+|be sure to\s+|if applicable,?\s*)",
    re.IGNORECASE,
)
_NEWLINES_RE = re.compile(r"\r?\n+")
_MULTI_SPACE_RE = re.compile(r"\s{2,}")
_SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+([.,;:!?])")
_TRAILING_DANGLING_RE = re.compile(r"[:;,\-]+$")
_FIRST_SENTENCE_RE = re.compile(r"^([^.!?]+[.!?])")
_SENTENCE_START_RE = re.compile(r"([.!?]\s+)([a-z])")


def slim_description(text: str, max_chars: int = 160) -> str:
    """Deterministically and idempotently compact a prose description."""
    if not text:
        return ""

    out = _CODE_FENCE_RE.sub(" ", text)
    out = _EXAMPLE_SECTION_RE.sub("", out)
    out = _MARKDOWN_LINK_RE.sub(r"\1", out)
    out = _BARE_URL_RE.sub("", out)
    out = _NEWLINES_RE.sub(" ", out)
    out = _MULTI_SPACE_RE.sub(" ", out).strip()

    for prefix in _BOILERPLATE_PREFIXES:
        out = prefix.sub("", out)

    out = _REDUNDANT_PHRASES_RE.sub("", out)
    out = _MULTI_SPACE_RE.sub(" ", out)
    out = _SPACE_BEFORE_PUNCT_RE.sub(r"\1", out).strip()
    out = _TRAILING_DANGLING_RE.sub("", out).strip()

    if len(out) > max_chars:
        match = _FIRST_SENTENCE_RE.match(out)
        if match and 24 <= len(match.group(1)) <= max_chars:
            out = match.group(1).strip()
        else:
            cut = out[: max_chars - 1]
            last_space = cut.rfind(" ")
            base = cut[:last_space] if last_space > max_chars * 0.6 else cut
            out = re.sub(r"[.,;:!\-]+$", "", base).strip() + "."

    if out:
        out = out[0].upper() + out[1:]
        out = _SENTENCE_START_RE.sub(lambda m: m.group(1) + m.group(2).upper(), out)

    return out


def _slim_schema_node(
    schema: JsonSchema,
    server: str,
    tool: str,
    path: str,
    changes: list[SlimChange],
) -> JsonSchema:
    cloned: JsonSchema = {}

    for key, value in schema.items():
        if key in ("examples", "$comment"):
            before = estimate_text_tokens(json.dumps(value, ensure_ascii=False))
            if before > 0:
                changes.append(
                    SlimChange(
                        server=server,
                        tool=tool,
                        field=f"{path}.{key}",
                        before_tokens=before,
                        after_tokens=0,
                        saved_tokens=before,
                    )
                )
            continue

        if key == "title" and isinstance(value, str) and path != "inputSchema":
            before = estimate_text_tokens(value)
            if before > 0:
                changes.append(
                    SlimChange(
                        server=server,
                        tool=tool,
                        field=f"{path}.title",
                        before_tokens=before,
                        after_tokens=0,
                        saved_tokens=before,
                    )
                )
            continue

        if key == "description" and isinstance(value, str):
            before = estimate_text_tokens(value)
            slimmed = slim_description(value, 110)
            after = estimate_text_tokens(slimmed)
            if slimmed != value and after < before:
                changes.append(
                    SlimChange(
                        server=server,
                        tool=tool,
                        field=f"{path}.description",
                        before_tokens=before,
                        after_tokens=after,
                        saved_tokens=before - after,
                    )
                )
                cloned[key] = slimmed
            else:
                cloned[key] = value
            continue

        if key == "properties" and isinstance(value, dict):
            next_props: dict[str, Any] = {}
            for prop_name, prop_schema in value.items():
                if isinstance(prop_schema, dict):
                    next_props[prop_name] = _slim_schema_node(
                        prop_schema, server, tool, f"{path}.{prop_name}", changes
                    )
                else:
                    next_props[prop_name] = prop_schema
            cloned["properties"] = next_props
            continue

        if key == "items" and isinstance(value, (dict, list)):
            if isinstance(value, list):
                cloned["items"] = [
                    _slim_schema_node(item, server, tool, f"{path}[{idx}]", changes)
                    if isinstance(item, dict)
                    else item
                    for idx, item in enumerate(value)
                ]
            else:
                cloned["items"] = _slim_schema_node(value, server, tool, f"{path}[]", changes)
            continue

        if key in ("oneOf", "anyOf", "allOf") and isinstance(value, list):
            cloned[key] = [
                _slim_schema_node(branch, server, tool, f"{path}.{key}[{idx}]", changes)
                if isinstance(branch, dict)
                else branch
                for idx, branch in enumerate(value)
            ]
            continue

        cloned[key] = value

    return cloned


def _slim_tool(tool: McpTool, server: str, changes: list[SlimChange]) -> McpTool:
    nxt: McpTool = dict(tool)
    tool_name = str(tool.get("name", ""))

    desc = tool.get("description")
    if isinstance(desc, str):
        before = estimate_text_tokens(desc)
        slimmed = slim_description(desc, 160)
        after = estimate_text_tokens(slimmed)
        if slimmed != desc and after < before:
            changes.append(
                SlimChange(
                    server=server,
                    tool=tool_name,
                    field="description",
                    before_tokens=before,
                    after_tokens=after,
                    saved_tokens=before - after,
                )
            )
            nxt["description"] = slimmed

    input_schema = tool.get("inputSchema")
    if isinstance(input_schema, dict):
        nxt["inputSchema"] = _slim_schema_node(
            input_schema, server, tool_name, "inputSchema", changes
        )

    return nxt


def slim_manifest(manifest: McpManifest) -> SlimResult:
    """Slim an MCP manifest deterministically while preserving schema semantics verbatim."""
    changes: list[SlimChange] = []
    before_tokens = 0
    after_tokens = 0
    slimmed_servers: list[McpServerTools] = []

    for server_entry in manifest.servers:
        slimmed_tools: list[McpTool] = []
        for tool in server_entry.tools:
            before_tokens += estimate_tool_tokens(tool)["total"]
            out = _slim_tool(tool, server_entry.server, changes)
            after_tokens += estimate_tool_tokens(out)["total"]
            slimmed_tools.append(out)
        slimmed_servers.append(
            McpServerTools(
                server=server_entry.server,
                tools=slimmed_tools,
                source=server_entry.source,
            )
        )

    saved_tokens = max(0, before_tokens - after_tokens)
    percent_saved = round((saved_tokens / before_tokens) * 100, 1) if before_tokens > 0 else 0.0

    return SlimResult(
        manifest=McpManifest(servers=slimmed_servers),
        before_tokens=before_tokens,
        after_tokens=after_tokens,
        saved_tokens=saved_tokens,
        percent_saved=percent_saved,
        changes=tuple(changes),
    )
