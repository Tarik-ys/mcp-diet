"""Command-line interface for mcp-diet (10 subcommands, zero runtime deps)."""

from __future__ import annotations

import json
import shlex
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from mcp_diet.analyzer import analyze_manifest
from mcp_diet.bench import render_bench_markdown, render_bench_terminal, run_benchmark
from mcp_diet.cli_generator import generate_cli_wrapper
from mcp_diet.diff import diff_manifests, render_diff_markdown, render_diff_terminal
from mcp_diet.discovery import discover_mcp_configs
from mcp_diet.inspector import (
    inspect_discovered_servers,
    inspect_live_stdio_server,
    load_manifest_from_file,
)
from mcp_diet.overlap import DEFAULT_OVERLAP_THRESHOLD, detect_overlap, render_overlap_terminal
from mcp_diet.pricing import DEFAULT_MODEL_ID
from mcp_diet.reporter import (
    render_discovery_report,
    render_html_report,
    render_json_report,
    render_slim_summary,
    render_terminal_report,
    to_json_dict,
)
from mcp_diet.slimmer import slim_manifest
from mcp_diet.types import McpManifest, McpServerTools

CLI_VERSION = "1.0.0"
OutputFormat = Literal["terminal", "json", "markdown"]

DEMO_MANIFEST = McpManifest(
    servers=[
        McpServerTools(
            server="github",
            tools=[
                {
                    "name": "create_pull_request",
                    "description": (
                        "This tool allows you to create a brand new pull request inside a GitHub "
                        "repository. Make sure to carefully verify that both head and base branches "
                        "already exist before calling this tool. "
                        'Example: {"owner":"octocat","repo":"hello-world","title":"Fix bug",'
                        '"head":"fix","base":"main"}'
                    ),
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "owner": {
                                "type": "string",
                                "description": "The repository owner username or organization slug on GitHub.",
                            },
                            "repo": {
                                "type": "string",
                                "description": "The repository name without the .git suffix.",
                            },
                            "title": {
                                "type": "string",
                                "description": "Short, descriptive pull request title shown in the GitHub UI.",
                            },
                            "body": {
                                "type": "string",
                                "description": "Full markdown description of the changes included in this pull request.",
                            },
                            "head": {
                                "type": "string",
                                "description": "The name of the branch where your changes are implemented.",
                            },
                            "base": {
                                "type": "string",
                                "description": "The name of the branch you want the changes pulled into.",
                            },
                        },
                        "required": ["owner", "repo", "title", "head", "base"],
                    },
                },
                {
                    "name": "list_issues",
                    "description": (
                        "Use this tool to list issues in a GitHub repository with optional filters "
                        "for state, labels, sort order, and pagination. "
                        "Documentation: https://docs.github.com/rest/issues"
                    ),
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "owner": {"type": "string", "description": "Repository owner name."},
                            "repo": {"type": "string", "description": "Repository name."},
                            "state": {"type": "string", "enum": ["open", "closed", "all"]},
                            "per_page": {
                                "type": "number",
                                "description": "Number of results per page (max 100).",
                            },
                        },
                        "required": ["owner", "repo"],
                    },
                },
            ],
        ),
        McpServerTools(
            server="playwright",
            tools=[
                {
                    "name": "browser_navigate_and_snapshot",
                    "description": (
                        "Please note that this tool navigates the active browser tab to the "
                        "specified URL, waits for network idle, and returns an accessibility "
                        "snapshot tree of the rendered DOM."
                    ),
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "url": {
                                "type": "string",
                                "description": "Fully qualified HTTP or HTTPS URL to navigate the active browser tab to.",
                            },
                            "waitUntil": {
                                "type": "string",
                                "enum": ["load", "domcontentloaded", "networkidle", "commit"],
                            },
                        },
                        "required": ["url"],
                    },
                }
            ],
        ),
    ]
)


@dataclass
class _ParsedArgs:
    command: str = ""
    positionals: list[str] = field(default_factory=list)
    json: bool = False
    live: bool = False
    live_cmd: str | None = None
    dry_run: bool = False
    help: bool = False
    version: bool = False
    max_tokens: int | None = None
    fail_on_regression: int | None = None
    threshold: float | None = None
    iterations: int | None = None
    format: OutputFormat = "terminal"
    model: str = DEFAULT_MODEL_ID
    out: str | None = None
    server: str | None = None


def _parse_args(argv: list[str]) -> _ParsedArgs:
    args = _ParsedArgs()
    i = 0
    while i < len(argv):
        token = argv[i]
        if token == "--json":
            args.json = True
            args.format = "json"
        elif token == "--live":
            args.live = True
            if i + 1 < len(argv) and not argv[i + 1].startswith("-") and " " in argv[i + 1]:
                i += 1
                args.live_cmd = argv[i]
        elif token == "--dry-run":
            args.dry_run = True
        elif token in ("--help", "-h"):
            args.help = True
        elif token in ("--version", "-v"):
            args.version = True
        elif token == "--max-tokens" and i + 1 < len(argv):
            i += 1
            try:
                val = int(argv[i])
            except ValueError as exc:
                raise ValueError("--max-tokens must be a non-negative integer.") from exc
            if val < 0:
                raise ValueError("--max-tokens must be a non-negative integer.")
            args.max_tokens = val
        elif token == "--fail-on-regression" and i + 1 < len(argv):
            i += 1
            try:
                val = int(argv[i])
            except ValueError as exc:
                raise ValueError("--fail-on-regression must be a non-negative integer.") from exc
            if val < 0:
                raise ValueError("--fail-on-regression must be a non-negative integer.")
            args.fail_on_regression = val
        elif token == "--threshold" and i + 1 < len(argv):
            i += 1
            try:
                val_f = float(argv[i])
            except ValueError as exc:
                raise ValueError("--threshold must be a number between 0 and 1.") from exc
            if val_f < 0 or val_f > 1:
                raise ValueError("--threshold must be a number between 0 and 1.")
            args.threshold = val_f
        elif token == "--iterations" and i + 1 < len(argv):
            i += 1
            try:
                val = int(argv[i])
            except ValueError as exc:
                raise ValueError("--iterations must be a positive integer.") from exc
            if val < 1:
                raise ValueError("--iterations must be a positive integer.")
            args.iterations = val
        elif token == "--format" and i + 1 < len(argv):
            i += 1
            fmt = argv[i].lower()
            if fmt not in ("terminal", "json", "markdown"):
                raise ValueError(
                    f'Invalid --format "{fmt}". Expected terminal, json, or markdown.'
                )
            args.format = fmt  # type: ignore[assignment]
            if fmt == "json":
                args.json = True
        elif token == "--model" and i + 1 < len(argv):
            i += 1
            args.model = argv[i]
        elif token == "--out" and i + 1 < len(argv):
            i += 1
            args.out = argv[i]
        elif token == "--server" and i + 1 < len(argv):
            i += 1
            args.server = argv[i]
        elif not args.command and not token.startswith("-"):
            args.command = token
        elif not token.startswith("-"):
            args.positionals.append(token)
        else:
            raise ValueError(f"Unknown flag: {token}")
        i += 1
    return args


def _print_help() -> None:
    print(
        f"""mcp-diet v{CLI_VERSION} — Audit, slim, diff & benchmark MCP server token bloat

Usage:
  mcp-diet <command> [file] [options]

Commands:
  audit [file]              Audit token usage, anti-patterns, grade, overlap & cost
  check [file]              CI gate — exits 1 if total tokens exceed --max-tokens
  diff <before> <after>     Compare two manifests with token/cost deltas & PR gate
  overlap [file]            Detect overlapping tool capabilities across MCP servers
  bench [file]              Benchmark audit/slim/CLI-wrapper latency & savings
  slim [file]               Deterministically compact verbose descriptions & schemas
  to-cli [file]             Generate a Python CLI dispatcher stub & <150-token skill
  report [file]             Generate a self-contained offline dark HTML audit report
  discover                  Scan IDE MCP configs (env secrets automatically redacted)
  demo                      Run an audit against a built-in realistic sample stack

Options:
  --json                    Emit machine-readable JSON output
  --format <fmt>            Output format: terminal | json | markdown
  --live [cmd]              Introspect discovered stdio MCP servers (or explicit cmd)
  --max-tokens <n>          Token budget threshold for `check` (exit 1 if exceeded)
  --fail-on-regression <n>  Exit 1 in `diff` when net token delta exceeds <n>
  --threshold <0..1>        Jaccard similarity threshold for `overlap` (default: 0.4)
  --iterations <n>          Benchmark iterations for `bench` (default: 5)
  --model <id>              Pricing model (claude-sonnet-4, claude-opus-4, gpt-4o, o3, gemini-2.5-pro, gemini-2.5-flash)
  --out <path>              Output file or directory path
  --server <name>           Target a specific server name (for `to-cli`)
  --dry-run                 Preview slimmed/report output without writing files
  -h, --help                Show help
  -v, --version             Show version"""
    )


def _resolve_manifest(args: _ParsedArgs) -> McpManifest:
    if args.live_cmd:
        parts = shlex.split(args.live_cmd, posix=(sys.platform != "win32"))
        cleaned = [p.strip('"') for p in parts if p]
        if not cleaned:
            raise ValueError("Empty --live command.")
        server = inspect_live_stdio_server(cleaned[0], cleaned[1:])
        return McpManifest(servers=[server])

    if args.live:
        configs = discover_mcp_configs()
        servers = [s for c in configs for s in c.servers]
        if not servers:
            raise RuntimeError("No MCP servers discovered for --live introspection.")
        manifest, errors = inspect_discovered_servers(servers)
        if not manifest.servers:
            first_err = errors[0]["error"] if errors else "unknown error"
            raise RuntimeError(f"Live introspection failed for all discovered servers: {first_err}")
        return manifest

    if not args.positionals:
        raise ValueError(
            f'Command "{args.command}" requires a JSON manifest path (or --live).'
        )
    target = Path(args.positionals[0]).resolve()
    if not target.exists():
        raise FileNotFoundError(f"File not found: {target}")
    return load_manifest_from_file(target)


def run_cli(argv: list[str] | None = None) -> int:
    """Execute the mcp-diet CLI and return an exit code."""
    raw_argv = sys.argv[1:] if argv is None else argv
    try:
        args = _parse_args(raw_argv)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    if args.version:
        print(CLI_VERSION)
        return 0

    if args.help or not args.command:
        _print_help()
        return 0

    try:
        if args.command == "demo":
            report = analyze_manifest(DEMO_MANIFEST, model=args.model, max_tokens=args.max_tokens)
            print(render_json_report(report) if args.json else render_terminal_report(report))
            return 0

        if args.command == "discover":
            configs = discover_mcp_configs()
            if args.json:
                print(json.dumps(to_json_dict(configs), indent=2, ensure_ascii=False))
            else:
                print(render_discovery_report(configs))
            return 0

        if args.command == "audit":
            manifest = _resolve_manifest(args)
            report = analyze_manifest(manifest, model=args.model, max_tokens=args.max_tokens)
            print(render_json_report(report) if args.json else render_terminal_report(report))
            return 0

        if args.command == "check":
            manifest = _resolve_manifest(args)
            report = analyze_manifest(manifest, model=args.model, max_tokens=args.max_tokens)
            print(render_json_report(report) if args.json else render_terminal_report(report))
            if args.max_tokens is not None and report.total_tokens > args.max_tokens:
                print(
                    f"Budget exceeded: {report.total_tokens} > {args.max_tokens} tokens.",
                    file=sys.stderr,
                )
                return 1
            return 0

        if args.command == "diff":
            if len(args.positionals) < 2:
                raise ValueError(
                    'Command "diff" requires two manifest paths: mcp-diet diff <before> <after>'
                )
            before_path = Path(args.positionals[0]).resolve()
            after_path = Path(args.positionals[1]).resolve()
            if not before_path.exists():
                raise FileNotFoundError(f"File not found: {before_path}")
            if not after_path.exists():
                raise FileNotFoundError(f"File not found: {after_path}")

            before_manifest = load_manifest_from_file(before_path)
            after_manifest = load_manifest_from_file(after_path)
            diff_report = diff_manifests(
                before_manifest,
                after_manifest,
                model=args.model,
                fail_on_regression=args.fail_on_regression,
            )
            if args.format == "json":
                output = json.dumps(to_json_dict(diff_report), indent=2, ensure_ascii=False)
            elif args.format == "markdown":
                output = render_diff_markdown(diff_report)
            else:
                output = render_diff_terminal(diff_report)

            if args.out and not args.dry_run:
                Path(args.out).resolve().write_text(output + "\n", encoding="utf-8")
            print(output)
            if diff_report.regression_failed:
                print(
                    f"Regression gate failed: +{diff_report.delta_tokens} > "
                    f"+{diff_report.fail_on_regression} tokens.",
                    file=sys.stderr,
                )
                return 1
            return 0

        if args.command == "overlap":
            manifest = _resolve_manifest(args)
            overlap_report = detect_overlap(
                manifest,
                threshold=(
                    args.threshold if args.threshold is not None else DEFAULT_OVERLAP_THRESHOLD
                ),
            )
            if args.format == "json":
                print(json.dumps(to_json_dict(overlap_report), indent=2, ensure_ascii=False))
            else:
                print(render_overlap_terminal(overlap_report))
            return 0

        if args.command == "bench":
            manifest = _resolve_manifest(args)
            source_label = args.live_cmd or (args.positionals[0] if args.positionals else "live")
            bench_report = run_benchmark(
                manifest,
                iterations=args.iterations if args.iterations is not None else 5,
                model=args.model,
                source=source_label,
            )
            if args.format == "json":
                output = json.dumps(to_json_dict(bench_report), indent=2, ensure_ascii=False)
            elif args.format == "markdown":
                output = render_bench_markdown(bench_report)
            else:
                output = render_bench_terminal(bench_report)

            if args.out and not args.dry_run:
                Path(args.out).resolve().write_text(output + "\n", encoding="utf-8")
            print(output)
            return 0

        if args.command == "slim":
            manifest = _resolve_manifest(args)
            result = slim_manifest(manifest)
            if args.out and not args.dry_run:
                Path(args.out).resolve().write_text(
                    json.dumps(to_json_dict(result.manifest), indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8",
                )
            if args.json:
                print(json.dumps(to_json_dict(result), indent=2, ensure_ascii=False))
            else:
                print(render_slim_summary(result, args.dry_run or not args.out))
            return 0

        if args.command == "to-cli":
            manifest = _resolve_manifest(args)
            targets = (
                [s for s in manifest.servers if s.server == args.server]
                if args.server
                else manifest.servers
            )
            if not targets:
                msg = (
                    f'Server "{args.server}" not found in manifest.'
                    if args.server
                    else "Manifest contains no servers."
                )
                raise ValueError(msg)
            generated = [generate_cli_wrapper(s) for s in targets]
            if args.out and not args.dry_run:
                out_dir = Path(args.out).resolve()
                out_dir.mkdir(parents=True, exist_ok=True)
                for g in generated:
                    (out_dir / g.script_filename).write_text(g.script_content, encoding="utf-8")
                    (out_dir / g.skill_filename).write_text(g.skill_content, encoding="utf-8")
            if args.json:
                print(json.dumps(to_json_dict(generated), indent=2, ensure_ascii=False))
            else:
                for g in generated:
                    print(
                        f"{g.server}: {g.original_tokens} tok -> {g.skill_tokens} tok skill "
                        f"({g.reduction_factor}x smaller) [{g.script_filename}, {g.skill_filename}]"
                    )
            return 0

        if args.command == "report":
            manifest = _resolve_manifest(args)
            report = analyze_manifest(manifest, model=args.model, max_tokens=args.max_tokens)
            html_out = render_html_report(report)
            out_path = Path(args.out or "mcp-diet-report.html").resolve()
            if not args.dry_run:
                out_path.write_text(html_out, encoding="utf-8")
                print(f"HTML report written to {out_path}")
            else:
                print(html_out)
            return 0

        print(f"Unknown command: {args.command}", file=sys.stderr)
        _print_help()
        return 2
    except Exception as exc:  # noqa: BLE001
        print(f"Error: {exc}", file=sys.stderr)
        return 1


def main() -> None:
    """Console script entry point for `mcp-diet`."""
    raise SystemExit(run_cli(sys.argv[1:]))


if __name__ == "__main__":
    main()
