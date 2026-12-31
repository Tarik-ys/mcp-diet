# Changelog

All notable changes to `mcp-diet` will be documented in this file.

## [1.0.0] - 2026-12-31

### Changed
- **Pure Python 3.11+ Stdlib Rewrite (Zero Runtime Dependencies):** Entire codebase migrated from TypeScript/Node.js to clean, fully typed Python 3.11+ using frozen `dataclasses` and standard library only (`dependencies = []`).
- **Python CLI Wrapper Generator (`to-cli`):** Generates self-contained Python dispatcher stubs (`<server>_cli.py`) plus compact `<150`-token skill summaries (`<server>_SKILL.md`).
- **Packaging & CI:** Added `pyproject.toml` with `mcp-diet` console script entry point, `python -m mcp_diet` support, Python `3.11`/`3.12`/`3.13` CI matrix with `ruff` + `pytest`, and updated composite GitHub Action (`action.yml`) to Python 3.12.
- **Expanded Test Suite:** Ported and expanded all tests to **112 passing `pytest` tests** including live mock Python stdio MCP servers (newline & `Content-Length` framing) and `py_compile`/subprocess checks on generated Python CLI wrappers.
- **Bit-for-Bit Parity:** Verified exact token/cost/diff/overlap parity on `examples/bloated-mcp-tools.json` and `examples/bloated-mcp-tools-v2.json` (`2,400 -> 896 tok`, `-62.7%`, Grade `C -> A`, `2` overlap pairs / `161 tok` reclaimable).

### Removed
- Legacy Node.js/TypeScript source files (`src/*.ts`, `tests/*.ts`, `package.json`, `package-lock.json`, `tsconfig.json`, `tsup.config.ts`, `vitest.config.ts`).

## [0.2.0] - 2026-12-31

### Added
- **Manifest Diff & PR Regression Gate (`diff`):** Compare `<before>` and `<after>` manifests with per-tool `+/-` token deltas, new/resolved anti-pattern findings, monthly cost delta, `--format terminal|json|markdown`, `--out`, and `--fail-on-regression <tokens>`.
- **Cross-Server Capability Overlap Detector (`overlap`):** Normalized verb/noun token Jaccard similarity across distinct MCP servers (`--threshold`, default `0.4`).
- **Reproducible Benchmark Runner (`bench`):** Measures real `audit`, `slim`, and `to-cli` latency (ms) and monthly cost savings.
- **GitHub Action PR Summary (`action.yml`):** Optional `diff-base` and `fail-on-regression` inputs.
- **Interactive Diff & Overlap Analyzer (`docs/index.html`):** Client-side tab with preset before/after diff, custom JSON diffing, live overlap detection, and `EN | TR` translations.

## [0.1.0] - 2026-12-31

### Added
- Initial release with offline BPE-calibrated tokenizer, cost modeling, secret-redacting IDE config discovery, static & live stdio JSON-RPC 2.0 introspector, 8 anti-pattern rules, Diet Grade (`A+`–`F`), deterministic slimmer, `to-cli` generator, and terminal/JSON/dark-HTML reporters.
