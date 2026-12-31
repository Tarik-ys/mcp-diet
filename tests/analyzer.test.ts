import { describe, expect, it } from 'vitest';
import { analyzeManifest, computeDietGrade } from '../src/analyzer.js';
import type { McpManifest } from '../src/types.js';

describe('analyzer', () => {
  it('detects OVERSIZED_DESCRIPTION', () => {
    const manifest: McpManifest = {
      servers: [
        {
          server: 's',
          tools: [
            {
              name: 'huge_desc',
              description: Array.from({ length: 40 }, () => 'verbose explanation words').join(' '),
              inputSchema: { type: 'object', properties: { a: { type: 'string' } } },
            },
          ],
        },
      ],
    };
    const report = analyzeManifest(manifest);
    expect(report.findings.some((f) => f.rule === 'OVERSIZED_DESCRIPTION')).toBe(true);
  });

  it('detects VERBOSE_PARAM_DOCS', () => {
    const manifest: McpManifest = {
      servers: [
        {
          server: 's',
          tools: [
            {
              name: 'verbose_param',
              description: 'Short.',
              inputSchema: {
                type: 'object',
                properties: {
                  query: {
                    type: 'string',
                    description: Array.from({ length: 20 }, () => 'detailed parameter text').join(' '),
                  },
                },
              },
            },
          ],
        },
      ],
    };
    const report = analyzeManifest(manifest);
    expect(report.findings.some((f) => f.rule === 'VERBOSE_PARAM_DOCS')).toBe(true);
  });

  it('detects DEEP_NESTED_SCHEMA', () => {
    const manifest: McpManifest = {
      servers: [
        {
          server: 's',
          tools: [
            {
              name: 'deep',
              description: 'Nested.',
              inputSchema: {
                type: 'object',
                properties: {
                  a: {
                    type: 'object',
                    properties: {
                      b: {
                        type: 'object',
                        properties: {
                          c: {
                            type: 'object',
                            properties: { d: { type: 'string' } },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      ],
    };
    const report = analyzeManifest(manifest);
    expect(report.findings.some((f) => f.rule === 'DEEP_NESTED_SCHEMA')).toBe(true);
  });

  it('detects HUGE_ENUM_LIST', () => {
    const manifest: McpManifest = {
      servers: [
        {
          server: 's',
          tools: [
            {
              name: 'enums',
              description: 'Huge enum.',
              inputSchema: {
                type: 'object',
                properties: {
                  lang: {
                    type: 'string',
                    enum: Array.from({ length: 20 }, (_, i) => `lang_${i}`),
                  },
                },
              },
            },
          ],
        },
      ],
    };
    const report = analyzeManifest(manifest);
    expect(report.findings.some((f) => f.rule === 'HUGE_ENUM_LIST')).toBe(true);
  });

  it('detects UNCONSTRAINED_SCHEMA', () => {
    const manifest: McpManifest = {
      servers: [
        {
          server: 's',
          tools: [
            {
              name: 'freeform',
              description: 'Accepts anything.',
              inputSchema: { type: 'object' },
            },
          ],
        },
      ],
    };
    const report = analyzeManifest(manifest);
    expect(report.findings.some((f) => f.rule === 'UNCONSTRAINED_SCHEMA')).toBe(true);
  });

  it('detects SERVER_BUDGET_EXCEEDED and CLI_CANDIDATE', () => {
    const tools = Array.from({ length: 12 }, (_, i) => ({
      name: `tool_${i}`,
      description: Array.from({ length: 25 }, () => 'verbose server tool description').join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          p1: { type: 'string', description: 'First param description text.' },
          p2: { type: 'string', description: 'Second param description text.' },
        },
      },
    }));
    const report = analyzeManifest({ servers: [{ server: 'heavy', tools }] });
    expect(report.findings.some((f) => f.rule === 'SERVER_BUDGET_EXCEEDED')).toBe(true);
    expect(report.findings.some((f) => f.rule === 'CLI_CANDIDATE')).toBe(true);
  });

  it('detects DUPLICATE_TOOL_NAMES across servers', () => {
    const report = analyzeManifest({
      servers: [
        { server: 'a', tools: [{ name: 'search', description: 'Search A.' }] },
        { server: 'b', tools: [{ name: 'search', description: 'Search B.' }] },
      ],
    });
    expect(report.findings.some((f) => f.rule === 'DUPLICATE_TOOL_NAMES')).toBe(true);
  });

  it('computes Diet Grades from A+ to F monotonically', () => {
    expect(computeDietGrade(200, { errors: 0, warnings: 0 })).toBe('A+');
    expect(computeDietGrade(1500, { errors: 0, warnings: 1 })).toBe('A');
    expect(computeDietGrade(3000, { errors: 0, warnings: 2 })).toBe('B');
    expect(computeDietGrade(4500, { errors: 1, warnings: 2 })).toBe('C');
    expect(computeDietGrade(5000, { errors: 2, warnings: 1 })).toBe('D');
    expect(computeDietGrade(15000, { errors: 5, warnings: 10 })).toBe('F');
  });

  it('returns CLI savings estimate in 10-25x range', () => {
    const report = analyzeManifest({
      servers: [
        {
          server: 's',
          tools: Array.from({ length: 10 }, (_, i) => ({
            name: `op_${i}`,
            description: 'Perform a repository operation with detailed options and filters.',
            inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
          })),
        },
      ],
    });
    expect(report.cliSavingsEstimate.factorMin).toBe(10);
    expect(report.cliSavingsEstimate.factorMax).toBe(25);
    expect(report.cliSavingsEstimate.percentSavedMax).toBeGreaterThanOrEqual(
      report.cliSavingsEstimate.percentSavedMin,
    );
  });
});
