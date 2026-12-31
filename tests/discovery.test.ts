import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  REDACTED_VALUE,
  discoverMcpConfigs,
  getCandidateConfigPaths,
  parseConfigContent,
  redactEnv,
} from '../src/discovery.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-diet-disc-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('discovery', () => {
  it('redacts secret-named env keys', () => {
    const env = redactEnv({
      GITHUB_TOKEN: 'my-secret',
      OPENAI_API_KEY: 'abc',
      DB_PASSWORD: 'pw',
      SLACK_AUTH: 'xyz',
      LOG_LEVEL: 'info',
    });
    expect(env?.['GITHUB_TOKEN']).toBe(REDACTED_VALUE);
    expect(env?.['OPENAI_API_KEY']).toBe(REDACTED_VALUE);
    expect(env?.['DB_PASSWORD']).toBe(REDACTED_VALUE);
    expect(env?.['SLACK_AUTH']).toBe(REDACTED_VALUE);
    expect(env?.['LOG_LEVEL']).toBe('info');
  });

  it('redacts secret-shaped values even under benign key names', () => {
    const env = redactEnv({
      CONFIG_A: 'ghp_1234567890abcdef123456',
      CONFIG_B: 'sk-1234567890abcdef123456',
      CONFIG_C: 'xoxb-1234567890-abcdef',
      CONFIG_D: 'postgres://admin:supersecret@db.local:5432/app',
      CONFIG_E: 'plain-value',
    });
    expect(env?.['CONFIG_A']).toBe(REDACTED_VALUE);
    expect(env?.['CONFIG_B']).toBe(REDACTED_VALUE);
    expect(env?.['CONFIG_C']).toBe(REDACTED_VALUE);
    expect(env?.['CONFIG_D']).toBe(REDACTED_VALUE);
    expect(env?.['CONFIG_E']).toBe('plain-value');
  });

  it('returns undefined when env is undefined', () => {
    expect(redactEnv(undefined)).toBeUndefined();
  });

  it('parses standard mcpServers config shape and redacts env', () => {
    const parsed = parseConfigContent(
      {
        mcpServers: {
          github: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-github'],
            env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_verysecret123456', REGION: 'eu' },
          },
        },
      },
      'Cursor',
      '/tmp/mcp.json',
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.name).toBe('github');
    expect(parsed[0]!.env?.['GITHUB_PERSONAL_ACCESS_TOKEN']).toBe(REDACTED_VALUE);
    expect(parsed[0]!.env?.['REGION']).toBe('eu');
  });

  it('parses VS Code servers config shape', () => {
    const parsed = parseConfigContent(
      {
        servers: {
          docs: { url: 'https://example.com/mcp', type: 'http' },
        },
      },
      'VS Code',
      '/tmp/.vscode/mcp.json',
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.url).toBe('https://example.com/mcp');
  });

  it('includes expected IDE candidate config paths', () => {
    const paths = getCandidateConfigPaths('/proj', '/home/user').map((c) => c.path);
    expect(paths.some((p) => p.endsWith('.mcp.json'))).toBe(true);
    expect(paths.some((p) => p.includes('.cursor'))).toBe(true);
    expect(paths.some((p) => p.includes('.vscode'))).toBe(true);
    expect(paths.some((p) => p.includes('claude_desktop_config.json'))).toBe(true);
    expect(paths.some((p) => p.includes('antigravity'))).toBe(true);
  });

  it('discovers valid configs and ignores malformed JSON files', () => {
    const dir = makeTempDir();
    const validPath = join(dir, '.mcp.json');
    const badPath = join(dir, 'mcp.json');
    writeFileSync(
      validPath,
      JSON.stringify({
        mcpServers: { demo: { command: 'node', args: ['server.js'], env: { API_KEY: 'secret' } } },
      }),
    );
    writeFileSync(badPath, '{not valid json');

    const results = discoverMcpConfigs({ cwd: dir, home: join(dir, 'empty-home') });
    expect(results).toHaveLength(1);
    expect(results[0]!.servers[0]!.env?.['API_KEY']).toBe(REDACTED_VALUE);
  });
});
