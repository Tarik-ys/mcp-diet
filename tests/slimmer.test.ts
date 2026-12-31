import { describe, expect, it } from 'vitest';
import { loadManifestFromFile } from '../src/inspector.js';
import { slimDescription, slimManifest } from '../src/slimmer.js';
import { resolve } from 'node:path';

describe('slimmer', () => {
  it('strips boilerplate openers from descriptions', () => {
    const out = slimDescription('This tool allows you to list all open issues in a repository.');
    expect(out.toLowerCase()).not.toContain('this tool allows you to');
    expect(out.toLowerCase()).toContain('list all open issues');
  });

  it('strips fenced code blocks, examples, and bare URLs', () => {
    const raw =
      'Create a pull request.\n\nDocumentation: https://docs.github.com/rest/pulls\n\nExample:\n```json\n{"owner":"octocat"}\n```';
    const out = slimDescription(raw);
    expect(out).not.toContain('https://');
    expect(out).not.toContain('```');
    expect(out).not.toContain('octocat');
  });

  it('converts markdown links to plain labels', () => {
    const out = slimDescription('Read the [API guide](https://example.com/docs) carefully.');
    expect(out).toContain('API guide');
    expect(out).not.toContain('https://example.com');
  });

  it('removes property-level titles and examples while preserving semantics', () => {
    const result = slimManifest({
      servers: [
        {
          server: 'demo',
          tools: [
            {
              name: 'create_item',
              description: 'Use this tool to create an item. Example: {"name":"x"}',
              inputSchema: {
                type: 'object',
                properties: {
                  name: {
                    type: 'string',
                    title: 'Item Name',
                    examples: ['foo', 'bar'],
                    description: 'Please simply provide the name of the item in order to create it.',
                  },
                  kind: {
                    type: 'string',
                    enum: ['alpha', 'beta'],
                  },
                },
                required: ['name'],
              },
            },
          ],
        },
      ],
    });

    const tool = result.manifest.servers[0]!.tools[0]!;
    expect(tool.name).toBe('create_item');
    expect(tool.inputSchema?.required).toEqual(['name']);
    expect(tool.inputSchema?.properties?.['name']?.type).toBe('string');
    expect(tool.inputSchema?.properties?.['name']?.title).toBeUndefined();
    expect(tool.inputSchema?.properties?.['name']?.examples).toBeUndefined();
    expect(tool.inputSchema?.properties?.['kind']?.enum).toEqual(['alpha', 'beta']);
    expect(result.savedTokens).toBeGreaterThan(0);
    expect(result.percentSaved).toBeGreaterThan(0);
  });

  it('is strictly idempotent: slim(slim(x)) === slim(x)', () => {
    const manifest = loadManifestFromFile(resolve('examples/bloated-mcp-tools.json'));
    const pass1 = slimManifest(manifest);
    const pass2 = slimManifest(pass1.manifest);
    expect(pass2.manifest).toEqual(pass1.manifest);
    expect(pass2.savedTokens).toBe(0);
    expect(pass2.changes).toHaveLength(0);
  });

  it('achieves meaningful savings on bloated-mcp-tools.json', () => {
    const manifest = loadManifestFromFile(resolve('examples/bloated-mcp-tools.json'));
    const res = slimManifest(manifest);
    expect(res.afterTokens).toBeLessThan(res.beforeTokens);
    expect(res.percentSaved).toBeGreaterThan(15);
  });

  it('capitalizes sentence starts after stripping mid-sentence filler', () => {
    const out = slimDescription(
      'Create a pull request in a repository. Please make sure to verify both branches exist.',
    );
    expect(out).toBe('Create a pull request in a repository. Verify both branches exist.');
  });

  it('handles empty description gracefully', () => {
    expect(slimDescription('')).toBe('');
  });
});
