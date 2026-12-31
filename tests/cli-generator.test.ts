import { describe, expect, it } from 'vitest';
import { generateCliWrapper } from '../src/cli-generator.js';
import { loadManifestFromFile } from '../src/inspector.js';
import { resolve } from 'node:path';

describe('cli-generator', () => {
  it('generates valid JS stub and <150-token skill summary', () => {
    const manifest = loadManifestFromFile(resolve('examples/bloated-mcp-tools.json'));
    const githubServer = manifest.servers.find((s) => s.server === 'github')!;
    const out = generateCliWrapper(githubServer);

    expect(out.scriptFilename).toBe('github-cli.mjs');
    expect(out.skillFilename).toBe('github-SKILL.md');
    expect(out.skillTokens).toBeLessThanOrEqual(150);
    expect(out.originalTokens).toBeGreaterThan(out.skillTokens);
    expect(out.reductionFactor).toBeGreaterThan(1);
    expect(out.scriptContent).toContain('#!/usr/bin/env node');
    expect(out.scriptContent).toContain('create_pull_request');
  });

  it('truncates long tool lists gracefully while staying under 150 tokens', () => {
    const manyTools = Array.from({ length: 40 }, (_, i) => ({
      name: `very_long_tool_operation_name_${i}`,
      description: 'Execute a complex backend API call with many options and flags.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
    }));
    const out = generateCliWrapper({ server: 'Big Server!', tools: manyTools });
    expect(out.scriptFilename).toBe('big-server-cli.mjs');
    expect(out.skillFilename).toBe('big-server-SKILL.md');
    expect(out.skillTokens).toBeLessThanOrEqual(150);
    expect(out.skillContent).toContain('more: run');
  });
});
