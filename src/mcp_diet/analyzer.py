"""MCP manifest analyzer: 8 anti-pattern rules, Diet Grade (A+-F), and cost modeling."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from mcp_diet.overlap import detect_overlap
from mcp_diet.pricing import DEFAULT_MODEL_ID, calculate_cost
from mcp_diet.tokenizer import estimate_text_tokens, estimate_tool_tokens
from mcp_diet.types import (
    AuditReport,
    CliSavingsEstimate,
    DietGrade,
    Finding,
    JsonSchema,
    McpManifest,
    ServerAudit,
    ToolAudit,
)

ANALYZER_THRESHOLDS: dict[str, int] = {
    "oversized_description_tokens": 100,
    "verbose_param_doc_tokens": 35,
    "deep_nested_depth": 4,
    "huge_enum_count": 15,
    "server_budget_tokens": 2500,
    "cli_candidate_min_tools": 8,
    "cli_candidate_tool_tokens": 300,
}


def _measure_schema_metrics(schema: JsonSchema | None, depth: int = 1) -> dict[str, Any]:
    if not isinstance(schema, dict):
        return {
            "max_depth": 0,
            "param_count": 0,
            "enum_values_count": 0,
            "verbose_params": [],
            "huge_enums": [],
            "unconstrained": True,
        }

    max_depth = depth
    param_count = 0
    enum_val = schema.get("enum")
    enum_values_count = len(enum_val) if isinstance(enum_val, list) else 0
    verbose_params: list[tuple[str, int]] = []
    huge_enums: list[tuple[str, int]] = []

    if isinstance(enum_val, list) and len(enum_val) >= ANALYZER_THRESHOLDS["huge_enum_count"]:
        huge_enums.append(("root", len(enum_val)))

    props = schema.get("properties")
    if isinstance(props, dict):
        for prop_name, prop_schema in props.items():
            param_count += 1
            if not isinstance(prop_schema, dict):
                continue

            prop_desc = prop_schema.get("description")
            if isinstance(prop_desc, str):
                doc_tokens = estimate_text_tokens(prop_desc)
                if doc_tokens >= ANALYZER_THRESHOLDS["verbose_param_doc_tokens"]:
                    verbose_params.append((prop_name, doc_tokens))

            prop_enum = prop_schema.get("enum")
            if (
                isinstance(prop_enum, list)
                and len(prop_enum) >= ANALYZER_THRESHOLDS["huge_enum_count"]
            ):
                huge_enums.append((prop_name, len(prop_enum)))

            sub = _measure_schema_metrics(prop_schema, depth + 1)
            if sub["max_depth"] > max_depth:
                max_depth = sub["max_depth"]
            enum_values_count += sub["enum_values_count"]
            verbose_params.extend(
                (f"{prop_name}.{name}", tok) for name, tok in sub["verbose_params"]
            )
            huge_enums.extend(
                (f"{prop_name}.{name}", cnt)
                for name, cnt in sub["huge_enums"]
                if name != "root"
            )

    items = schema.get("items")
    if isinstance(items, dict):
        sub = _measure_schema_metrics(items, depth + 1)
        if sub["max_depth"] > max_depth:
            max_depth = sub["max_depth"]
        enum_values_count += sub["enum_values_count"]
        verbose_params.extend(sub["verbose_params"])
        huge_enums.extend(sub["huge_enums"])
    elif isinstance(items, list):
        for item in items:
            if isinstance(item, dict):
                sub = _measure_schema_metrics(item, depth + 1)
                if sub["max_depth"] > max_depth:
                    max_depth = sub["max_depth"]
                enum_values_count += sub["enum_values_count"]
                verbose_params.extend(sub["verbose_params"])
                huge_enums.extend(sub["huge_enums"])

    for key in ("oneOf", "anyOf", "allOf"):
        composite = schema.get(key)
        if not isinstance(composite, list):
            continue
        for branch in composite:
            if isinstance(branch, dict):
                sub = _measure_schema_metrics(branch, depth + 1)
                if sub["max_depth"] > max_depth:
                    max_depth = sub["max_depth"]
                enum_values_count += sub["enum_values_count"]
                verbose_params.extend(sub["verbose_params"])
                huge_enums.extend(sub["huge_enums"])

    has_properties = isinstance(props, dict) and len(props) > 0
    has_combinators = any(
        isinstance(schema.get(k), list) and len(schema[k]) > 0 for k in ("oneOf", "anyOf", "allOf")
    )
    add_props = schema.get("additionalProperties")
    unconstrained = (
        schema.get("type") == "object"
        and not has_properties
        and not has_combinators
        and (add_props is True or add_props is None)
    )

    return {
        "max_depth": max_depth,
        "param_count": param_count,
        "enum_values_count": enum_values_count,
        "verbose_params": verbose_params,
        "huge_enums": huge_enums,
        "unconstrained": unconstrained,
    }


def compute_diet_grade(total_tokens: int, errors: int, warnings: int) -> DietGrade:
    """Compute a Diet Grade from A+ (lean) to F (severely bloated)."""
    penalty = (total_tokens // 1200) * 10 + errors * 8 + warnings * 3
    score = max(0, 100 - penalty)
    if score >= 92:
        return "A+"
    if score >= 82:
        return "A"
    if score >= 70:
        return "B"
    if score >= 55:
        return "C"
    if score >= 38:
        return "D"
    return "F"


def analyze_manifest(
    manifest: McpManifest,
    *,
    model: str = DEFAULT_MODEL_ID,
    max_tokens: int | None = None,
    session_turns: int | None = None,
    monthly_sessions: int | None = None,
) -> AuditReport:
    """Analyze an MCP manifest for token usage, 8 anti-patterns, grade, overlap, and cost."""
    all_findings: list[Finding] = []
    server_audits: list[ServerAudit] = []
    global_tool_names: dict[str, list[str]] = {}

    total_tools = 0
    total_tokens = 0
    total_description_tokens = 0
    total_schema_tokens = 0

    for server_entry in manifest.servers:
        server_findings: list[Finding] = []
        tool_audits: list[ToolAudit] = []
        server_tokens = 0
        server_desc_tokens = 0
        server_schema_tokens = 0

        for tool in server_entry.tools:
            total_tools += 1
            tool_name = str(tool.get("name", ""))
            global_tool_names.setdefault(tool_name, []).append(server_entry.server)

            tok = estimate_tool_tokens(tool)
            input_schema = tool.get("inputSchema")
            metrics = _measure_schema_metrics(
                input_schema if isinstance(input_schema, dict) else None
            )
            tool_findings: list[Finding] = []

            # 1. OVERSIZED_DESCRIPTION
            if tok["description_tokens"] >= ANALYZER_THRESHOLDS["oversized_description_tokens"]:
                tool_findings.append(
                    Finding(
                        rule="OVERSIZED_DESCRIPTION",
                        severity="error" if tok["description_tokens"] >= 200 else "warning",
                        server=server_entry.server,
                        tool=tool_name,
                        message=(
                            f"Tool description uses {tok['description_tokens']} tokens "
                            f"(threshold: {ANALYZER_THRESHOLDS['oversized_description_tokens']})."
                        ),
                        tokens=tok["description_tokens"],
                        suggestion="Run `mcp-diet slim` to strip boilerplate, examples, and prose fluff.",
                    )
                )

            # 2. VERBOSE_PARAM_DOCS
            verbose_params: list[tuple[str, int]] = metrics["verbose_params"]
            if verbose_params:
                worst_name, worst_tok = max(verbose_params, key=lambda p: p[1])
                sum_tok = sum(t for _, t in verbose_params)
                tool_findings.append(
                    Finding(
                        rule="VERBOSE_PARAM_DOCS",
                        severity="warning",
                        server=server_entry.server,
                        tool=tool_name,
                        message=(
                            f"{len(verbose_params)} parameter description(s) are verbose "
                            f'(largest: "{worst_name}" at {worst_tok} tok).'
                        ),
                        tokens=sum_tok,
                        suggestion="Shorten parameter descriptions to concise imperative hints (<35 tok).",
                    )
                )

            # 3. DEEP_NESTED_SCHEMA
            if metrics["max_depth"] >= ANALYZER_THRESHOLDS["deep_nested_depth"]:
                tool_findings.append(
                    Finding(
                        rule="DEEP_NESTED_SCHEMA",
                        severity="error" if metrics["max_depth"] >= 6 else "warning",
                        server=server_entry.server,
                        tool=tool_name,
                        message=(
                            f"inputSchema nests {metrics['max_depth']} levels deep "
                            f"(threshold: {ANALYZER_THRESHOLDS['deep_nested_depth']})."
                        ),
                        tokens=tok["schema_tokens"],
                        suggestion="Flatten nested objects or move complex payloads behind a CLI command.",
                    )
                )

            # 4. HUGE_ENUM_LIST
            huge_enums: list[tuple[str, int]] = metrics["huge_enums"]
            if huge_enums:
                worst_enum_name, worst_count = max(huge_enums, key=lambda e: e[1])
                tool_findings.append(
                    Finding(
                        rule="HUGE_ENUM_LIST",
                        severity="error" if worst_count >= 30 else "warning",
                        server=server_entry.server,
                        tool=tool_name,
                        message=(
                            f'Enum "{worst_enum_name}" lists {worst_count} values inline '
                            f"(threshold: {ANALYZER_THRESHOLDS['huge_enum_count']})."
                        ),
                        tokens=tok["schema_tokens"],
                        suggestion='Replace huge enums with `type: "string"` + server-side validation or CLI `--help`.',
                    )
                )

            # 5. UNCONSTRAINED_SCHEMA
            if metrics["unconstrained"] and input_schema is not None:
                tool_findings.append(
                    Finding(
                        rule="UNCONSTRAINED_SCHEMA",
                        severity="info",
                        server=server_entry.server,
                        tool=tool_name,
                        message="Schema is an unconstrained object with no `properties` defined.",
                        tokens=tok["schema_tokens"],
                        suggestion="Define explicit properties or document expected keys concisely.",
                    )
                )

            cli_candidate = (
                tok["total"] >= ANALYZER_THRESHOLDS["cli_candidate_tool_tokens"]
                or len(server_entry.tools) >= ANALYZER_THRESHOLDS["cli_candidate_min_tools"]
            )

            server_tokens += tok["total"]
            server_desc_tokens += tok["description_tokens"]
            server_schema_tokens += tok["schema_tokens"]

            tool_audits.append(
                ToolAudit(
                    server=server_entry.server,
                    name=tool_name,
                    tokens=tok["total"],
                    name_tokens=tok["name_tokens"],
                    description_tokens=tok["description_tokens"],
                    schema_tokens=tok["schema_tokens"],
                    max_depth=metrics["max_depth"],
                    param_count=metrics["param_count"],
                    enum_values_count=metrics["enum_values_count"],
                    cli_candidate=cli_candidate,
                    findings=tuple(tool_findings),
                )
            )
            server_findings.extend(tool_findings)

        # 6. SERVER_BUDGET_EXCEEDED
        if server_tokens >= ANALYZER_THRESHOLDS["server_budget_tokens"]:
            server_findings.append(
                Finding(
                    rule="SERVER_BUDGET_EXCEEDED",
                    severity=(
                        "error"
                        if server_tokens >= ANALYZER_THRESHOLDS["server_budget_tokens"] * 2
                        else "warning"
                    ),
                    server=server_entry.server,
                    message=(
                        f'Server "{server_entry.server}" consumes {server_tokens:,} tokens/turn '
                        f"(budget: {ANALYZER_THRESHOLDS['server_budget_tokens']:,})."
                    ),
                    tokens=server_tokens,
                    suggestion="Disable unused tools, slim schemas, or wrap this server with `mcp-diet to-cli`.",
                )
            )

        # 8. CLI_CANDIDATE
        if (
            len(server_entry.tools) >= ANALYZER_THRESHOLDS["cli_candidate_min_tools"]
            or server_tokens >= ANALYZER_THRESHOLDS["server_budget_tokens"]
        ):
            server_findings.append(
                Finding(
                    rule="CLI_CANDIDATE",
                    severity="info",
                    server=server_entry.server,
                    message=(
                        f"Server exposes {len(server_entry.tools)} tools ({server_tokens:,} tok/turn) "
                        "— strong candidate for a compact CLI wrapper (~10-25x savings)."
                    ),
                    tokens=server_tokens,
                    suggestion=f"Run `mcp-diet to-cli --server {server_entry.server}` to generate a <150-token skill stub.",
                )
            )

        err_count = sum(1 for f in server_findings if f.severity == "error")
        warn_count = sum(1 for f in server_findings if f.severity == "warning")

        server_audits.append(
            ServerAudit(
                server=server_entry.server,
                tool_count=len(server_entry.tools),
                total_tokens=server_tokens,
                description_tokens=server_desc_tokens,
                schema_tokens=server_schema_tokens,
                grade=compute_diet_grade(server_tokens, err_count, warn_count),
                findings=tuple(server_findings),
                tools=tuple(sorted(tool_audits, key=lambda t: t.tokens, reverse=True)),
            )
        )

        total_tokens += server_tokens
        total_description_tokens += server_desc_tokens
        total_schema_tokens += server_schema_tokens
        all_findings.extend(server_findings)

    # 7. DUPLICATE_TOOL_NAMES
    for tool_name, servers in global_tool_names.items():
        if len(servers) > 1:
            unique = list(dict.fromkeys(servers))
            all_findings.append(
                Finding(
                    rule="DUPLICATE_TOOL_NAMES",
                    severity="error",
                    server=", ".join(unique),
                    tool=tool_name,
                    message=(
                        f'Duplicate tool name "{tool_name}" registered {len(servers)} times '
                        f"({', '.join(servers)})."
                    ),
                    tokens=0,
                    suggestion="Namespace tool names per server or remove duplicate registrations.",
                )
            )

    cost = calculate_cost(
        total_tokens,
        model,
        session_turns=session_turns,
        monthly_sessions=monthly_sessions,
    )

    overall_errors = sum(1 for f in all_findings if f.severity == "error")
    overall_warnings = sum(1 for f in all_findings if f.severity == "warning")

    est_min = min(total_tokens, max(80, round(total_tokens / 25)))
    est_max = min(total_tokens, max(120, round(total_tokens / 10)))
    pct_min = round(((total_tokens - est_max) / total_tokens) * 100, 1) if total_tokens > 0 else 0.0
    pct_max = round(((total_tokens - est_min) / total_tokens) * 100, 1) if total_tokens > 0 else 0.0

    overlap = detect_overlap(manifest) if len(manifest.servers) >= 2 else None

    return AuditReport(
        generated_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        model=cost.model.id,
        max_tokens=max_tokens,
        total_servers=len(manifest.servers),
        total_tools=total_tools,
        total_tokens=total_tokens,
        description_tokens=total_description_tokens,
        schema_tokens=total_schema_tokens,
        grade=compute_diet_grade(total_tokens, overall_errors, overall_warnings),
        context_percent=cost.context_percent,
        cli_savings_estimate=CliSavingsEstimate(
            factor_min=10,
            factor_max=25,
            estimated_tokens_min=est_min,
            estimated_tokens_max=est_max,
            percent_saved_min=pct_min,
            percent_saved_max=pct_max,
        ),
        cost=cost,
        findings=tuple(all_findings),
        servers=tuple(sorted(server_audits, key=lambda s: s.total_tokens, reverse=True)),
        overlap=overlap,
    )
