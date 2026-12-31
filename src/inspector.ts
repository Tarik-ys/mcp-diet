import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { McpManifest, McpServerConfig, McpServerTools, McpTool } from './types.js';

export type StdioFraming = 'auto' | 'newline' | 'content-length';

export interface LiveInspectOptions {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  timeoutMs?: number;
  framing?: StdioFraming;
  serverName?: string;
}

function isToolLike(value: unknown): value is McpTool {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as Record<string, unknown>)['name'] === 'string'
  );
}

/**
 * Parses static MCP tool definitions from any common JSON shape:
 * 1. Multi-server manifest: `{ servers: [{ server/name, tools: [...] }] }`
 * 2. JSON-RPC `tools/list` response: `{ result: { tools: [...] } }`
 * 3. Direct `tools/list` payload: `{ tools: [...] }`
 * 4. Plain tool array: `[ { name, description, inputSchema }, ... ]`
 * 5. Server map object: `{ github: { tools: [...] }, slack: [...] }`
 */
export function parseManifest(raw: unknown, fallbackServerName = 'default'): McpManifest {
  if (Array.isArray(raw)) {
    const tools = raw.filter(isToolLike);
    return { servers: [{ server: fallbackServerName, tools }] };
  }

  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid MCP tools input: expected JSON object or array.');
  }

  const obj = raw as Record<string, unknown>;

  // Shape 1: { servers: [...] }
  if (Array.isArray(obj['servers'])) {
    const servers: McpServerTools[] = [];
    for (const entry of obj['servers']) {
      if (!entry || typeof entry !== 'object') continue;
      const s = entry as Record<string, unknown>;
      const serverName =
        typeof s['server'] === 'string'
          ? s['server']
          : typeof s['name'] === 'string'
            ? s['name']
            : fallbackServerName;
      const tools = Array.isArray(s['tools']) ? s['tools'].filter(isToolLike) : [];
      servers.push({ server: serverName, tools });
    }
    return { servers };
  }

  // Shape 2: JSON-RPC envelope { result: { tools: [...] } }
  if (obj['result'] && typeof obj['result'] === 'object') {
    const res = obj['result'] as Record<string, unknown>;
    if (Array.isArray(res['tools'])) {
      return {
        servers: [{ server: fallbackServerName, tools: res['tools'].filter(isToolLike) }],
      };
    }
  }

  // Shape 3: { tools: [...] }
  if (Array.isArray(obj['tools'])) {
    const serverName =
      typeof obj['server'] === 'string'
        ? obj['server']
        : typeof obj['name'] === 'string'
          ? obj['name']
          : fallbackServerName;
    return {
      servers: [{ server: serverName, tools: obj['tools'].filter(isToolLike) }],
    };
  }

  // Shape 5: Record<serverName, { tools: [...] } | McpTool[]>
  const mapServers: McpServerTools[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value) && value.every(isToolLike)) {
      mapServers.push({ server: key, tools: value });
    } else if (
      value &&
      typeof value === 'object' &&
      Array.isArray((value as Record<string, unknown>)['tools'])
    ) {
      mapServers.push({
        server: key,
        tools: ((value as Record<string, unknown>)['tools'] as unknown[]).filter(isToolLike),
      });
    }
  }
  if (mapServers.length > 0) {
    return { servers: mapServers };
  }

  throw new Error(
    'Unrecognized MCP tools JSON format. Expected { tools: [...] }, { result: { tools: [...] } }, { servers: [...] }, or McpTool[].',
  );
}

/**
 * Loads a static MCP manifest from a JSON file path.
 */
export function loadManifestFromFile(filePath: string): McpManifest {
  const rawText = readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(rawText) as unknown;
  const fallbackName = basename(filePath).replace(/\.json$/i, '') || 'default';
  const manifest = parseManifest(parsed, fallbackName);
  for (const s of manifest.servers) {
    s.source = filePath;
  }
  return manifest;
}

/**
 * Encodes a JSON-RPC 2.0 message using either newline-delimited JSON
 * or LSP/stdio Content-Length framing.
 */
export function encodeJsonRpc(payload: unknown, framing: 'newline' | 'content-length'): Buffer {
  const body = JSON.stringify(payload);
  if (framing === 'content-length') {
    const byteLen = Buffer.byteLength(body, 'utf8');
    return Buffer.from(`Content-Length: ${byteLen}\r\n\r\n${body}`, 'utf8');
  }
  return Buffer.from(`${body}\n`, 'utf8');
}

/**
 * Stateful stream parser that accepts both Content-Length framed messages
 * and newline-delimited JSON messages.
 */
class JsonRpcStreamParser {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): Record<string, unknown>[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: Record<string, unknown>[] = [];

    while (this.buffer.length > 0) {
      const asAscii = this.buffer.toString('utf8', 0, Math.min(this.buffer.length, 64));

      // Check for Content-Length header
      if (/^Content-Length:\s*\d+/i.test(asAscii)) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        const altEnd = this.buffer.indexOf('\n\n');
        let sepIndex = -1;
        let sepLen = 0;
        if (headerEnd !== -1 && (altEnd === -1 || headerEnd < altEnd)) {
          sepIndex = headerEnd;
          sepLen = 4;
        } else if (altEnd !== -1) {
          sepIndex = altEnd;
          sepLen = 2;
        } else {
          break; // wait for complete header
        }

        const headerText = this.buffer.toString('utf8', 0, sepIndex);
        const match = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          // Malformed header, drop up to separator
          this.buffer = this.buffer.subarray(sepIndex + sepLen);
          continue;
        }
        const contentLength = Number.parseInt(match[1]!, 10);
        const totalLength = sepIndex + sepLen + contentLength;
        if (this.buffer.length < totalLength) {
          break; // wait for full body
        }

        const bodyBytes = this.buffer.subarray(sepIndex + sepLen, totalLength);
        this.buffer = this.buffer.subarray(totalLength);
        const parsed = this.tryParseJson(bodyBytes.toString('utf8'));
        if (parsed) messages.push(parsed);
        continue;
      }

      // Otherwise treat as newline-delimited JSON
      const nlIndex = this.buffer.indexOf('\n');
      if (nlIndex === -1) break;

      const line = this.buffer.toString('utf8', 0, nlIndex).trim();
      this.buffer = this.buffer.subarray(nlIndex + 1);
      if (!line) continue;

      const parsed = this.tryParseJson(line);
      if (parsed) messages.push(parsed);
    }

    return messages;
  }

  private tryParseJson(text: string): Record<string, unknown> | null {
    try {
      const value = JSON.parse(text) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  }
}

/**
 * Introspects a live stdio MCP server over JSON-RPC 2.0:
 * `initialize` -> `notifications/initialized` -> `tools/list`.
 * Supports both newline-delimited and `Content-Length` framed stdio,
 * with a bounded timeout and clean process termination.
 */
export async function inspectLiveStdioServer(options: LiveInspectOptions): Promise<McpServerTools> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const framing: 'newline' | 'content-length' =
    options.framing === 'content-length' ? 'content-length' : 'newline';
  const serverName = options.serverName ?? basename(options.command);

  return new Promise<McpServerTools>((resolve, reject) => {
    let settled = false;
    let stderrBuf = '';

    const child = spawn(options.command, options.args ?? [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(options.env ?? {}) },
      windowsHide: true,
    });

    const cleanup = () => {
      clearTimeout(timer);
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        setTimeout(() => {
          if (child.exitCode === null) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 500).unref();
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (tools: McpTool[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        server: serverName,
        tools,
        source: `stdio:${options.command}`,
      });
    };

    const timer = setTimeout(() => {
      fail(
        new Error(
          `MCP server "${serverName}" timed out after ${timeoutMs}ms during JSON-RPC introspection.${stderrBuf ? ` stderr: ${stderrBuf.slice(0, 200)}` : ''}`,
        ),
      );
    }, timeoutMs);

    const parser = new JsonRpcStreamParser();
    let initializedSent = false;
    let toolsListSent = false;

    const send = (msg: Record<string, unknown>) => {
      try {
        child.stdin.write(encodeJsonRpc(msg, framing));
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      const messages = parser.push(chunk);
      for (const msg of messages) {
        if (msg['error']) {
          const e = msg['error'] as Record<string, unknown>;
          fail(new Error(`MCP server "${serverName}" RPC error: ${String(e['message'] ?? JSON.stringify(e))}`));
          return;
        }

        if (msg['id'] === 1 && !toolsListSent) {
          if (!initializedSent) {
            initializedSent = true;
            send({
              jsonrpc: '2.0',
              method: 'notifications/initialized',
            });
          }
          toolsListSent = true;
          send({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/list',
            params: {},
          });
          continue;
        }

        if (msg['id'] === 2) {
          const result = msg['result'] as Record<string, unknown> | undefined;
          const tools = Array.isArray(result?.['tools']) ? result!['tools'].filter(isToolLike) : [];
          succeed(tools);
          return;
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 2048) {
        stderrBuf += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      fail(new Error(`Failed to spawn MCP server "${serverName}": ${err.message}`));
    });

    child.on('close', (code) => {
      if (!settled) {
        fail(
          new Error(
            `MCP server "${serverName}" exited with code ${code ?? 'unknown'} before returning tools/list.${stderrBuf ? ` stderr: ${stderrBuf.slice(0, 200)}` : ''}`,
          ),
        );
      }
    });

    // Kick off MCP handshake
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'mcp-diet',
          version: '0.1.0',
        },
      },
    });
  });
}

/**
 * Convenience helper to introspect all stdio-capable discovered server configs.
 */
export async function inspectDiscoveredServers(
  configs: McpServerConfig[],
  timeoutMs = 8000,
): Promise<{ manifest: McpManifest; errors: Array<{ server: string; error: string }> }> {
  const servers: McpServerTools[] = [];
  const errors: Array<{ server: string; error: string }> = [];

  for (const cfg of configs) {
    if (!cfg.command) {
      errors.push({ server: cfg.name, error: 'Skipped (no stdio command configured).' });
      continue;
    }
    try {
      const inspected = await inspectLiveStdioServer({
        command: cfg.command,
        args: cfg.args,
        timeoutMs,
        serverName: cfg.name,
      });
      servers.push(inspected);
    } catch (err) {
      errors.push({
        server: cfg.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { manifest: { servers }, errors };
}
