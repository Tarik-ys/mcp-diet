import { existsSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import type { DiscoveredConfig, McpServerConfig } from './types.js';

export const REDACTED_VALUE = '***REDACTED***';

const SENSITIVE_KEY_PATTERN =
  /(key|token|secret|password|passphrase|credential|auth|bearer|private|cookie|session|webhook|dsn|connection_string)/i;

const SENSITIVE_VALUE_PATTERN =
  /^(gh[pousr]_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9_\-]{10,}|xox[baprs]-[A-Za-z0-9\-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_\-]{20,}|Bearer\s+\S+)/;

/**
 * Redacts sensitive environment variable values before returning or logging configs.
 * To prevent accidental secret leakage, known secret-shaped values are redacted
 * regardless of key name, and secret-named keys are always redacted.
 */
export function redactEnv(env: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (!env || typeof env !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    const strVal = typeof v === 'string' ? v : String(v ?? '');
    if (
      SENSITIVE_KEY_PATTERN.test(k) ||
      SENSITIVE_VALUE_PATTERN.test(strVal) ||
      /^[a-z]+:\/\/[^:\s]+:[^@\s]+@/i.test(strVal)
    ) {
      out[k] = REDACTED_VALUE;
    } else {
      out[k] = strVal;
    }
  }
  return out;
}

interface CandidatePath {
  ide: string;
  path: string;
}

/**
 * Returns standard MCP configuration file paths across popular AI coding IDEs
 * for both the given project directory and the user's home directory.
 */
export function getCandidateConfigPaths(cwd: string = process.cwd(), home: string = homedir()): CandidatePath[] {
  const candidates: CandidatePath[] = [
    { ide: 'Project (.mcp.json)', path: join(cwd, '.mcp.json') },
    { ide: 'Project (mcp.json)', path: join(cwd, 'mcp.json') },
    { ide: 'Cursor (Project)', path: join(cwd, '.cursor', 'mcp.json') },
    { ide: 'VS Code (Project)', path: join(cwd, '.vscode', 'mcp.json') },
    { ide: 'Cursor (Global)', path: join(home, '.cursor', 'mcp.json') },
    { ide: 'Windsurf (Global)', path: join(home, '.codeium', 'windsurf', 'mcp_config.json') },
    { ide: 'Windsurf (Home)', path: join(home, '.windsurf', 'mcp_config.json') },
    { ide: 'Gemini / Antigravity', path: join(home, '.gemini', 'antigravity', 'mcp_config.json') },
    { ide: 'Claude Code (Global)', path: join(home, '.claude', 'mcp.json') },
  ];

  const os = platform();
  if (os === 'win32') {
    const appData = process.env['APPDATA'] ?? join(home, 'AppData', 'Roaming');
    candidates.push({
      ide: 'Claude Desktop',
      path: join(appData, 'Claude', 'claude_desktop_config.json'),
    });
  } else if (os === 'darwin') {
    candidates.push({
      ide: 'Claude Desktop',
      path: join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
    });
  } else {
    candidates.push({
      ide: 'Claude Desktop',
      path: join(home, '.config', 'Claude', 'claude_desktop_config.json'),
    });
  }

  return candidates;
}

/**
 * Parses an MCP configuration file object supporting both `mcpServers`
 * (Claude / Cursor / Windsurf / Antigravity) and `servers` (VS Code).
 */
export function parseConfigContent(raw: unknown, ide: string, sourcePath: string): McpServerConfig[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const map =
    (obj['mcpServers'] as Record<string, unknown> | undefined) ??
    (obj['servers'] as Record<string, unknown> | undefined);

  if (!map || typeof map !== 'object') return [];

  const servers: McpServerConfig[] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as Record<string, unknown>;
    servers.push({
      name,
      command: typeof entry['command'] === 'string' ? entry['command'] : undefined,
      args: Array.isArray(entry['args']) ? entry['args'].map(String) : undefined,
      url: typeof entry['url'] === 'string' ? entry['url'] : undefined,
      type: typeof entry['type'] === 'string' ? entry['type'] : undefined,
      env: redactEnv(entry['env'] as Record<string, unknown> | undefined),
      sourcePath,
      ide,
    });
  }
  return servers;
}

/**
 * Scans candidate IDE config paths and returns discovered MCP server configurations
 * with all sensitive `env` values redacted.
 */
export function discoverMcpConfigs(options?: {
  cwd?: string;
  home?: string;
  extraPaths?: string[];
}): DiscoveredConfig[] {
  const candidates = getCandidateConfigPaths(options?.cwd, options?.home);
  if (options?.extraPaths) {
    for (const p of options.extraPaths) {
      candidates.push({ ide: 'Custom', path: resolve(p) });
    }
  }

  const seen = new Set<string>();
  const discovered: DiscoveredConfig[] = [];

  for (const candidate of candidates) {
    const normalized = resolve(candidate.path);
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    if (!existsSync(normalized)) continue;

    try {
      const content = readFileSync(normalized, 'utf8');
      const parsed = JSON.parse(content) as unknown;
      const servers = parseConfigContent(parsed, candidate.ide, normalized);
      if (servers.length > 0) {
        discovered.push({
          ide: candidate.ide,
          path: normalized,
          servers,
        });
      }
    } catch {
      // Ignore unreadable or malformed JSON configs gracefully during discovery
    }
  }

  return discovered;
}
