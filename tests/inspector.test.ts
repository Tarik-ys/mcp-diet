import { describe, expect, it } from 'vitest';
import {
  encodeJsonRpc,
  inspectLiveStdioServer,
  loadManifestFromFile,
  parseManifest,
} from '../src/inspector.js';
import { resolve } from 'node:path';

const MOCK_TOOLS = [
  {
    name: 'echo_text',
    description: 'Echoes text back to the caller.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
];

function mockServerScript(framing: 'newline' | 'content-length'): string {
  const sendFn =
    framing === 'content-length'
      ? `function send(obj){ const s = JSON.stringify(obj); process.stdout.write('Content-Length: ' + Buffer.byteLength(s,'utf8') + '\\r\\n\\r\\n' + s); }`
      : `function send(obj){ process.stdout.write(JSON.stringify(obj) + '\\n'); }`;

  return `
    const tools = ${JSON.stringify(MOCK_TOOLS)};
    ${sendFn}
    let buf = Buffer.alloc(0);
    process.stdin.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length > 0) {
        const head = buf.toString('utf8', 0, Math.min(buf.length, 32));
        let msgStr = '';
        if (/^Content-Length:/i.test(head)) {
          const sep = buf.indexOf('\\r\\n\\r\\n');
          if (sep === -1) break;
          const len = parseInt(buf.toString('utf8', 0, sep).match(/(\\d+)/)[1], 10);
          if (buf.length < sep + 4 + len) break;
          msgStr = buf.subarray(sep + 4, sep + 4 + len).toString('utf8');
          buf = buf.subarray(sep + 4 + len);
        } else {
          const nl = buf.indexOf('\\n');
          if (nl === -1) break;
          msgStr = buf.subarray(0, nl).toString('utf8').trim();
          buf = buf.subarray(nl + 1);
        }
        if (!msgStr) continue;
        const msg = JSON.parse(msgStr);
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'mock', version: '1.0' } } });
        } else if (msg.method === 'tools/list') {
          send({ jsonrpc: '2.0', id: msg.id, result: { tools } });
        }
      }
    });
  `;
}

describe('inspector', () => {
  it('parses multi-server manifest shape', () => {
    const m = parseManifest({ servers: [{ server: 's1', tools: MOCK_TOOLS }] });
    expect(m.servers).toHaveLength(1);
    expect(m.servers[0]!.server).toBe('s1');
    expect(m.servers[0]!.tools).toHaveLength(1);
  });

  it('parses JSON-RPC tools/list envelope', () => {
    const m = parseManifest({ jsonrpc: '2.0', id: 2, result: { tools: MOCK_TOOLS } }, 'rpc');
    expect(m.servers[0]!.server).toBe('rpc');
    expect(m.servers[0]!.tools[0]!.name).toBe('echo_text');
  });

  it('parses direct { tools: [...] } object', () => {
    const m = parseManifest({ tools: MOCK_TOOLS }, 'direct');
    expect(m.servers[0]!.tools).toHaveLength(1);
  });

  it('parses plain McpTool[] array', () => {
    const m = parseManifest(MOCK_TOOLS, 'arr');
    expect(m.servers[0]!.server).toBe('arr');
    expect(m.servers[0]!.tools).toHaveLength(1);
  });

  it('parses server map shape', () => {
    const m = parseManifest({ github: { tools: MOCK_TOOLS }, slack: MOCK_TOOLS });
    expect(m.servers).toHaveLength(2);
  });

  it('throws on invalid JSON shape', () => {
    expect(() => parseManifest({ foo: 'bar' })).toThrow(/Unrecognized/);
    expect(() => parseManifest('nope')).toThrow(/Invalid/);
  });

  it('loads examples/bloated-mcp-tools.json from disk', () => {
    const m = loadManifestFromFile(resolve('examples/bloated-mcp-tools.json'));
    expect(m.servers.length).toBe(4);
  });

  it('encodes newline and Content-Length JSON-RPC frames properly', () => {
    const nl = encodeJsonRpc({ ping: true }, 'newline').toString('utf8');
    expect(nl).toBe('{"ping":true}\n');
    const cl = encodeJsonRpc({ ping: true }, 'content-length').toString('utf8');
    expect(cl).toBe('Content-Length: 13\r\n\r\n{"ping":true}');
  });

  it('introspects a live mock stdio MCP server (newline framing)', async () => {
    const res = await inspectLiveStdioServer({
      command: process.execPath,
      args: ['-e', mockServerScript('newline')],
      framing: 'newline',
      serverName: 'mock-nl',
      timeoutMs: 5000,
    });
    expect(res.server).toBe('mock-nl');
    expect(res.tools).toHaveLength(1);
    expect(res.tools[0]!.name).toBe('echo_text');
  });

  it('introspects a live mock stdio MCP server (Content-Length framing)', async () => {
    const res = await inspectLiveStdioServer({
      command: process.execPath,
      args: ['-e', mockServerScript('content-length')],
      framing: 'content-length',
      serverName: 'mock-cl',
      timeoutMs: 5000,
    });
    expect(res.server).toBe('mock-cl');
    expect(res.tools).toHaveLength(1);
    expect(res.tools[0]!.name).toBe('echo_text');
  });

  it('times out cleanly on unresponsive stdio server', async () => {
    await expect(
      inspectLiveStdioServer({
        command: process.execPath,
        args: ['-e', 'setInterval(()=>{}, 1000)'],
        serverName: 'hang',
        timeoutMs: 250,
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it('surfaces JSON-RPC error responses', async () => {
    const errScript = `
      process.stdin.once('data', () => {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'boom' } }) + '\\n');
      });
    `;
    await expect(
      inspectLiveStdioServer({
        command: process.execPath,
        args: ['-e', errScript],
        serverName: 'err-srv',
        timeoutMs: 3000,
      }),
    ).rejects.toThrow(/boom/);
  });
});
