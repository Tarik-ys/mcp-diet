<p align="center">
  <img src="./assets/banner.svg" alt="mcp-diet banner" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Tarik-ys/mcp-diet/actions/workflows/ci.yml"><img src="https://github.com/Tarik-ys/mcp-diet/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/Tarik-ys/mcp-diet/releases/tag/v1.0.0"><img src="https://img.shields.io/badge/release-v1.0.0-18181b?style=flat-square&amp;labelColor=09090b" alt="Release v1.0.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-18181b?style=flat-square&amp;labelColor=09090b" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/python-%3E%3D3.11-18181b?style=flat-square&amp;labelColor=09090b" alt="Python >=3.11" />
  <img src="https://img.shields.io/badge/runtime%20deps-0-18181b?style=flat-square&amp;labelColor=09090b" alt="Zero runtime dependencies" />
</p>

<p align="center">
  <a href="https://tarik-ys.github.io/mcp-diet/"><strong>Live Interactive Simulator &amp; Diff Analyzer</strong></a> &#183;
  <a href="#quickstart">Quickstart</a> &#183;
  <a href="#cli-reference">CLI Reference</a> &#183;
  <a href="#github-action">GitHub Action</a>
</p>

`mcp-diet` audits, slims, diffs, detects capability overlap, and benchmarks **Model Context Protocol (MCP)** server token bloat across AI coding IDEs (Claude Code, Cursor, VS Code, Windsurf, Gemini / Antigravity).

- **Pure Python 3.11+ stdlib** — zero runtime dependencies (`dependencies = []`), `10` CLI commands.
- **Zero telemetry / 100% offline** — BPE-calibrated tokenizer runs locally.
- **Manifest diff & PR regression gate** — exact `+/-` token deltas, findings diff, cost delta, and GitHub Markdown tables.
- **Cross-server overlap detector** — Jaccard similarity on normalized verb/noun tokens finds redundant tools across servers.
- **Reproducible benchmarks** — measures real `audit` / `slim` / `to-cli` latency (ms) and monthly cost savings.
- **Secret-safe discovery & live stdio introspection** — redacts secrets (`***REDACTED***`) and speaks JSON-RPC 2.0 (newline & `Content-Length`).

<p align="center">
  <img src="./assets/demo.svg" alt="mcp-diet v1.0.0 CLI demo" width="100%" />
</p>

## Architecture

```mermaid
flowchart LR
  A["IDE Configs (.mcp.json, Cursor, VS Code, Claude)"] --> B["discovery.py (Redacts Secrets)"]
  C["Static tools/list JSON / Manifest"] --> D["inspector.py (Static + Live JSON-RPC 2.0)"]
  B --> D
  D --> E["tokenizer.py (Offline BPE Estimator)"]
  E --> F["analyzer.py (8 Rules + Grade + Cost)"]
  E --> O["overlap.py (Jaccard Similarity)"]
  F --> O
  F --> G["reporter.py (CLI / JSON / Dark HTML)"]
  D --> M["diff.py (PR Delta & Regression Gate)"]
  D --> K["bench.py (Latency & Savings)"]
  D --> H["slimmer.py (Idempotent Compactor)"]
  D --> I["cli_generator.py (Python Stub + <150 tok Skill)"]
```

## Install

```bash
# Editable install from source
pip install -e .

# Or run directly without installing globally via uvx
uvx --from git+https://github.com/Tarik-ys/mcp-diet mcp-diet demo
```

## Quickstart

```bash
# Built-in multi-server demo (also works via: python -m mcp_diet demo)
mcp-diet demo

# Audit the included bloated example manifest (includes overlap summary)
mcp-diet audit examples/bloated-mcp-tools.json --model claude-sonnet-4

# Diff two manifests and output a PR-ready GitHub Markdown summary
mcp-diet diff examples/bloated-mcp-tools.json examples/bloated-mcp-tools-v2.json --format markdown

# Detect overlapping capabilities across distinct MCP servers
mcp-diet overlap examples/bloated-mcp-tools-v2.json --threshold 0.4

# Benchmark audit / slim / to-cli latency and savings
mcp-diet bench examples/bloated-mcp-tools.json --iterations 10 --format markdown

# Preview deterministic schema slimming
mcp-diet slim examples/bloated-mcp-tools.json --dry-run

# Generate a compact Python CLI wrapper + <150-token skill summary
mcp-diet to-cli examples/bloated-mcp-tools.json --server github --out ./cli-out

# Generate a self-contained offline flat-dark HTML report
mcp-diet report examples/bloated-mcp-tools.json --out report.html

# Discover local IDE MCP configs (env secrets automatically redacted)
mcp-diet discover
```

## CLI Reference (10 Commands)

| Command | Description | Key Flags |
| --- | --- | --- |
| `audit [file]` | Token breakdown, 8 anti-pattern rules, Diet Grade (`A+`–`F`), overlap & cost | `--json`, `--live`, `--model` |
| `check [file]` | CI budget gate — exits `1` if total tokens exceed `--max-tokens` | `--max-tokens`, `--json`, `--model` |
| `diff <before> <after>` | Compare two manifests with `+/-` token deltas, findings diff & cost delta | `--format`, `--model`, `--fail-on-regression`, `--out` |
| `overlap [file]` | Detect overlapping tool capabilities across distinct servers via Jaccard similarity | `--threshold`, `--json`, `--live` |
| `bench [file]` | Measure `audit`, `slim`, and `to-cli` latency (ms) & monthly cost savings | `--iterations`, `--format`, `--live`, `--out` |
| `slim [file]` | Deterministically & idempotently compact verbose descriptions & schema bloat | `--out`, `--dry-run`, `--json` |
| `to-cli [file]` | Generate a Python CLI dispatcher stub & `<150`-token skill summary | `--server`, `--out`, `--json` |
| `report [file]` | Generate a self-contained offline dark HTML report (`#09090b` monochrome) | `--out`, `--model`, `--dry-run` |
| `discover` | Scan standard IDE MCP config locations with automatic secret redaction | `--json` |
| `demo` | Run an audit against a built-in realistic sample stack | `--json`, `--model` |

### Supported Pricing Models

`claude-sonnet-4` (default), `claude-opus-4`, `gpt-4o`, `o3`, `gemini-2.5-pro`, `gemini-2.5-flash`.

### 8 Anti-Pattern Rules

1. `OVERSIZED_DESCRIPTION` — Tool description exceeds 100 tokens.
2. `VERBOSE_PARAM_DOCS` — Parameter description exceeds 35 tokens.
3. `DEEP_NESTED_SCHEMA` — `inputSchema` nests 4+ levels deep.
4. `HUGE_ENUM_LIST` — Inline `enum` contains 15+ values.
5. `UNCONSTRAINED_SCHEMA` — Unconstrained `type: "object"` with no `properties`.
6. `SERVER_BUDGET_EXCEEDED` — Server exceeds 2,500 tokens/turn.
7. `DUPLICATE_TOOL_NAMES` — Duplicate tool name registered across/within servers.
8. `CLI_CANDIDATE` — High-volume/heavy server suited for a 10–25x smaller CLI wrapper.

## Benchmark (`examples/bloated-mcp-tools.json`, 10 iterations)

| Mode | Tokens / Turn | Savings | Monthly (Uncached) | Monthly (Cached) |
| --- | ---: | ---: | ---: | ---: |
| Raw manifest | 2,400 | — | $36.00 | $4.25 |
| Slimmed | 1,909 | -20.5% | $28.64 | $3.38 |
| CLI wrapper (6.7x) | 356 | -85.2% | $5.34 | $0.63 |

Latency: `audit` avg `7.527 ms` · `slim` avg `9.153 ms` · `to-cli` avg `4.684 ms` (Python 3.12, Windows).

## GitHub Action

```yaml
- name: Check MCP token budget & diff
  uses: Tarik-ys/mcp-diet@v1.0.0
  with:
    manifest: examples/bloated-mcp-tools-v2.json
    diff-base: examples/bloated-mcp-tools.json
    max-tokens: '3000'
    fail-on-regression: '200'
    model: 'claude-sonnet-4'
```

When `diff-base` is provided, the Markdown diff summary table is automatically appended to `$GITHUB_STEP_SUMMARY`.

## Development

```bash
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python -e ".[dev]"
ruff check src tests
pytest -q
```

## License

MIT &#169; 2026 [Tarik-ys](https://github.com/Tarik-ys)
