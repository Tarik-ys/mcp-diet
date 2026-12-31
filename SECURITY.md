# Security Policy

## Reporting a Vulnerability

Please report security issues responsibly by opening a private security advisory on GitHub or contacting the maintainer directly instead of posting secrets or exploits publicly.

## Security Design

- **Zero runtime dependencies** — minimal supply-chain attack surface.
- **Zero telemetry / zero network calls** — all analysis, slimming, and reporting execute locally.
- **Automatic secret redaction** — `discover` replaces sensitive `env` keys and token-shaped values with `***REDACTED***`.
- **Bounded stdio introspection** — live MCP probing enforces timeouts and cleans up child processes on completion or error.
