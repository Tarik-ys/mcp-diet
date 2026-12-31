import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { diffManifests, renderDiffMarkdown, renderDiffTerminal } from '../src/diff.js';
import type { McpManifest } from '../src/types.js';

const tempDirs: string[] = [];

function makeTempPair(before: McpManifest, after: McpManifest) {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-diet-diff-'));
  tempDirs.push(dir);
  const beforePath = join(dir, 'before.json');
  const afterPath = join(dir, 'after.json');
  writeFileSync(beforePath, JSON.stringify(before), 'utf8');
  writeFileSync(afterPath, JSON.stringify(after), 'utf8');
  return { dir, beforePath, afterPath };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const baseManifest: McpManifest = {
  servers: [
    {
      server: 'github',
      tools: [
        {
          name: 'list_issues',
          description: 'List repository issues.',
          inputSchema: {
            type: 'object',
            properties: {
              repo: { type: 'string', description: 'Repository slug.' },
            },
            required: ['repo'],
          },
        },
        {
          name: 'legacy_tool',
          description: 'Old deprecated endpoint.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    },
  ],
};

describe('diffManifests', () => {
  it('reports zero delta for identical manifests', () => {
    const report = diffManifests(baseManifest, baseManifest);
    expect(report.deltaTokens).toBe(0);
    expect(report.deltaPercent).toBe(0);
    expect(report.added).toHaveLength(0);
    expect(report.removed).toHaveLength(0);
    expect(report.changed).toHaveLength(0);
    expect(report.unchangedCount).toBe(2);
    expect(report.regressionFailed).toBe(false);
  });

  it('detects added tools with positive token delta', () => {
    const after: McpManifest = {
      servers: [
        {
          server: 'github',
          tools: [
            ...baseManifest.servers[0]!.tools,
            {
              name: 'create_pr',
              description: 'Create a pull request with head and base branch.',
              inputSchema: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  head: { type: 'string' },
                  base: { type: 'string' },
                },
                required: ['title', 'head', 'base'],
              },
            },
          ],
        },
      ],
    };
    const report = diffManifests(baseManifest, after);
    expect(report.added).toHaveLength(1);
    expect(report.added[0]?.tool).toBe('create_pr');
    expect(report.added[0]!.deltaTokens).toBeGreaterThan(0);
    expect(report.deltaTokens).toBeGreaterThan(0);
    expect(report.monthlyUncachedDelta).toBeGreaterThan(0);
  });

  it('detects removed tools with negative token delta', () => {
    const after: McpManifest = {
      servers: [{ server: 'github', tools: [baseManifest.servers[0]!.tools[0]!] }],
    };
    const report = diffManifests(baseManifest, after);
    expect(report.removed).toHaveLength(1);
    expect(report.removed[0]?.tool).toBe('legacy_tool');
    expect(report.removed[0]!.deltaTokens).toBeLessThan(0);
    expect(report.deltaTokens).toBeLessThan(0);
  });

  it('detects modified tools and computes exact delta', () => {
    const after: McpManifest = {
      servers: [
        {
          server: 'github',
          tools: [
            {
              name: 'list_issues',
              description:
                'List repository issues with extensive filtering, sorting, pagination, label matching, milestone selection, and author attribution options across public and private repos.',
              inputSchema: baseManifest.servers[0]!.tools[0]!.inputSchema,
            },
            baseManifest.servers[0]!.tools[1]!,
          ],
        },
      ],
    };
    const report = diffManifests(baseManifest, after);
    expect(report.changed).toHaveLength(1);
    expect(report.changed[0]?.deltaTokens).toBeGreaterThan(0);
    expect(report.unchangedCount).toBe(1);
  });

  it('tracks new and resolved anti-pattern findings', () => {
    const longDesc = 'This tool fetches data. '.repeat(30);
    const bloated: McpManifest = {
      servers: [
        {
          server: 'github',
          tools: [
            {
              name: 'list_issues',
              description: longDesc,
              inputSchema: { type: 'object' },
            },
          ],
        },
      ],
    };
    const report = diffManifests(baseManifest, bloated);
    expect(report.newFindings.some((f) => f.rule === 'OVERSIZED_DESCRIPTION')).toBe(true);

    const reverse = diffManifests(bloated, baseManifest);
    expect(reverse.resolvedFindings.some((f) => f.rule === 'OVERSIZED_DESCRIPTION')).toBe(true);
  });

  it('fails regression gate only when net token increase exceeds threshold', () => {
    const larger: McpManifest = {
      servers: [
        {
          server: 'github',
          tools: [
            ...baseManifest.servers[0]!.tools,
            {
              name: 'big_new_tool',
              description: 'Adds a sizable new schema payload to the manifest context window.',
              inputSchema: {
                type: 'object',
                properties: {
                  query: { type: 'string', description: 'Search query expression.' },
                  limit: { type: 'number', default: 50 },
                },
              },
            },
          ],
        },
      ],
    };
    const pass = diffManifests(baseManifest, larger, { failOnRegression: 500 });
    expect(pass.regressionFailed).toBe(false);

    const fail = diffManifests(baseManifest, larger, { failOnRegression: 10 });
    expect(fail.regressionFailed).toBe(true);
  });

  it('computes cost delta using the selected pricing model', () => {
    const after: McpManifest = {
      servers: [{ server: 'github', tools: [baseManifest.servers[0]!.tools[0]!] }],
    };
    const opus = diffManifests(baseManifest, after, { model: 'claude-opus-4' });
    const flash = diffManifests(baseManifest, after, { model: 'gemini-2.5-flash' });
    expect(opus.model).toBe('claude-opus-4');
    expect(Math.abs(opus.monthlyUncachedDelta)).toBeGreaterThanOrEqual(
      Math.abs(flash.monthlyUncachedDelta),
    );
  });

  it('handles empty before manifest without NaN deltaPercent', () => {
    const empty: McpManifest = { servers: [] };
    const report = diffManifests(empty, baseManifest);
    expect(report.deltaPercent).toBe(100);
    expect(Number.isFinite(report.deltaPercent)).toBe(true);
  });

  it('renders readable terminal summary', () => {
    const after: McpManifest = {
      servers: [
        {
          server: 'github',
          tools: [
            baseManifest.servers[0]!.tools[0]!,
            { name: 'added_tool', description: 'New helper.', inputSchema: { type: 'object' } },
          ],
        },
      ],
    };
    const text = renderDiffTerminal(diffManifests(baseManifest, after, { failOnRegression: 500 }));
    expect(text).toContain('mcp-diet diff');
    expect(text).toContain('Regression gate: PASS');
    expect(text).toContain('added_tool');
    expect(text).toContain('legacy_tool');
  });

  it('renders PR-ready GitHub Markdown table', () => {
    const after: McpManifest = {
      servers: [{ server: 'github', tools: [baseManifest.servers[0]!.tools[0]!] }],
    };
    const md = renderDiffMarkdown(diffManifests(baseManifest, after));
    expect(md).toContain('## mcp-diet Manifest Diff');
    expect(md).toContain('| Tokens / turn |');
    expect(md).toContain('### Tool Changes');
    expect(md).toContain('`removed`');
  });

  it('supports CLI diff command with --format markdown and exit 1 on regression', () => {
    const { beforePath, afterPath } = makeTempPair(baseManifest, {
      servers: [
        {
          server: 'github',
          tools: [
            ...baseManifest.servers[0]!.tools,
            {
              name: 'extra_tool',
              description: 'Significantly increases context token usage for PR gate testing.',
              inputSchema: {
                type: 'object',
                properties: {
                  payload: { type: 'string', description: 'JSON payload string.' },
                },
              },
            },
          ],
        },
      ],
    });
    const cliPath = resolve('dist/cli.js');
    const mdRes = spawnSync(
      process.execPath,
      [cliPath, 'diff', beforePath, afterPath, '--format', 'markdown'],
      { encoding: 'utf8' },
    );
    expect(mdRes.status).toBe(0);
    expect(mdRes.stdout).toContain('## mcp-diet Manifest Diff');

    const failRes = spawnSync(
      process.execPath,
      [cliPath, 'diff', beforePath, afterPath, '--fail-on-regression', '5'],
      { encoding: 'utf8' },
    );
    expect(failRes.status).toBe(1);
    expect(failRes.stderr).toContain('Regression gate failed');
  });

  it('supports CLI overlap and bench commands on real fixture', () => {
    const cliPath = resolve('dist/cli.js');
    const overlapRes = spawnSync(
      process.execPath,
      [cliPath, 'overlap', resolve('examples/bloated-mcp-tools-v2.json'), '--json'],
      { encoding: 'utf8' },
    );
    expect(overlapRes.status).toBe(0);
    const overlapJson = JSON.parse(overlapRes.stdout);
    expect(overlapJson.overlapCount).toBeGreaterThanOrEqual(2);

    const benchRes = spawnSync(
      process.execPath,
      [cliPath, 'bench', resolve('examples/bloated-mcp-tools.json'), '--iterations', '2', '--format', 'markdown'],
      { encoding: 'utf8' },
    );
    expect(benchRes.status).toBe(0);
    expect(benchRes.stdout).toContain('## mcp-diet Benchmark');
  });
});
