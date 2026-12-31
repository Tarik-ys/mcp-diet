import { describe, expect, it } from 'vitest';
import { renderBenchMarkdown, renderBenchTerminal, runBenchmark } from '../src/bench.js';
import type { McpManifest } from '../src/types.js';

const sampleManifest: McpManifest = {
  servers: [
    {
      server: 'github',
      tools: [
        {
          name: 'create_pull_request',
          description:
            'This tool allows you to create a brand new pull request in a GitHub repository. Example: {"owner":"octocat","repo":"hello"}',
          inputSchema: {
            type: 'object',
            properties: {
              owner: { type: 'string', title: 'Owner', description: 'Repository owner name.' },
              repo: { type: 'string', title: 'Repo', description: 'Repository name.' },
              title: { type: 'string', description: 'Pull request title.' },
            },
            required: ['owner', 'repo', 'title'],
          },
        },
        {
          name: 'list_issues',
          description:
            'Use this tool to list issues in a repository. Documentation: https://docs.github.com/rest/issues',
          inputSchema: {
            type: 'object',
            properties: {
              owner: { type: 'string' },
              repo: { type: 'string' },
              state: { type: 'string', enum: ['open', 'closed', 'all'] },
            },
            required: ['owner', 'repo'],
          },
        },
      ],
    },
    {
      server: 'postgres',
      tools: [
        {
          name: 'query_sql',
          description:
            'This tool allows you to run a read-only SQL SELECT statement against PostgreSQL. Example: SELECT 1;',
          inputSchema: {
            type: 'object',
            properties: {
              sql: { type: 'string', description: 'Read-only SQL SELECT query.' },
            },
            required: ['sql'],
          },
        },
      ],
    },
  ],
};

describe('runBenchmark', () => {
  it('measures non-negative latency stats across iterations', () => {
    const report = runBenchmark(sampleManifest, { iterations: 4, source: 'sample' });
    expect(report.iterations).toBe(4);
    expect(report.source).toBe('sample');
    expect(report.latencyMs.audit.avg).toBeGreaterThanOrEqual(0);
    expect(report.latencyMs.slim.min).toBeLessThanOrEqual(report.latencyMs.slim.max);
    expect(report.latencyMs.toCli.avg).toBeGreaterThanOrEqual(0);
  });

  it('reports slimmed tokens <= raw tokens and positive slimming %', () => {
    const report = runBenchmark(sampleManifest, { iterations: 2 });
    expect(report.afterSlimTokens).toBeLessThanOrEqual(report.beforeTokens);
    expect(report.slimSavedTokens).toBe(report.beforeTokens - report.afterSlimTokens);
    expect(report.slimPercentSaved).toBeGreaterThan(0);
  });

  it('computes CLI wrapper savings and reduction factor', () => {
    const report = runBenchmark(sampleManifest, { iterations: 2 });
    expect(report.cliWrapperTokens).toBeGreaterThan(0);
    expect(report.cliWrapperTokens).toBeLessThan(report.beforeTokens);
    expect(report.cliPercentSaved).toBeGreaterThan(0);
    expect(report.cliReductionFactor).toBeGreaterThan(1);
  });

  it('computes monthly cost savings for slim and CLI modes', () => {
    const report = runBenchmark(sampleManifest, { iterations: 2, model: 'claude-sonnet-4' });
    expect(report.model).toBe('claude-sonnet-4');
    expect(report.monthlyCost.afterSlimCachedUsd).toBeLessThanOrEqual(
      report.monthlyCost.beforeCachedUsd,
    );
    expect(report.monthlyCost.cliMonthlySavingsCachedUsd).toBeGreaterThanOrEqual(0);
  });

  it('clamps iterations to at least 1', () => {
    const report = runBenchmark(sampleManifest, { iterations: 0 });
    expect(report.iterations).toBe(1);
  });

  it('handles empty manifests safely without NaN', () => {
    const report = runBenchmark({ servers: [] }, { iterations: 2 });
    expect(report.beforeTokens).toBe(0);
    expect(report.slimPercentSaved).toBe(0);
    expect(report.cliPercentSaved).toBe(0);
    expect(Number.isFinite(report.cliReductionFactor)).toBe(true);
  });

  it('uses selected pricing model consistently', () => {
    const opus = runBenchmark(sampleManifest, { iterations: 1, model: 'claude-opus-4' });
    const flash = runBenchmark(sampleManifest, { iterations: 1, model: 'gemini-2.5-flash' });
    expect(opus.monthlyCost.beforeUncachedUsd).toBeGreaterThan(
      flash.monthlyCost.beforeUncachedUsd,
    );
  });

  it('renders readable terminal benchmark output', () => {
    const text = renderBenchTerminal(runBenchmark(sampleManifest, { iterations: 2, source: 'fixture.json' }));
    expect(text).toContain('mcp-diet bench');
    expect(text).toContain('fixture.json');
    expect(text).toContain('CLI wrapper:');
    expect(text).toContain('Latency (ms):');
  });

  it('renders Markdown benchmark tables', () => {
    const md = renderBenchMarkdown(runBenchmark(sampleManifest, { iterations: 3, source: 'fixture.json' }));
    expect(md).toContain('## mcp-diet Benchmark');
    expect(md).toContain('| Raw manifest |');
    expect(md).toContain('| Slimmed |');
    expect(md).toContain('| `to-cli` |');
  });

  it('counts servers and tools accurately', () => {
    const report = runBenchmark(sampleManifest, { iterations: 1 });
    expect(report.totalServers).toBe(2);
    expect(report.totalTools).toBe(3);
  });
});
