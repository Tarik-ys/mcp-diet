from mcp_diet.bench import render_bench_markdown, render_bench_terminal, run_benchmark
from mcp_diet.types import McpManifest, McpServerTools


def _sample_manifest() -> McpManifest:
    return McpManifest(
        servers=[
            McpServerTools(
                server="github",
                tools=[
                    {
                        "name": f"repo_tool_{i}",
                        "description": (
                            "This tool allows you to perform a GitHub repository operation. "
                            "Documentation: https://docs.github.com"
                        ),
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "owner": {"type": "string", "description": "Repo owner."},
                                "repo": {"type": "string", "description": "Repo name."},
                            },
                            "required": ["owner", "repo"],
                        },
                    }
                    for i in range(6)
                ],
            )
        ]
    )


def test_run_benchmark_returns_positive_savings() -> None:
    report = run_benchmark(_sample_manifest(), iterations=3, source="sample.json")
    assert report.iterations == 3
    assert report.source == "sample.json"
    assert report.before_tokens > 0
    assert report.after_slim_tokens < report.before_tokens
    assert report.cli_wrapper_tokens < report.before_tokens
    assert report.cli_reduction_factor > 1.0


def test_run_benchmark_records_latency_stats() -> None:
    report = run_benchmark(_sample_manifest(), iterations=4)
    for stage in (report.latency_ms.audit, report.latency_ms.slim, report.latency_ms.to_cli):
        assert stage.min >= 0
        assert stage.avg >= stage.min
        assert stage.max >= stage.avg


def test_run_benchmark_clamps_iterations() -> None:
    report = run_benchmark(_sample_manifest(), iterations=0)
    assert report.iterations == 1


def test_run_benchmark_tracks_monthly_cost_savings() -> None:
    report = run_benchmark(_sample_manifest(), iterations=2, model="claude-opus-4")
    assert report.model == "claude-opus-4"
    assert report.monthly_cost.slim_monthly_savings_cached_usd >= 0
    assert report.monthly_cost.cli_monthly_savings_cached_usd > 0


def test_run_benchmark_handles_empty_manifest() -> None:
    report = run_benchmark(McpManifest(servers=[]), iterations=2)
    assert report.before_tokens == 0
    assert report.cli_percent_saved == 0.0
    assert report.cli_reduction_factor == 1.0


def test_render_bench_terminal_includes_all_stages() -> None:
    text = render_bench_terminal(run_benchmark(_sample_manifest(), iterations=2))
    assert "mcp-diet bench" in text
    assert "audit:" in text
    assert "slim:" in text
    assert "to-cli:" in text


def test_render_bench_markdown_includes_tables() -> None:
    md = render_bench_markdown(run_benchmark(_sample_manifest(), iterations=2))
    assert "## mcp-diet Benchmark" in md
    assert "| Mode | Tokens / Turn |" in md
    assert "| Stage | Avg (ms) |" in md


def test_bench_model_selection() -> None:
    report = run_benchmark(_sample_manifest(), iterations=1, model="gpt-4o")
    assert report.model_label == "GPT-4o"


def test_bench_counts_servers_and_tools() -> None:
    report = run_benchmark(_sample_manifest(), iterations=1)
    assert report.total_servers == 1
    assert report.total_tools == 6


def test_bench_cli_wrapper_smaller_than_slim() -> None:
    report = run_benchmark(_sample_manifest(), iterations=2)
    assert report.cli_wrapper_tokens < report.after_slim_tokens
