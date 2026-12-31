import { describe, expect, it } from 'vitest';
import { analyzeManifest } from '../src/analyzer.js';
import {
  DEFAULT_OVERLAP_THRESHOLD,
  computeJaccardSimilarity,
  detectOverlap,
  extractCapabilityTokens,
  renderOverlapTerminal,
} from '../src/overlap.js';
import type { McpManifest } from '../src/types.js';

describe('extractCapabilityTokens', () => {
  it('splits camelCase and snake_case tool names and removes stop words', () => {
    const tokens = extractCapabilityTokens({
      name: 'listRepositoryIssues',
      description: 'Use this tool to list open issues in a repository.',
    });
    expect(tokens.has('list')).toBe(true);
    expect(tokens.has('repository')).toBe(true);
    expect(tokens.has('issue')).toBe(true);
    expect(tokens.has('the')).toBe(false);
    expect(tokens.has('tool')).toBe(false);
  });

  it('strips code blocks and URLs before tokenizing', () => {
    const tokens = extractCapabilityTokens({
      name: 'search_code',
      description: 'Search code. https://example.com/ignored ```json\n{"secret":"nope"}\n```',
    });
    expect(tokens.has('search')).toBe(true);
    expect(tokens.has('code')).toBe(true);
    expect(tokens.has('example')).toBe(false);
    expect(tokens.has('secret')).toBe(false);
  });
});

describe('computeJaccardSimilarity', () => {
  it('returns 1 for identical token sets and 0 for disjoint sets', () => {
    const a = new Set(['list', 'issue', 'repository']);
    const b = new Set(['list', 'issue', 'repository']);
    const c = new Set(['click', 'browser', 'element']);
    expect(computeJaccardSimilarity(a, b).score).toBe(1);
    expect(computeJaccardSimilarity(a, c).score).toBe(0);
    expect(computeJaccardSimilarity(new Set(), a).score).toBe(0);
  });
});

describe('detectOverlap', () => {
  const overlappingManifest: McpManifest = {
    servers: [
      {
        server: 'github',
        tools: [
          {
            name: 'list_repository_issues',
            description: 'List open or closed issues in a repository with label filters.',
            inputSchema: { type: 'object', properties: { repo: { type: 'string' } } },
          },
          {
            name: 'create_pull_request',
            description: 'Create a pull request from head branch to base branch.',
            inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
          },
        ],
      },
      {
        server: 'gitlab',
        tools: [
          {
            name: 'list_repository_issues',
            description: 'List open or closed issues in a repository with label filters.',
            inputSchema: { type: 'object', properties: { project: { type: 'string' } } },
          },
        ],
      },
      {
        server: 'playwright',
        tools: [
          {
            name: 'browser_click',
            description: 'Click a button or link element inside the active browser viewport.',
            inputSchema: { type: 'object', properties: { ref: { type: 'string' } } },
          },
        ],
      },
    ],
  };

  it('uses default threshold of 0.4', () => {
    expect(DEFAULT_OVERLAP_THRESHOLD).toBe(0.4);
    const report = detectOverlap(overlappingManifest);
    expect(report.threshold).toBe(0.4);
  });

  it('detects overlapping tools across distinct MCP servers', () => {
    const report = detectOverlap(overlappingManifest);
    expect(report.overlapCount).toBe(1);
    expect(report.pairs[0]?.similarity).toBe(1);
    expect(report.pairs[0]?.sharedTokens).toContain('issue');
    expect(report.pairs[0]?.sharedTokens).toContain('repository');
    expect(report.overlappingServerPairs).toEqual(['github <-> gitlab']);
    expect(report.estimatedReclaimableTokens).toBeGreaterThan(0);
  });

  it('does not flag two tools within the same server', () => {
    const sameServer: McpManifest = {
      servers: [
        {
          server: 'github',
          tools: [
            { name: 'list_issues', description: 'List open issues in repository.' },
            { name: 'get_issues', description: 'List open issues in repository.' },
          ],
        },
      ],
    };
    const report = detectOverlap(sameServer, { threshold: 0.2 });
    expect(report.overlapCount).toBe(0);
  });

  it('respects configurable --threshold values', () => {
    const partial: McpManifest = {
      servers: [
        { server: 's1', tools: [{ name: 'query_sql', description: 'Execute read-only SQL SELECT query.' }] },
        { server: 's2', tools: [{ name: 'query_sql', description: 'Execute SQL query and format CSV.' }] },
      ],
    };
    const strict = detectOverlap(partial, { threshold: 0.9 });
    const loose = detectOverlap(partial, { threshold: 0.25 });
    expect(strict.overlapCount).toBe(0);
    expect(loose.overlapCount).toBe(1);
  });

  it('throws on out-of-range threshold values', () => {
    expect(() => detectOverlap(overlappingManifest, { threshold: 1.5 })).toThrow();
    expect(() => detectOverlap(overlappingManifest, { threshold: -0.1 })).toThrow();
  });

  it('integrates overlap summary inside analyzeManifest for multi-server manifests', () => {
    const audit = analyzeManifest(overlappingManifest);
    expect(audit.overlap).toBeDefined();
    expect(audit.overlap?.overlapCount).toBe(1);
    expect(audit.overlap?.estimatedReclaimableTokens).toBeGreaterThan(0);
  });

  it('renders readable terminal report for overlaps and clean manifests', () => {
    const withOverlap = renderOverlapTerminal(detectOverlap(overlappingManifest));
    expect(withOverlap).toContain('Overlapping pairs:');
    expect(withOverlap).toContain('github/list_repository_issues');
    expect(withOverlap).toContain('shared:');

    const clean = renderOverlapTerminal(
      detectOverlap({
        servers: [
          { server: 'a', tools: [{ name: 'navigate_url', description: 'Open browser page.' }] },
          { server: 'b', tools: [{ name: 'post_message', description: 'Send Slack channel note.' }] },
        ],
      }),
    );
    expect(clean).toContain('No cross-server capability overlaps');
  });
});
