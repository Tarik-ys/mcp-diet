"""Before/after MCP manifest diff, cost delta, PR Markdown, and regression gate."""

from __future__ import annotations

import json

from mcp_diet.analyzer import analyze_manifest
from mcp_diet.pricing import DEFAULT_MODEL_ID
from mcp_diet.tokenizer import estimate_tool_tokens
from mcp_diet.types import DiffReport, DiffSummary, Finding, McpManifest, ToolDiffEntry


def _tool_key(server: str, name: str) -> str:
    return f"{server}/{name}"


def _finding_key(f: Finding) -> str:
    return f"{f.rule}|{f.severity}|{f.server}|{f.tool or ''}"


def _format_signed(n: int) -> str:
    return f"+{n:,}" if n > 0 else f"{n:,}"


def _format_signed_usd(n: float) -> str:
    fixed = f"{abs(n):.2f}"
    if n > 0:
        return f"+${fixed}"
    if n < 0:
        return f"-${fixed}"
    return "$0.00"


def diff_manifests(
    before: McpManifest,
    after: McpManifest,
    *,
    model: str = DEFAULT_MODEL_ID,
    fail_on_regression: int | None = None,
    session_turns: int | None = None,
    monthly_sessions: int | None = None,
) -> DiffReport:
    """Compute a complete before/after diff between two MCP manifests."""
    before_report = analyze_manifest(
        before, model=model, session_turns=session_turns, monthly_sessions=monthly_sessions
    )
    after_report = analyze_manifest(
        after, model=model, session_turns=session_turns, monthly_sessions=monthly_sessions
    )

    before_map: dict[str, tuple[str, str, int, str]] = {}
    after_map: dict[str, tuple[str, str, int, str]] = {}

    for srv in before.servers:
        for tool in srv.tools:
            name = str(tool.get("name", ""))
            before_map[_tool_key(srv.server, name)] = (
                srv.server,
                name,
                estimate_tool_tokens(tool)["total"],
                json.dumps(tool, sort_keys=True, ensure_ascii=False),
            )

    for srv in after.servers:
        for tool in srv.tools:
            name = str(tool.get("name", ""))
            after_map[_tool_key(srv.server, name)] = (
                srv.server,
                name,
                estimate_tool_tokens(tool)["total"],
                json.dumps(tool, sort_keys=True, ensure_ascii=False),
            )

    added: list[ToolDiffEntry] = []
    removed: list[ToolDiffEntry] = []
    changed: list[ToolDiffEntry] = []
    unchanged_count = 0

    for key, (srv_name, tool_name, b_tok, b_raw) in before_map.items():
        if key not in after_map:
            removed.append(
                ToolDiffEntry(
                    server=srv_name,
                    tool=tool_name,
                    status="removed",
                    before_tokens=b_tok,
                    after_tokens=0,
                    delta_tokens=-b_tok,
                )
            )
        else:
            _, _, a_tok, a_raw = after_map[key]
            if a_raw != b_raw or a_tok != b_tok:
                changed.append(
                    ToolDiffEntry(
                        server=srv_name,
                        tool=tool_name,
                        status="changed",
                        before_tokens=b_tok,
                        after_tokens=a_tok,
                        delta_tokens=a_tok - b_tok,
                    )
                )
            else:
                unchanged_count += 1

    for key, (srv_name, tool_name, a_tok, _) in after_map.items():
        if key not in before_map:
            added.append(
                ToolDiffEntry(
                    server=srv_name,
                    tool=tool_name,
                    status="added",
                    before_tokens=0,
                    after_tokens=a_tok,
                    delta_tokens=a_tok,
                )
            )

    added.sort(key=lambda e: -e.delta_tokens)
    removed.sort(key=lambda e: e.delta_tokens)
    changed.sort(key=lambda e: -abs(e.delta_tokens))

    before_findings = {_finding_key(f): f for f in before_report.findings}
    after_findings = {_finding_key(f): f for f in after_report.findings}

    new_findings = [f for k, f in after_findings.items() if k not in before_findings]
    resolved_findings = [f for k, f in before_findings.items() if k not in after_findings]

    delta_tokens = after_report.total_tokens - before_report.total_tokens
    if before_report.total_tokens > 0:
        delta_percent = round((delta_tokens / before_report.total_tokens) * 100, 1)
    elif after_report.total_tokens > 0:
        delta_percent = 100.0
    else:
        delta_percent = 0.0

    monthly_uncached_delta = round(
        after_report.cost.monthly_uncached_usd - before_report.cost.monthly_uncached_usd, 2
    )
    monthly_cached_delta = round(
        after_report.cost.monthly_cached_usd - before_report.cost.monthly_cached_usd, 2
    )
    regression_failed = fail_on_regression is not None and delta_tokens > fail_on_regression

    return DiffReport(
        model=after_report.cost.model.id,
        model_label=after_report.cost.model.label,
        before=DiffSummary(
            servers=before_report.total_servers,
            tools=before_report.total_tools,
            tokens=before_report.total_tokens,
            grade=before_report.grade,
            monthly_uncached_usd=before_report.cost.monthly_uncached_usd,
            monthly_cached_usd=before_report.cost.monthly_cached_usd,
        ),
        after=DiffSummary(
            servers=after_report.total_servers,
            tools=after_report.total_tools,
            tokens=after_report.total_tokens,
            grade=after_report.grade,
            monthly_uncached_usd=after_report.cost.monthly_uncached_usd,
            monthly_cached_usd=after_report.cost.monthly_cached_usd,
        ),
        delta_tokens=delta_tokens,
        delta_percent=delta_percent,
        monthly_uncached_delta=monthly_uncached_delta,
        monthly_cached_delta=monthly_cached_delta,
        added=tuple(added),
        removed=tuple(removed),
        changed=tuple(changed),
        unchanged_count=unchanged_count,
        new_findings=tuple(new_findings),
        resolved_findings=tuple(resolved_findings),
        fail_on_regression=fail_on_regression,
        regression_failed=regression_failed,
    )


def render_diff_terminal(report: DiffReport) -> str:
    """Render a DiffReport for terminal display."""
    plus_pct = "+" if report.delta_percent > 0 else ""
    lines = [
        "",
        f"mcp-diet diff  |  Model: {report.model_label}",
        "=" * 72,
        (
            f"Tokens/turn: {report.before.tokens:,} -> {report.after.tokens:,} "
            f"({_format_signed(report.delta_tokens)} tok, {plus_pct}{report.delta_percent}%)"
        ),
        (
            f"Grade: {report.before.grade} -> {report.after.grade}  |  "
            f"Tools: {report.before.tools} -> {report.after.tools}  |  "
            f"Unchanged: {report.unchanged_count}"
        ),
        (
            f"Monthly cost delta: {_format_signed_usd(report.monthly_uncached_delta)} uncached  |  "
            f"{_format_signed_usd(report.monthly_cached_delta)} cached"
        ),
    ]

    if report.fail_on_regression is not None:
        status = "FAIL" if report.regression_failed else "PASS"
        lines.append(
            f"Regression gate: {status} (delta {_format_signed(report.delta_tokens)} "
            f"/ max +{report.fail_on_regression} tok)"
        )

    all_changes = [*report.added, *report.removed, *report.changed]
    if all_changes:
        lines.append("")
        lines.append(
            f"Tool changes (+{len(report.added)} added, -{len(report.removed)} removed, "
            f"~{len(report.changed)} changed):"
        )
        for entry in all_changes[:20]:
            marker = "+" if entry.status == "added" else "-" if entry.status == "removed" else "~"
            lines.append(
                f"  [{marker}] {entry.server}/{entry.tool}: "
                f"{entry.before_tokens} -> {entry.after_tokens} tok "
                f"({_format_signed(entry.delta_tokens)})"
            )
        if len(all_changes) > 20:
            lines.append(f"  ... and {len(all_changes) - 20} more change(s).")
    else:
        lines.append("")
        lines.append("No tool differences detected.")

    if report.new_findings or report.resolved_findings:
        lines.append("")
        lines.append(
            f"Findings delta: +{len(report.new_findings)} new, "
            f"-{len(report.resolved_findings)} resolved"
        )
        for f in report.new_findings[:6]:
            target = f"{f.server}/{f.tool}" if f.tool else f.server
            lines.append(f"  [NEW] {f.rule} ({target})")
        for f in report.resolved_findings[:6]:
            target = f"{f.server}/{f.tool}" if f.tool else f.server
            lines.append(f"  [RESOLVED] {f.rule} ({target})")

    lines.append("")
    return "\n".join(lines)


def render_diff_markdown(report: DiffReport) -> str:
    """Render a DiffReport as PR-ready GitHub Flavored Markdown."""
    if report.regression_failed:
        status_badge = "**FAIL** (regression exceeded)"
    elif report.delta_tokens <= 0:
        status_badge = "**PASS** (reduced or unchanged)"
    else:
        status_badge = "**PASS** (within budget)"

    plus_pct = "+" if report.delta_percent > 0 else ""
    lines = [
        "## mcp-diet Manifest Diff",
        "",
        "| Metric | Before | After | Delta |",
        "| --- | ---: | ---: | ---: |",
        (
            f"| Tokens / turn | {report.before.tokens:,} | {report.after.tokens:,} | "
            f"{_format_signed(report.delta_tokens)} ({plus_pct}{report.delta_percent}%) |"
        ),
        f"| Diet Grade | {report.before.grade} | {report.after.grade} | — |",
        (
            f"| Tools | {report.before.tools} | {report.after.tools} | "
            f"{_format_signed(report.after.tools - report.before.tools)} |"
        ),
        (
            f"| Monthly Cost (Uncached) | ${report.before.monthly_uncached_usd:.2f} | "
            f"${report.after.monthly_uncached_usd:.2f} | "
            f"{_format_signed_usd(report.monthly_uncached_delta)} |"
        ),
        (
            f"| Monthly Cost (Cached) | ${report.before.monthly_cached_usd:.2f} | "
            f"${report.after.monthly_cached_usd:.2f} | "
            f"{_format_signed_usd(report.monthly_cached_delta)} |"
        ),
        "",
        f"**Model:** {report.model_label} · **Status:** {status_badge}",
    ]

    if report.fail_on_regression is not None:
        lines.append(
            f"**Regression Gate:** `--fail-on-regression {report.fail_on_regression}` "
            f"(net {_format_signed(report.delta_tokens)} tok)"
        )

    all_changes = [*report.added, *report.removed, *report.changed]
    if all_changes:
        lines.extend(
            [
                "",
                "### Tool Changes",
                "",
                "| Status | Tool | Before | After | Delta |",
                "| :---: | --- | ---: | ---: | ---: |",
            ]
        )
        for entry in all_changes:
            lines.append(
                f"| `{entry.status}` | `{entry.server}/{entry.tool}` | "
                f"{entry.before_tokens} | {entry.after_tokens} | "
                f"{_format_signed(entry.delta_tokens)} |"
            )

    if report.new_findings or report.resolved_findings:
        lines.extend(
            [
                "",
                f"### Anti-Pattern Findings (+{len(report.new_findings)} new / "
                f"-{len(report.resolved_findings)} resolved)",
                "",
            ]
        )
        for f in report.new_findings:
            target = f"`{f.server}/{f.tool}`" if f.tool else f"`{f.server}`"
            lines.append(f"- **New** `{f.rule}` ({target}): {f.message}")
        for f in report.resolved_findings:
            target = f"`{f.server}/{f.tool}`" if f.tool else f"`{f.server}`"
            lines.append(f"- **Resolved** `{f.rule}` ({target})")

    lines.append("")
    return "\n".join(lines)
