<p align="center">
  <img src="./assets/banner.svg" alt="mcp-diet banner" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Tarik-ys/mcp-diet/actions/workflows/ci.yml"><img src="https://github.com/Tarik-ys/mcp-diet/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/Tarik-ys/mcp-diet/releases/tag/v0.1.0"><img src="https://img.shields.io/badge/release-v0.1.0-18181b?style=flat-square&amp;labelColor=09090b" alt="Release v0.1.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-18181b?style=flat-square&amp;labelColor=09090b" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-18181b?style=flat-square&amp;labelColor=09090b" alt="Node >=20" />
  <img src="https://img.shields.io/badge/runtime%20deps-0-18181b?style=flat-square&amp;labelColor=09090b" alt="Zero runtime dependencies" />
</p>

<p align="center">
  <a href="https://tarik-ys.github.io/mcp-diet/"><strong>Live Interactive Simulator</strong></a> &#183;
  <a href="#quickstart">Quickstart</a> &#183;
  <a href="#cli-reference">CLI Reference</a> &#183;
  <a href="#github-action">GitHub Action</a>
</p>

`mcp-diet` audits, slims, and benchmarks **Model Context Protocol (MCP)** server token bloat across AI coding IDEs (Claude Code, Cursor, VS Code, Windsurf, Gemini / Antigravity).

- **Zero runtime dependencies** — pure TypeScript/Node.js ESM.
- **Zero telemetry / 100% offline** — BPE-calibrated tokenizer runs locally.
- **Secret-safe discovery** — automatically redacts API keys, tokens, and DSNs (`***REDACTED***`).
- **Live stdio introspection** — JSON-RPC 2.0 handshake supporting both newline-delimited and `Content-Length` framed stdio.
- **Deterministic, idempotent slimmer** — strips boilerplate prose/examples without altering schema semantics.
- **10–25x CLI wrapper generator** — turns bloated tool lists into a Node.js CLI stub + `<150`-token skill summary.

<p align="center">
  <img src="./assets/demo.svg" alt="mcp-diet CLI demo" width="100%" />
</p>

## Architecture

```mermaid
flowchart LR
  A["IDE Configs (.mcp.json, Cursor, VS Code, Claude)"] --> B["discovery.ts (Redacts Secrets)"]
  C["Static tools/list JSON / Manifest"] --> D["inspector.ts (Static + Live JSON-RPC 2.0)"]
  B --> D
  D --> E["tokenizer.ts (Offline BPE Estimator)"]
  E --> F["analyzer.ts (8 Rules + Grade + Cost)"]
  F --> G["reporter.ts (CLI / JSON / Dark HTML)"]
  D --> H["slimmer.ts (Idempotent Compactor)"]
  D --> I["cli-generator.ts (Stub + <150 tok Skill)"]
```

## Quickstart

```bash
# Try the built-in multi-server demo
node dist/cli.js demo

# Audit the included bloated example manifest
node dist/cli.js audit examples/bloated-mcp-tools.json --model claude-sonnet-4

# Preview deterministic schema slimming
node dist/cli.js slim examples/bloated-mcp-tools.json --dry-run

# Generate a compact CLI wrapper + <150-token skill summary
node dist/cli.js to-cli examples/bloated-mcp-tools.json --server github --out ./cli-out

# Generate a self-contained offline flat-dark HTML report
node dist/cli.js report examples/bloated-mcp-tools.json --out report.html

# Discover local IDE MCP configs (env secrets automatically redacted)
node dist/cli.js discover
```

## CLI Reference

| Command | Description | Key Flags |
| --- | --- | --- |
| `audit [file]` | Token breakdown, 8 anti-pattern rules, Diet Grade (`A+`–`F`), and monthly cost estimate | `--json`, `--live`, `--model` |
| `check [file]` | CI budget gate — exits `1` if total tokens exceed `--max-tokens` | `--max-tokens`, `--json`, `--model` |
| `slim [file]` | Deterministically & idempotently compact verbose descriptions & non-semantic schema fields | `--out`, `--dry-run`, `--json` |
| `to-cli [file]` | Generate a Node.js CLI dispatcher stub & `<150`-token skill summary | `--server`, `--out`, `--json` |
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

## GitHub Action

```yaml
- name: Check MCP token budget
  uses: Tarik-ys/mcp-diet@v0.1.0
  with:
    manifest: examples/bloated-mcp-tools.json
    max-tokens: '3000'
    model: 'claude-sonnet-4'
```

## Development

```bash
npm ci
npm run typecheck
npm run build
npm test
```

## License

MIT &#169; 2026 [Tarik-ys](https://github.com/Tarik-ys)
