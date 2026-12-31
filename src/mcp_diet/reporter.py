"""Terminal, JSON, and offline flat-dark HTML reporters for mcp-diet."""

from __future__ import annotations

import html
import json
from dataclasses import asdict, is_dataclass
from typing import Any

from mcp_diet.types import AuditReport, DiscoveredConfig, SlimResult


def _pad_right(text: str, width: int) -> str:
    return text[:width] if len(text) >= width else text + " " * (width - len(text))


def _pad_left(text: str, width: int) -> str:
    return text if len(text) >= width else " " * (width - len(text)) + text


def _ascii_bar(value: int, max_val: int, width: int = 24) -> str:
    if max_val <= 0:
        return " " * width
    filled = max(0, min(width, round((value / max_val) * width)))
    return "#" * filled + "-" * (width - filled)


def to_json_dict(obj: Any) -> Any:
    """Recursively convert dataclasses and tuples into JSON-serializable dicts/lists."""
    if is_dataclass(obj) and not isinstance(obj, type):
        return asdict(obj)
    if isinstance(obj, (list, tuple)):
        return [to_json_dict(x) for x in obj]
    return obj


def render_terminal_report(report: AuditReport) -> str:
    """Render an AuditReport as a terminal table with ASCII bars."""
    ctx_k = round(report.cost.model.context_window / 1000)
    lines = [
        "",
        f"mcp-diet audit  |  Grade: {report.grade}  |  Model: {report.cost.model.label}",
        "=" * 72,
        (
            f"Servers: {report.total_servers}  |  Tools: {report.total_tools}  |  "
            f"Total: {report.total_tokens:,} tok/turn ({report.context_percent}% of {ctx_k}k ctx)"
        ),
        (
            f"Breakdown: descriptions {report.description_tokens:,} tok  |  "
            f"schemas {report.schema_tokens:,} tok"
        ),
        (
            f"Est. cost ({report.cost.session_turns} turns x {report.cost.monthly_sessions}/mo): "
            f"${report.cost.monthly_uncached_usd:.2f} uncached  |  "
            f"${report.cost.monthly_cached_usd:.2f} cached"
        ),
        (
            f"CLI wrapper est.: {report.cli_savings_estimate.estimated_tokens_min:,}-"
            f"{report.cli_savings_estimate.estimated_tokens_max:,} tok "
            f"({report.cli_savings_estimate.percent_saved_min}-"
            f"{report.cli_savings_estimate.percent_saved_max}% saved, 10-25x)"
        ),
    ]

    if report.overlap and report.overlap.overlap_count > 0:
        pairs_str = ", ".join(report.overlap.overlapping_server_pairs)
        lines.append(
            f"Capability overlap: {report.overlap.overlap_count} pair(s) across {pairs_str} "
            f"(~{report.overlap.estimated_reclaimable_tokens:,} tok reclaimable)"
        )

    if report.max_tokens is not None:
        status = "PASS" if report.total_tokens <= report.max_tokens else "FAIL"
        lines.append(
            f"Budget gate: {status} ({report.total_tokens:,} / {report.max_tokens:,} max tokens)"
        )

    lines.extend(["", "Servers:"])
    max_srv_tok = max([1, *(s.total_tokens for s in report.servers)])
    for srv in report.servers:
        lines.append(
            f"  {_pad_right(srv.server, 18)} {_pad_left(str(srv.tool_count), 3)} tools  "
            f"{_pad_left(f'{srv.total_tokens:,}', 7)} tok  "
            f"[{_ascii_bar(srv.total_tokens, max_srv_tok, 18)}]  {srv.grade}"
        )

    top_tools = sorted(
        (t for s in report.servers for t in s.tools),
        key=lambda t: t.tokens,
        reverse=True,
    )[:8]
    if top_tools:
        lines.extend(["", "Heaviest tools:"])
        max_tool_tok = max(1, top_tools[0].tokens)
        for tool in top_tools:
            label = f"{tool.server}/{tool.name}"
            lines.append(
                f"  {_pad_right(label, 34)} {_pad_left(f'{tool.tokens:,}', 6)} tok  "
                f"[{_ascii_bar(tool.tokens, max_tool_tok, 14)}]"
            )

    if report.findings:
        err_count = sum(1 for f in report.findings if f.severity == "error")
        warn_count = sum(1 for f in report.findings if f.severity == "warning")
        info_count = sum(1 for f in report.findings if f.severity == "info")
        lines.extend(
            ["", f"Findings ({err_count} error, {warn_count} warning, {info_count} info):"]
        )
        for f in report.findings[:12]:
            target = f"{f.server}/{f.tool}" if f.tool else f.server
            lines.append(f"  [{f.severity.upper()}] {f.rule} ({target}): {f.message}")
        if len(report.findings) > 12:
            lines.append(
                f"  ... and {len(report.findings) - 12} more finding(s). Use --json for full output."
            )

    lines.append("")
    return "\n".join(lines)


def render_json_report(report: AuditReport) -> str:
    """Render an AuditReport as formatted JSON."""
    return json.dumps(to_json_dict(report), indent=2, ensure_ascii=False)


def render_slim_summary(result: SlimResult, dry_run: bool) -> str:
    """Render a SlimResult summary for terminal output."""
    mode = " (dry-run)" if dry_run else ""
    lines = [
        "",
        f"mcp-diet slim{mode}",
        "=" * 48,
        f"Before:  {result.before_tokens:,} tokens",
        f"After:   {result.after_tokens:,} tokens",
        f"Saved:   {result.saved_tokens:,} tokens ({result.percent_saved}%)",
        f"Changes: {len(result.changes)}",
    ]
    if result.changes:
        lines.append("")
        top = sorted(result.changes, key=lambda c: c.saved_tokens, reverse=True)[:8]
        for c in top:
            lines.append(f"  - {c.server}/{c.tool} ({c.field}): -{c.saved_tokens} tok")
    lines.append("")
    return "\n".join(lines)


def render_discovery_report(configs: list[DiscoveredConfig]) -> str:
    """Render discovered IDE MCP configs with redacted environment variables."""
    if not configs:
        return "No MCP configuration files discovered in standard IDE locations.\n"

    lines = ["", f"Discovered {len(configs)} MCP config file(s) (secrets redacted):", ""]
    for cfg in configs:
        lines.append(f"  {cfg.ide}: {cfg.path}")
        for srv in cfg.servers:
            if srv.command:
                args_str = " ".join(srv.args or ())
                transport = f"{srv.command} {args_str}".strip()
            else:
                transport = srv.url or "unknown"
            lines.append(f"    - {srv.name}: {transport}")
            if srv.env:
                env_pairs = ", ".join(f"{k}={v}" for k, v in srv.env.items())
                lines.append(f"      env: {env_pairs}")
    lines.append("")
    return "\n".join(lines)


def render_html_report(report: AuditReport) -> str:
    """Generate a self-contained offline flat-dark HTML audit report."""
    esc = html.escape
    max_srv_tok = max([1, *(s.total_tokens for s in report.servers)])

    server_rows = "\n".join(
        f"""<tr>
        <td>{esc(s.server)}</td>
        <td class="num">{s.tool_count}</td>
        <td class="num">{s.total_tokens:,}</td>
        <td><div class="bar-track"><div class="bar-fill" style="width:{round((s.total_tokens / max_srv_tok) * 100)}%"></div></div></td>
        <td class="grade">{esc(s.grade)}</td>
      </tr>"""
        for s in report.servers
    )

    finding_rows = "\n".join(
        f"""<tr>
        <td><span class="badge badge-{esc(f.severity)}">{esc(f.severity.upper())}</span></td>
        <td class="mono">{esc(f.rule)}</td>
        <td class="mono">{esc(f"{f.server}/{f.tool}" if f.tool else f.server)}</td>
        <td>{esc(f.message)}</td>
      </tr>"""
        for f in report.findings[:40]
    ) or '<tr><td colspan="4">No anti-patterns detected.</td></tr>'

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>mcp-diet Audit Report</title>
<style>
  :root {{ color-scheme: dark; }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5; line-height: 1.5; }}
  .wrap {{ max-width: 980px; margin: 0 auto; padding: 32px 20px 64px; }}
  header {{ display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #27272a; padding-bottom: 16px; margin-bottom: 24px; }}
  h1 {{ font-size: 20px; margin: 0; letter-spacing: -0.02em; }}
  .meta {{ color: #a1a1aa; font-size: 13px; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 28px; }}
  .card {{ background: #111114; border: 1px solid #27272a; border-radius: 8px; padding: 14px 16px; }}
  .label {{ color: #a1a1aa; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; }}
  .val {{ font-size: 24px; font-weight: 600; margin-top: 4px; font-variant-numeric: tabular-nums; }}
  h2 {{ font-size: 15px; margin: 28px 0 10px; color: #e4e4e7; }}
  table {{ width: 100%; border-collapse: collapse; background: #111114; border: 1px solid #27272a; border-radius: 8px; overflow: hidden; font-size: 13px; }}
  th, td {{ text-align: left; padding: 10px 12px; border-bottom: 1px solid #27272a; }}
  th {{ color: #a1a1aa; font-weight: 500; font-size: 12px; }}
  tr:last-child td {{ border-bottom: none; }}
  .num {{ text-align: right; font-variant-numeric: tabular-nums; }}
  .mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }}
  .bar-track {{ width: 140px; height: 8px; background: #27272a; border-radius: 4px; overflow: hidden; }}
  .bar-fill {{ height: 100%; background: #f4f4f5; }}
  .grade {{ font-weight: 700; text-align: center; }}
  .badge {{ display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; border: 1px solid #27272a; }}
  .badge-error {{ color: #f87171; border-color: #7f1d1d; background: #1c1012; }}
  .badge-warning {{ color: #fbbf24; border-color: #78350f; background: #1c1710; }}
  .badge-info {{ color: #a1a1aa; border-color: #27272a; background: #18181b; }}
  footer {{ margin-top: 32px; color: #71717a; font-size: 12px; border-top: 1px solid #27272a; padding-top: 12px; }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>mcp-diet Audit Report</h1>
    <div class="meta">{esc(report.cost.model.label)} &middot; {esc(report.generated_at)}</div>
  </header>
  <div class="grid">
    <div class="card"><div class="label">Diet Grade</div><div class="val">{esc(report.grade)}</div></div>
    <div class="card"><div class="label">Total Tokens / Turn</div><div class="val">{report.total_tokens:,}</div></div>
    <div class="card"><div class="label">Context Window Tax</div><div class="val">{report.context_percent}%</div></div>
    <div class="card"><div class="label">Monthly Est. (Cached)</div><div class="val">${report.cost.monthly_cached_usd:.2f}</div></div>
  </div>
  <h2>Servers ({report.total_servers})</h2>
  <table>
    <thead><tr><th>Server</th><th class="num">Tools</th><th class="num">Tokens</th><th>Relative Weight</th><th>Grade</th></tr></thead>
    <tbody>{server_rows}</tbody>
  </table>
  <h2>Findings ({len(report.findings)})</h2>
  <table>
    <thead><tr><th>Severity</th><th>Rule</th><th>Target</th><th>Message</th></tr></thead>
    <tbody>{finding_rows}</tbody>
  </table>
  <footer>Generated offline by mcp-diet &middot; Zero runtime dependencies &middot; Zero telemetry</footer>
</div>
</body>
</html>
"""
