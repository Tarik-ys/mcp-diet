import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeManifest } from '../src/analyzer.js';
import {
  renderDiscoveryReport,
  renderHtmlReport,
  renderJsonReport,
  renderSlimSummary,
  renderTerminalReport,
} from '../src/reporter.js';
import { slimManifest } from '../src/slimmer.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-diet-cli-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const SAMPLE_MANIFEST = {
  servers: [
    {
      server: 'test<srv>',
      tools: [
        {
          name: 'op_one',
          description: 'This tool allows you to run op one. Example: {"x":1}',
          inputSchema: {
            type: 'object',
            properties: { x: { type: 'string', description: 'Value.' } },
          },
        },
      ],
    },
  ],
};

describe('reporter', () => {
  it('renders terminal report with ASCII bar and summary metrics', () => {
    const report = analyzeManifest(SAMPLE_MANIFEST, { maxTokens: 500 });
    const out = renderTerminalReport(report);
    expect(out).toContain('mcp-diet audit');
    expect(out).toContain('Budget gate: PASS');
    expect(out).toContain('[');
  });

  it('renders valid JSON report', () => {
    const report = analyzeManifest(SAMPLE_MANIFEST);
    const parsed = JSON.parse(renderJsonReport(report));
    expect(parsed.totalTools).toBe(1);
    expect(parsed.grade).toBeDefined();
  });

  it('renders flat-dark offline HTML report with Tarik-ys palette and HTML escaping', () => {
    const report = analyzeManifest(SAMPLE_MANIFEST);
    const html = renderHtmlReport(report);
    expect(html).toContain('#09090b');
    expect(html).toContain('#111114');
    expect(html).toContain('#27272a');
    expect(html).toContain('#f4f4f5');
    expect(html).toContain('test&lt;srv&gt;');
    expect(html).not.toContain('test<srv>');
  });

  it('renders slim summary', () => {
    const res = slimManifest(SAMPLE_MANIFEST);
    const out = renderSlimSummary(res, true);
    expect(out).toContain('(dry-run)');
    expect(out).toContain('Before:');
    expect(out).toContain('After:');
  });

  it('renders empty and populated discovery reports', () => {
    expect(renderDiscoveryReport([])).toContain('No MCP configuration files');
    const out = renderDiscoveryReport([
      {
        ide: 'Cursor',
        path: '/x/.cursor/mcp.json',
        servers: [
          {
            name: 'gh',
            command: 'npx',
            args: ['server-gh'],
            env: { TOKEN: '***REDACTED***' },
            ide: 'Cursor',
            sourcePath: '/x/.cursor/mcp.json',
          },
        ],
      },
    ]);
    expect(out).toContain('***REDACTED***');
    expect(out).toContain('server-gh');
  });
});

describe('cli (dist/cli.js)', () => {
  const cliPath = resolve('dist/cli.js');
  const examplePath = resolve('examples/bloated-mcp-tools.json');

  function runCli(args: string[]) {
    return spawnSync(process.execPath, [cliPath, ...args], {
      encoding: 'utf8',
    });
  }

  it('prints version with --version', () => {
    if (!existsSync(cliPath)) return;
    const res = runCli(['--version']);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe('0.1.0');
  });

  it('prints help with --help', () => {
    if (!existsSync(cliPath)) return;
    const res = runCli(['--help']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('audit');
    expect(res.stdout).toContain('check');
    expect(res.stdout).toContain('slim');
    expect(res.stdout).toContain('to-cli');
    expect(res.stdout).toContain('report');
    expect(res.stdout).toContain('discover');
    expect(res.stdout).toContain('demo');
  });

  it('runs demo command cleanly', () => {
    if (!existsSync(cliPath)) return;
    const res = runCli(['demo', '--json']);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.totalTools).toBe(3);
  });

  it('runs audit on example file', () => {
    if (!existsSync(cliPath)) return;
    const res = runCli(['audit', examplePath, '--json']);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.totalServers).toBe(4);
    expect(parsed.totalTokens).toBeGreaterThan(500);
  });

  it('exits 0 when check passes budget and 1 when exceeded', () => {
    if (!existsSync(cliPath)) return;
    const pass = runCli(['check', examplePath, '--max-tokens', '99999']);
    expect(pass.status).toBe(0);
    const fail = runCli(['check', examplePath, '--max-tokens', '10']);
    expect(fail.status).toBe(1);
    expect(fail.stderr).toContain('Budget exceeded');
  });

  it('runs slim --dry-run and writes with --out', () => {
    if (!existsSync(cliPath)) return;
    const dry = runCli(['slim', examplePath, '--dry-run', '--json']);
    expect(dry.status).toBe(0);
    const parsed = JSON.parse(dry.stdout);
    expect(parsed.savedTokens).toBeGreaterThan(0);

    const dir = makeTempDir();
    const outFile = join(dir, 'slimmed.json');
    const write = runCli(['slim', examplePath, '--out', outFile]);
    expect(write.status).toBe(0);
    expect(existsSync(outFile)).toBe(true);
  });

  it('runs to-cli and outputs script + skill files', () => {
    if (!existsSync(cliPath)) return;
    const dir = makeTempDir();
    const res = runCli(['to-cli', examplePath, '--server', 'github', '--out', dir]);
    expect(res.status).toBe(0);
    expect(existsSync(join(dir, 'github-cli.mjs'))).toBe(true);
    expect(existsSync(join(dir, 'github-SKILL.md'))).toBe(true);
  });

  it('runs report and writes self-contained HTML', () => {
    if (!existsSync(cliPath)) return;
    const dir = makeTempDir();
    const outHtml = join(dir, 'report.html');
    const res = runCli(['report', examplePath, '--out', outHtml]);
    expect(res.status).toBe(0);
    expect(readFileSync(outHtml, 'utf8')).toContain('mcp-diet Audit Report');
  });

  it('exits 2 on unknown command or flag', () => {
    if (!existsSync(cliPath)) return;
    expect(runCli(['unknown-cmd']).status).toBe(2);
    expect(runCli(['demo', '--nope']).status).toBe(2);
  });
});
