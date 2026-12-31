import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { analyzeManifest } from './analyzer.js';
import { renderBenchMarkdown, renderBenchTerminal, runBenchmark } from './bench.js';
import { generateCliWrapper } from './cli-generator.js';
import { diffManifests, renderDiffMarkdown, renderDiffTerminal } from './diff.js';
import { discoverMcpConfigs } from './discovery.js';
import {
  inspectDiscoveredServers,
  inspectLiveStdioServer,
  loadManifestFromFile,
} from './inspector.js';
import { DEFAULT_OVERLAP_THRESHOLD, detectOverlap, renderOverlapTerminal } from './overlap.js';
import { DEFAULT_MODEL_ID } from './pricing.js';
import {
  renderDiscoveryReport,
  renderHtmlReport,
  renderJsonReport,
  renderSlimSummary,
  renderTerminalReport,
} from './reporter.js';
import { slimManifest } from './slimmer.js';
import type { McpManifest } from './types.js';

export const CLI_VERSION = '0.2.0';

type OutputFormat = 'terminal' | 'json' | 'markdown';

const DEMO_MANIFEST: McpManifest = {
  servers: [
    {
      server: 'github',
      tools: [
        {
          name: 'create_pull_request',
          description:
            'This tool allows you to create a brand new pull request inside a GitHub repository. Make sure to carefully verify that both head and base branches already exist before calling this tool. Example: {"owner":"octocat","repo":"hello-world","title":"Fix bug","head":"fix","base":"main"}',
          inputSchema: {
            type: 'object',
            properties: {
              owner: { type: 'string', description: 'The repository owner username or organization slug on GitHub.' },
              repo: { type: 'string', description: 'The repository name without the .git suffix.' },
              title: { type: 'string', description: 'Short, descriptive pull request title shown in the GitHub UI.' },
              body: { type: 'string', description: 'Full markdown description of the changes included in this pull request.' },
              head: { type: 'string', description: 'The name of the branch where your changes are implemented.' },
              base: { type: 'string', description: 'The name of the branch you want the changes pulled into.' },
            },
            required: ['owner', 'repo', 'title', 'head', 'base'],
          },
        },
        {
          name: 'list_issues',
          description:
            'Use this tool to list issues in a GitHub repository with optional filters for state, labels, sort order, and pagination. Documentation: https://docs.github.com/rest/issues',
          inputSchema: {
            type: 'object',
            properties: {
              owner: { type: 'string', description: 'Repository owner name.' },
              repo: { type: 'string', description: 'Repository name.' },
              state: { type: 'string', enum: ['open', 'closed', 'all'] },
              per_page: { type: 'number', description: 'Number of results per page (max 100).' },
            },
            required: ['owner', 'repo'],
          },
        },
      ],
    },
    {
      server: 'playwright',
      tools: [
        {
          name: 'browser_navigate_and_snapshot',
          description:
            'Please note that this tool navigates the active browser tab to the specified URL, waits for network idle, and returns an accessibility snapshot tree of the rendered DOM.',
          inputSchema: {
            type: 'object',
            properties: {
              url: { type: 'string', description: 'Fully qualified HTTP or HTTPS URL to navigate the active browser tab to.' },
              waitUntil: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle', 'commit'] },
            },
            required: ['url'],
          },
        },
      ],
    },
  ],
};

interface ParsedArgs {
  command: string;
  positionals: string[];
  json: boolean;
  live: boolean;
  liveCmd?: string;
  dryRun: boolean;
  help: boolean;
  version: boolean;
  maxTokens?: number;
  failOnRegression?: number;
  threshold?: number;
  iterations?: number;
  format: OutputFormat;
  model: string;
  out?: string;
  server?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = {
    command: '',
    positionals: [],
    json: false,
    live: false,
    dryRun: false,
    help: false,
    version: false,
    format: 'terminal',
    model: DEFAULT_MODEL_ID,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--json') {
      args.json = true;
      args.format = 'json';
    } else if (token === '--live') {
      args.live = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('-') && next.includes(' ')) {
        args.liveCmd = argv[++i]!;
      }
    } else if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--version' || token === '-v') {
      args.version = true;
    } else if (token === '--max-tokens' && argv[i + 1]) {
      const val = Number.parseInt(argv[++i]!, 10);
      if (Number.isNaN(val) || val < 0) {
        throw new Error('--max-tokens must be a non-negative integer.');
      }
      args.maxTokens = val;
    } else if (token === '--fail-on-regression' && argv[i + 1]) {
      const val = Number.parseInt(argv[++i]!, 10);
      if (Number.isNaN(val) || val < 0) {
        throw new Error('--fail-on-regression must be a non-negative integer.');
      }
      args.failOnRegression = val;
    } else if (token === '--threshold' && argv[i + 1]) {
      const val = Number.parseFloat(argv[++i]!);
      if (Number.isNaN(val) || val < 0 || val > 1) {
        throw new Error('--threshold must be a number between 0 and 1.');
      }
      args.threshold = val;
    } else if (token === '--iterations' && argv[i + 1]) {
      const val = Number.parseInt(argv[++i]!, 10);
      if (Number.isNaN(val) || val < 1) {
        throw new Error('--iterations must be a positive integer.');
      }
      args.iterations = val;
    } else if (token === '--format' && argv[i + 1]) {
      const fmt = argv[++i]!.toLowerCase();
      if (fmt !== 'terminal' && fmt !== 'json' && fmt !== 'markdown') {
        throw new Error(`Invalid --format "${fmt}". Expected terminal, json, or markdown.`);
      }
      args.format = fmt;
      if (fmt === 'json') args.json = true;
    } else if (token === '--model' && argv[i + 1]) {
      args.model = argv[++i]!;
    } else if (token === '--out' && argv[i + 1]) {
      args.out = argv[++i]!;
    } else if (token === '--server' && argv[i + 1]) {
      args.server = argv[++i]!;
    } else if (!args.command && !token.startsWith('-')) {
      args.command = token;
    } else if (!token.startsWith('-')) {
      args.positionals.push(token);
    } else {
      throw new Error(`Unknown flag: ${token}`);
    }
  }

  return args;
}

function printHelp(): void {
  console.log(`mcp-diet v${CLI_VERSION} — Audit, slim, diff & benchmark MCP server token bloat

Usage:
  mcp-diet <command> [file] [options]

Commands:
  audit [file]              Audit token usage, anti-patterns, grade, overlap & cost
  check [file]              CI gate — exits 1 if total tokens exceed --max-tokens
  diff <before> <after>     Compare two manifests with token/cost deltas & PR gate
  overlap [file]            Detect overlapping tool capabilities across MCP servers
  bench [file]              Benchmark audit/slim/CLI-wrapper latency & savings
  slim [file]               Deterministically compact verbose descriptions & schemas
  to-cli [file]             Generate a Node.js CLI dispatcher stub & <150-token skill
  report [file]             Generate a self-contained offline dark HTML audit report
  discover                  Scan IDE MCP configs (env secrets automatically redacted)
  demo                      Run an audit against a built-in realistic sample stack

Options:
  --json                    Emit machine-readable JSON output
  --format <fmt>            Output format: terminal | json | markdown
  --live [cmd]              Introspect discovered stdio MCP servers (or explicit cmd)
  --max-tokens <n>          Token budget threshold for \`check\` (exit 1 if exceeded)
  --fail-on-regression <n>  Exit 1 in \`diff\` when net token delta exceeds <n>
  --threshold <0..1>        Jaccard similarity threshold for \`overlap\` (default: 0.4)
  --iterations <n>          Benchmark iterations for \`bench\` (default: 5)
  --model <id>              Pricing model (claude-sonnet-4, claude-opus-4, gpt-4o, o3, gemini-2.5-pro, gemini-2.5-flash)
  --out <path>              Output file or directory path
  --server <name>           Target a specific server name (for \`to-cli\`)
  --dry-run                 Preview slimmed/report output without writing files
  -h, --help                Show help
  -v, --version             Show version`);
}

function parseCommandLine(cmdStr: string): { command: string; args: string[] } {
  const parts = cmdStr.trim().match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  const cleaned = parts.map((p) => p.replace(/^"|"$/g, ''));
  return { command: cleaned[0] ?? cmdStr, args: cleaned.slice(1) };
}

async function resolveManifest(args: ParsedArgs): Promise<McpManifest> {
  if (args.liveCmd) {
    const { command, args: cmdArgs } = parseCommandLine(args.liveCmd);
    const server = await inspectLiveStdioServer({ command, args: cmdArgs });
    return { servers: [server] };
  }

  if (args.live) {
    const configs = discoverMcpConfigs();
    const servers = configs.flatMap((c) => c.servers);
    if (servers.length === 0) {
      throw new Error('No MCP servers discovered for --live introspection.');
    }
    const { manifest, errors } = await inspectDiscoveredServers(servers);
    if (manifest.servers.length === 0) {
      const firstErr = errors[0]?.error ?? 'unknown error';
      throw new Error(`Live introspection failed for all discovered servers: ${firstErr}`);
    }
    return manifest;
  }

  const target = args.positionals[0];
  if (!target) {
    throw new Error(`Command "${args.command}" requires a JSON manifest path (or --live).`);
  }
  const abs = resolve(target);
  if (!existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  return loadManifestFromFile(abs);
}

export async function runCli(argv: string[]): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  if (args.version) {
    console.log(CLI_VERSION);
    return 0;
  }

  if (args.help || !args.command) {
    printHelp();
    return 0;
  }

  try {
    switch (args.command) {
      case 'demo': {
        const report = analyzeManifest(DEMO_MANIFEST, {
          model: args.model,
          maxTokens: args.maxTokens,
        });
        console.log(args.json ? renderJsonReport(report) : renderTerminalReport(report));
        return 0;
      }

      case 'discover': {
        const configs = discoverMcpConfigs();
        console.log(args.json ? JSON.stringify(configs, null, 2) : renderDiscoveryReport(configs));
        return 0;
      }

      case 'audit': {
        const manifest = await resolveManifest(args);
        const report = analyzeManifest(manifest, {
          model: args.model,
          maxTokens: args.maxTokens,
        });
        console.log(args.json ? renderJsonReport(report) : renderTerminalReport(report));
        return 0;
      }

      case 'check': {
        const manifest = await resolveManifest(args);
        const report = analyzeManifest(manifest, {
          model: args.model,
          maxTokens: args.maxTokens,
        });
        console.log(args.json ? renderJsonReport(report) : renderTerminalReport(report));
        if (args.maxTokens !== undefined && report.totalTokens > args.maxTokens) {
          console.error(
            `Budget exceeded: ${report.totalTokens} > ${args.maxTokens} tokens.`,
          );
          return 1;
        }
        return 0;
      }

      case 'diff': {
        const beforePath = args.positionals[0];
        const afterPath = args.positionals[1];
        if (!beforePath || !afterPath) {
          throw new Error('Command "diff" requires two manifest paths: mcp-diet diff <before> <after>');
        }
        const beforeAbs = resolve(beforePath);
        const afterAbs = resolve(afterPath);
        if (!existsSync(beforeAbs)) throw new Error(`File not found: ${beforeAbs}`);
        if (!existsSync(afterAbs)) throw new Error(`File not found: ${afterAbs}`);

        const beforeManifest = loadManifestFromFile(beforeAbs);
        const afterManifest = loadManifestFromFile(afterAbs);
        const report = diffManifests(beforeManifest, afterManifest, {
          model: args.model,
          failOnRegression: args.failOnRegression,
        });

        const output =
          args.format === 'json'
            ? JSON.stringify(report, null, 2)
            : args.format === 'markdown'
              ? renderDiffMarkdown(report)
              : renderDiffTerminal(report);

        if (args.out && !args.dryRun) {
          writeFileSync(resolve(args.out), output + '\n', 'utf8');
        }
        console.log(output);

        if (report.regressionFailed) {
          console.error(
            `Regression gate failed: +${report.deltaTokens} > +${report.failOnRegression} tokens.`,
          );
          return 1;
        }
        return 0;
      }

      case 'overlap': {
        const manifest = await resolveManifest(args);
        const report = detectOverlap(manifest, {
          threshold: args.threshold ?? DEFAULT_OVERLAP_THRESHOLD,
        });
        console.log(
          args.format === 'json'
            ? JSON.stringify(report, null, 2)
            : renderOverlapTerminal(report),
        );
        return 0;
      }

      case 'bench': {
        const manifest = await resolveManifest(args);
        const sourceLabel = args.liveCmd ?? args.positionals[0] ?? 'live';
        const report = runBenchmark(manifest, {
          iterations: args.iterations,
          model: args.model,
          source: sourceLabel,
        });
        const output =
          args.format === 'json'
            ? JSON.stringify(report, null, 2)
            : args.format === 'markdown'
              ? renderBenchMarkdown(report)
              : renderBenchTerminal(report);

        if (args.out && !args.dryRun) {
          writeFileSync(resolve(args.out), output + '\n', 'utf8');
        }
        console.log(output);
        return 0;
      }

      case 'slim': {
        const manifest = await resolveManifest(args);
        const result = slimManifest(manifest);
        if (args.out && !args.dryRun) {
          const outPath = resolve(args.out);
          writeFileSync(outPath, JSON.stringify(result.manifest, null, 2) + '\n', 'utf8');
        }
        if (args.json) {
          console.log(
            JSON.stringify(
              {
                beforeTokens: result.beforeTokens,
                afterTokens: result.afterTokens,
                savedTokens: result.savedTokens,
                percentSaved: result.percentSaved,
                changes: result.changes,
                manifest: result.manifest,
              },
              null,
              2,
            ),
          );
        } else {
          console.log(renderSlimSummary(result, args.dryRun || !args.out));
        }
        return 0;
      }

      case 'to-cli': {
        const manifest = await resolveManifest(args);
        const targets = args.server
          ? manifest.servers.filter((s) => s.server === args.server)
          : manifest.servers;
        if (targets.length === 0) {
          throw new Error(
            args.server
              ? `Server "${args.server}" not found in manifest.`
              : 'Manifest contains no servers.',
          );
        }
        const generated = targets.map(generateCliWrapper);
        if (args.out && !args.dryRun) {
          const outDir = resolve(args.out);
          mkdirSync(outDir, { recursive: true });
          for (const g of generated) {
            writeFileSync(join(outDir, g.scriptFilename), g.scriptContent, 'utf8');
            writeFileSync(join(outDir, g.skillFilename), g.skillContent, 'utf8');
          }
        }
        if (args.json) {
          console.log(JSON.stringify(generated, null, 2));
        } else {
          for (const g of generated) {
            console.log(
              `${g.server}: ${g.originalTokens} tok -> ${g.skillTokens} tok skill (${g.reductionFactor}x smaller) [${g.scriptFilename}, ${g.skillFilename}]`,
            );
          }
        }
        return 0;
      }

      case 'report': {
        const manifest = await resolveManifest(args);
        const report = analyzeManifest(manifest, {
          model: args.model,
          maxTokens: args.maxTokens,
        });
        const html = renderHtmlReport(report);
        const outPath = resolve(args.out ?? 'mcp-diet-report.html');
        if (!args.dryRun) {
          writeFileSync(outPath, html, 'utf8');
          console.log(`HTML report written to ${outPath}`);
        } else {
          console.log(html);
        }
        return 0;
      }

      default:
        console.error(`Unknown command: ${args.command}`);
        printHelp();
        return 2;
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

// Run when invoked directly via Node / bin shim
runCli(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
