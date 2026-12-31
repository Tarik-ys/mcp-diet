# Changelog

All notable changes to `mcp-diet` will be documented in this file.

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
