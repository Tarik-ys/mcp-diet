import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { analyzeManifest } from './analyzer.js';
import { generateCliWrapper } from './cli-generator.js';
import { discoverMcpConfigs } from './discovery.js';
import { inspectDiscoveredServers, loadManifestFromFile } from './inspector.js';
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

export const CLI_VERSION = '0.1.0';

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
  dryRun: boolean;
  help: boolean;
  version: boolean;
  maxTokens?: number;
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
    model: DEFAULT_MODEL_ID,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--json') {
      args.json = true;
    } else if (token === '--live') {
      args.live = true;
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
  console.log(`mcp-diet v${CLI_VERSION} — Audit, slim & benchmark MCP server token bloat

Usage:
  mcp-diet <command> [file] [options]

Commands:
  audit [file]      Audit token usage, anti-patterns, grade & cost breakdown
  check [file]      CI gate — exits 1 if total tokens exceed --max-tokens
  slim [file]       Deterministically compact verbose descriptions & schema bloat
  to-cli [file]     Generate a Node.js CLI dispatcher stub & <150-token skill doc
  report [file]     Generate a self-contained offline dark HTML audit report
  discover          Scan IDE MCP configs (env secrets automatically redacted)
  demo              Run an audit against a built-in realistic sample stack

Options:
  --json            Emit machine-readable JSON output
  --live            Introspect discovered stdio MCP servers over JSON-RPC 2.0
  --max-tokens <n>  Token budget threshold for \`check\` (exit 1 if exceeded)
  --model <id>      Pricing model (claude-sonnet-4, claude-opus-4, gpt-4o, o3, gemini-2.5-pro, gemini-2.5-flash)
  --out <path>      Output file or directory path
  --server <name>   Target a specific server name (for \`to-cli\`)
  --dry-run         Preview slimmed output without writing files
  -h, --help        Show help
  -v, --version     Show version`);
}

async function resolveManifest(args: ParsedArgs): Promise<McpManifest> {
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
