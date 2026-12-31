import json
from pathlib import Path

from mcp_diet.analyzer import analyze_manifest
from mcp_diet.cli import CLI_VERSION, DEMO_MANIFEST, run_cli
from mcp_diet.reporter import (
    render_discovery_report,
    render_html_report,
    render_json_report,
    render_slim_summary,
    render_terminal_report,
)
from mcp_diet.slimmer import slim_manifest
from mcp_diet.types import DiscoveredConfig, McpServerConfig

EXAMPLES_DIR = Path(__file__).resolve().parent.parent / "examples"
BLOATED_V1 = str(EXAMPLES_DIR / "bloated-mcp-tools.json")
BLOATED_V2 = str(EXAMPLES_DIR / "bloated-mcp-tools-v2.json")


def test_render_terminal_report_has_bars_and_grade() -> None:
    report = analyze_manifest(DEMO_MANIFEST, max_tokens=5000)
    out = render_terminal_report(report)
    assert "mcp-diet audit" in out
    assert "Grade:" in out
    assert "Budget gate: PASS" in out
    assert "#" in out


def test_render_json_report_round_trips() -> None:
    report = analyze_manifest(DEMO_MANIFEST)
    parsed = json.loads(render_json_report(report))
    assert parsed["total_servers"] == 2
    assert parsed["total_tools"] == 3


def test_render_html_report_is_self_contained_dark() -> None:
    report = analyze_manifest(DEMO_MANIFEST)
    html = render_html_report(report)
    assert "<!DOCTYPE html>" in html
    assert "#09090b" in html
    assert "mcp-diet Audit Report" in html


def test_render_slim_summary() -> None:
    res = slim_manifest(DEMO_MANIFEST)
    out = render_slim_summary(res, dry_run=True)
    assert "(dry-run)" in out
    assert "Saved:" in out


def test_render_discovery_report_empty_and_populated() -> None:
    assert "No MCP configuration files discovered" in render_discovery_report([])
    cfg = DiscoveredConfig(
        ide="Test IDE",
        path="/tmp/.mcp.json",
        servers=(
            McpServerConfig(
                name="gh",
                command="python",
                args=("-m", "srv"),
                env={"TOKEN": "***REDACTED***"},
                source_path="/tmp/.mcp.json",
                ide="Test IDE",
            ),
        ),
    )
    out = render_discovery_report([cfg])
    assert "TOKEN=***REDACTED***" in out


def test_cli_version_and_help(capsys) -> None:
    assert run_cli(["--version"]) == 0
    assert capsys.readouterr().out.strip() == CLI_VERSION
    assert run_cli(["--help"]) == 0
    assert "mcp-diet v" in capsys.readouterr().out


def test_cli_demo_json(capsys) -> None:
    assert run_cli(["demo", "--json"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["total_tools"] == 3


def test_cli_audit_on_example_manifest(capsys) -> None:
    assert run_cli(["audit", BLOATED_V1]) == 0
    out = capsys.readouterr().out
    assert "mcp-diet audit" in out
    assert "Servers:" in out


def test_cli_check_exit_codes(capsys) -> None:
    assert run_cli(["check", BLOATED_V1, "--max-tokens", "99999"]) == 0
    capsys.readouterr()
    assert run_cli(["check", BLOATED_V1, "--max-tokens", "10"]) == 1
    assert "Budget exceeded" in capsys.readouterr().err


def test_cli_diff_markdown_and_regression_gate(tmp_path: Path, capsys) -> None:
    out_file = tmp_path / "diff.md"
    assert (
        run_cli(["diff", BLOATED_V1, BLOATED_V2, "--format", "markdown", "--out", str(out_file)])
        == 0
    )
    assert out_file.exists()
    assert "## mcp-diet Manifest Diff" in out_file.read_text(encoding="utf-8")
    capsys.readouterr()

    # Reversed diff increases tokens -> fails tight regression gate
    assert run_cli(["diff", BLOATED_V2, BLOATED_V1, "--fail-on-regression", "5"]) == 1
    assert "Regression gate failed" in capsys.readouterr().err


def test_cli_overlap_json(capsys) -> None:
    assert run_cli(["overlap", BLOATED_V2, "--threshold", "0.4", "--json"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["overlap_count"] >= 1


def test_cli_bench_json_and_out(tmp_path: Path, capsys) -> None:
    out_file = tmp_path / "bench.md"
    assert (
        run_cli(
            ["bench", BLOATED_V1, "--iterations", "2", "--format", "markdown", "--out", str(out_file)]
        )
        == 0
    )
    assert out_file.exists()
    assert "## mcp-diet Benchmark" in out_file.read_text(encoding="utf-8")
    capsys.readouterr()

    assert run_cli(["bench", BLOATED_V1, "--iterations", "2", "--json"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["iterations"] == 2


def test_cli_slim_dry_run_and_write(tmp_path: Path, capsys) -> None:
    assert run_cli(["slim", BLOATED_V1, "--dry-run"]) == 0
    assert "dry-run" in capsys.readouterr().out

    out_file = tmp_path / "slimmed.json"
    assert run_cli(["slim", BLOATED_V1, "--out", str(out_file)]) == 0
    assert out_file.exists()
    parsed = json.loads(out_file.read_text(encoding="utf-8"))
    assert "servers" in parsed


def test_cli_to_cli_writes_python_wrapper(tmp_path: Path, capsys) -> None:
    out_dir = tmp_path / "cli_out"
    assert run_cli(["to-cli", BLOATED_V1, "--server", "github", "--out", str(out_dir)]) == 0
    assert (out_dir / "github_cli.py").exists()
    assert (out_dir / "github_SKILL.md").exists()
    assert "github:" in capsys.readouterr().out


def test_cli_report_writes_html(tmp_path: Path, capsys) -> None:
    html_path = tmp_path / "report.html"
    assert run_cli(["report", BLOATED_V1, "--out", str(html_path)]) == 0
    assert html_path.exists()
    assert "<!DOCTYPE html>" in html_path.read_text(encoding="utf-8")


def test_cli_invalid_command_and_flags_return_exit_two(capsys) -> None:
    assert run_cli(["unknown-cmd"]) == 2
    assert run_cli(["audit", "--bogus-flag"]) == 2
    assert run_cli(["check", BLOATED_V1, "--max-tokens", "-5"]) == 2
    assert run_cli(["overlap", BLOATED_V1, "--threshold", "2"]) == 2
