import { describe, expect, it } from 'vitest';
import { estimateJsonTokens, estimateTextTokens, estimateToolTokens } from '../src/tokenizer.js';

describe('tokenizer', () => {
  it('returns 0 for empty string', () => {
    expect(estimateTextTokens('')).toBe(0);
  });

  it('estimates short English prose reasonably', () => {
    const tokens = estimateTextTokens('Create a new pull request in a repository.');
    expect(tokens).toBeGreaterThanOrEqual(7);
    expect(tokens).toBeLessThanOrEqual(15);
  });

  it('splits camelCase and snake_case identifiers', () => {
    const camel = estimateTextTokens('browserNavigateAndSnapshot');
    const snake = estimateTextTokens('browser_navigate_and_snapshot');
    expect(camel).toBeGreaterThanOrEqual(3);
    expect(snake).toBeGreaterThanOrEqual(3);
  });

  it('penalizes URLs more than simple words', () => {
    const urlTokens = estimateTextTokens('https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request');
    expect(urlTokens).toBeGreaterThanOrEqual(15);
  });

  it('handles fenced code blocks', () => {
    const fenced = estimateTextTokens('Example:\n```json\n{"owner":"octocat","repo":"hello"}\n```');
    expect(fenced).toBeGreaterThanOrEqual(10);
  });

  it('returns 0 for null or undefined JSON values', () => {
    expect(estimateJsonTokens(null)).toBe(0);
    expect(estimateJsonTokens(undefined)).toBe(0);
  });

  it('returns 1 for JSON primitives', () => {
    expect(estimateJsonTokens(42)).toBe(1);
    expect(estimateJsonTokens(true)).toBe(1);
    expect(estimateJsonTokens(false)).toBe(1);
  });

  it('scales monotonically with schema size', () => {
    const small = estimateJsonTokens({ type: 'object', properties: { a: { type: 'string' } } });
    const large = estimateJsonTokens({
      type: 'object',
      properties: {
        a: { type: 'string', description: 'First parameter with plenty of descriptive prose.' },
        b: { type: 'number', description: 'Second parameter with additional details and bounds.' },
        c: { type: 'boolean', description: 'Third parameter toggling optional runtime behavior.' },
      },
    });
    expect(large).toBeGreaterThan(small * 2);
  });

  it('computes tool token breakdown summing to total', () => {
    const breakdown = estimateToolTokens({
      name: 'list_issues',
      description: 'List issues for a repository.',
      inputSchema: {
        type: 'object',
        properties: { owner: { type: 'string' } },
        required: ['owner'],
      },
    });
    expect(breakdown.nameTokens).toBeGreaterThan(0);
    expect(breakdown.descriptionTokens).toBeGreaterThan(0);
    expect(breakdown.schemaTokens).toBeGreaterThan(0);
    expect(breakdown.total).toBe(
      breakdown.nameTokens + breakdown.descriptionTokens + breakdown.schemaTokens + 6,
    );
  });
});
