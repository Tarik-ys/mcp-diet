# Contributing

Contributions are welcome!

## Local Development

```bash
npm ci
npm run typecheck
npm run build
npm test
```

## Guidelines

1. Keep **zero runtime dependencies** in `package.json`.
2. Preserve determinism and idempotency in `src/slimmer.ts`.
3. Never log or commit unredacted credentials, tokens, or IDE config secrets.
4. Add Vitest coverage for every new rule, framing mode, or CLI flag.
