"""Reproducible latency and token/cost savings benchmark runner."""

from __future__ import annotations

import time
from datetime import UTC, datetime

from mcp_diet.analyzer import analyze_manifest
from mcp_diet.cli_generator import generate_cli_wrapper
from mcp_diet.pricing import DEFAULT_MODEL_ID, calculate_cost
from mcp_diet.slimmer import slim_manifest
from mcp_diet.types import (
    BenchLatency,
    BenchLatencyStats,
    BenchMonthlyCost,
    BenchReport,
    McpManifest,
)


def _stats(values: list[float]) -> BenchLatencyStats:
    if not values:
        return BenchLatencyStats(avg=0.0, min=0.0, max=0.0)
    return BenchLatencyStats(
        avg=round(sum(values) / len(values), 3),
        min=round(min(values), 3),
        max=round(max(values), 3),
    )


def run_benchmark(
    manifest: McpManifest,
    *,
    iterations: int = 5,
    model: str = DEFAULT_MODEL_ID,
    source: str = "manifest",
) -> BenchReport:
    """Benchmark audit, slim, and CLI-wrapper generation latency and savings."""
    iters = max(1, min(1000, int(iterations)))

    audit_times: list[float] = []
    slim_times: list[float] = []
    cli_times: list[float] = []

    audit_result = analyze_manifest(manifest, model=model)
    slim_result = slim_manifest(manifest)
    cli_outputs = [generate_cli_wrapper(s) for s in manifest.servers]

    for _ in range(iters):
        t0 = time.perf_counter()
        audit_result = analyze_manifest(manifest, model=model)
        audit_times.append((time.perf_counter() - t0) * 1000.0)

        t1 = time.perf_counter()
        slim_result = slim_manifest(manifest)
        slim_times.append((time.perf_counter() - t1) * 1000.0)

        t2 = time.perf_counter()
        cli_outputs = [generate_cli_wrapper(s) for s in manifest.servers]
        cli_times.append((time.perf_counter() - t2) * 1000.0)

    cli_total_tokens = sum(g.skill_tokens for g in cli_outputs)
    cli_saved_tokens = max(0, audit_result.total_tokens - cli_total_tokens)
    cli_percent_saved = (
        round((cli_saved_tokens / audit_result.total_tokens) * 100, 1)
        if audit_result.total_tokens > 0
        else 0.0
    )
    cli_reduction_factor = (
        round(audit_result.total_tokens / cli_total_tokens, 1) if cli_total_tokens > 0 else 1.0
    )

    slimmed_cost = calculate_cost(slim_result.after_tokens, model)
    cli_cost = calculate_cost(cli_total_tokens, model)

    return BenchReport(
        generated_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        source=source,
        iterations=iters,
        model=audit_result.cost.model.id,
        model_label=audit_result.cost.model.label,
        total_servers=audit_result.total_servers,
        total_tools=audit_result.total_tools,
        before_tokens=audit_result.total_tokens,
        after_slim_tokens=slim_result.after_tokens,
        slim_saved_tokens=slim_result.saved_tokens,
        slim_percent_saved=slim_result.percent_saved,
        cli_wrapper_tokens=cli_total_tokens,
        cli_saved_tokens=cli_saved_tokens,
        cli_percent_saved=cli_percent_saved,
        cli_reduction_factor=cli_reduction_factor,
        monthly_cost=BenchMonthlyCost(
            before_uncached_usd=audit_result.cost.monthly_uncached_usd,
            before_cached_usd=audit_result.cost.monthly_cached_usd,
            after_slim_uncached_usd=slimmed_cost.monthly_uncached_usd,
            after_slim_cached_usd=slimmed_cost.monthly_cached_usd,
            after_cli_uncached_usd=cli_cost.monthly_uncached_usd,
            after_cli_cached_usd=cli_cost.monthly_cached_usd,
            slim_monthly_savings_cached_usd=round(
                audit_result.cost.monthly_cached_usd - slimmed_cost.monthly_cached_usd, 2
            ),
            cli_monthly_savings_cached_usd=round(
                audit_result.cost.monthly_cached_usd - cli_cost.monthly_cached_usd, 2
            ),
        ),
        latency_ms=BenchLatency(
            audit=_stats(audit_times),
            slim=_stats(slim_times),
            to_cli=_stats(cli_times),
        ),
    )


def render_bench_terminal(report: BenchReport) -> str:
    """Render a BenchReport for terminal output."""
    lines = [
        "",
        f"mcp-diet bench  |  {report.iterations} iterations  |  Model: {report.model_label}",
        "=" * 72,
        f"Source: {report.source}  |  Servers: {report.total_servers}  |  Tools: {report.total_tools}",
        "",
        "Token reduction:",
        (
            f"  Raw manifest:   {report.before_tokens:,} tok/turn "
            f"(${report.monthly_cost.before_cached_usd:.2f}/mo cached)"
        ),
        (
            f"  After slim:     {report.after_slim_tokens:,} tok/turn "
            f"(-{report.slim_percent_saved}%, "
            f"save ${report.monthly_cost.slim_monthly_savings_cached_usd:.2f}/mo cached)"
        ),
        (
            f"  CLI wrapper:    {report.cli_wrapper_tokens:,} tok/turn "
            f"(-{report.cli_percent_saved}%, {report.cli_reduction_factor}x smaller, "
            f"save ${report.monthly_cost.cli_monthly_savings_cached_usd:.2f}/mo cached)"
        ),
        "",
        "Latency (ms):",
        (
            f"  audit:          avg {report.latency_ms.audit.avg} ms  "
            f"(min {report.latency_ms.audit.min}, max {report.latency_ms.audit.max})"
        ),
        (
            f"  slim:           avg {report.latency_ms.slim.avg} ms  "
            f"(min {report.latency_ms.slim.min}, max {report.latency_ms.slim.max})"
        ),
        (
            f"  to-cli:         avg {report.latency_ms.to_cli.avg} ms  "
            f"(min {report.latency_ms.to_cli.min}, max {report.latency_ms.to_cli.max})"
        ),
        "",
    ]
    return "\n".join(lines)


def render_bench_markdown(report: BenchReport) -> str:
    """Render a BenchReport as GitHub Flavored Markdown."""
    return "\n".join(
        [
            "## mcp-diet Benchmark",
            "",
            (
                f"- **Source:** `{report.source}` "
                f"({report.total_servers} servers, {report.total_tools} tools)"
            ),
            f"- **Iterations:** {report.iterations} · **Model:** {report.model_label}",
            "",
            "| Mode | Tokens / Turn | Savings | Monthly (Uncached) | Monthly (Cached) |",
            "| --- | ---: | ---: | ---: | ---: |",
            (
                f"| Raw manifest | {report.before_tokens:,} | — | "
                f"${report.monthly_cost.before_uncached_usd:.2f} | "
                f"${report.monthly_cost.before_cached_usd:.2f} |"
            ),
            (
                f"| Slimmed | {report.after_slim_tokens:,} | -{report.slim_percent_saved}% | "
                f"${report.monthly_cost.after_slim_uncached_usd:.2f} | "
                f"${report.monthly_cost.after_slim_cached_usd:.2f} |"
            ),
            (
                f"| CLI wrapper ({report.cli_reduction_factor}x) | "
                f"{report.cli_wrapper_tokens:,} | -{report.cli_percent_saved}% | "
                f"${report.monthly_cost.after_cli_uncached_usd:.2f} | "
                f"${report.monthly_cost.after_cli_cached_usd:.2f} |"
            ),
            "",
            "| Stage | Avg (ms) | Min (ms) | Max (ms) |",
            "| --- | ---: | ---: | ---: |",
            (
                f"| `audit` | {report.latency_ms.audit.avg} | "
                f"{report.latency_ms.audit.min} | {report.latency_ms.audit.max} |"
            ),
            (
                f"| `slim` | {report.latency_ms.slim.avg} | "
                f"{report.latency_ms.slim.min} | {report.latency_ms.slim.max} |"
            ),
            (
                f"| `to-cli` | {report.latency_ms.to_cli.avg} | "
                f"{report.latency_ms.to_cli.min} | {report.latency_ms.to_cli.max} |"
            ),
            "",
        ]
    )
