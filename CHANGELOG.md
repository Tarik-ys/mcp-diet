# Changelog

All notable changes to `mcp-diet` will be documented in this file.

## [0.2.0] - 2026-12-31

### Added
- **Manifest Diff & PR Regression Gate (`diff` / `src/diff.ts`):** Compare `<before>` and `<after>` manifests with per-tool `+/-` token deltas, new/resolved anti-pattern findings, monthly cost delta (uncached & cached), `--format terminal|json|markdown`, `--out`, and `--fail-on-regression <tokens>` exit gate.
- **Cross-Server Capability Overlap Detector (`overlap` / `src/overlap.ts`):** Normalized verb/noun token Jaccard similarity across distinct MCP servers (configurable `--threshold`, default `0.4`), reporting overlapping pairs, shared capability tokens, and estimated reclaimable tokens. Also integrated into `audit`.
- **Reproducible Benchmark Runner (`bench` / `src/bench.ts`):** Measures real `audit`, `slim`, and `to-cli` latency (ms) across `--iterations <n>`, before/after token counts, slimming %, CLI wrapper reduction factor, and monthly cost savings (`terminal|markdown|json`, optional `--live <cmd>`).
- **GitHub Action PR Summary (`action.yml`):** Added optional `diff-base` and `fail-on-regression` inputs, appending Markdown diff tables directly to `$GITHUB_STEP_SUMMARY`.
- **Interactive Diff & Overlap Analyzer (`docs/index.html`):** New client-side tab with preset before/after diff, custom JSON diffing, live overlap detection, and full `EN | TR` translations.
- **Example Fixture (`examples/bloated-mcp-tools-v2.json`):** Realistic v2 manifest demonstrating slimmed tools and cross-server overlaps (`github`/`gitlab`, `postgres`/`sqlite`).
- **Expanded Tests:** Added `tests/diff.test.ts`, `tests/overlap.test.ts`, and `tests/bench.test.ts`.

### Changed
- Expanded CLI to **10 commands** (`audit`, `check`, `diff`, `overlap`, `bench`, `slim`, `to-cli`, `report`, `discover`, `demo`).
- Updated `banner.svg`, `demo.svg`, `README.md`, and package metadata to `0.2.0`.

## [0.1.0] - 2026-12-31

### Added
- Zero-runtime-dependency TypeScript/Node.js CLI & library (`mcp-diet`).
- Offline BPE-calibrated tokenizer tuned for JSON Schema + prose descriptions.
- Context window & cost calculator for Claude Sonnet 4 / Opus 4, GPT-4o / o3, and Gemini 2.5 Pro / Flash.
- Cross-IDE MCP config discovery with automatic secret redaction (`***REDACTED***`).
- Static manifest parser (5 shapes) and live stdio JSON-RPC 2.0 introspector (newline & `Content-Length` framing).
- 8 anti-pattern audit rules, Diet Grade (`A+`..`F`), and CLI-wrapper savings estimator (10–25x).
- Deterministic, idempotent schema slimmer (`slim`) preserving JSON Schema semantics verbatim.
- `to-cli` generator producing a self-contained Node.js CLI dispatcher stub and `<150`-token skill summary.
- Terminal table, ASCII bar chart, JSON, and offline flat-dark HTML reporters.
- Composite GitHub Action (`action.yml`) and interactive GitHub Pages simulator (`docs/index.html`).
