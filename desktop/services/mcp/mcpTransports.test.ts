import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  closeAllMcpClients,
  invokeConfiguredMcpMethod,
  validateMcpHttpUrl,
  type ConfiguredMcpServer,
} from './client.js';

afterEach(() => { closeAllMcpClients(); });

describe('HTTP and pooled MCP transports', () => {
  it('supports Streamable HTTP/JSON-RPC through initialize and tools/call', async () => {
    const methods: string[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      request.on('end', () => {
        const message = JSON.parse(body) as { id?: number; method: string };
        methods.push(message.method);
        response.setHeader('content-type', 'application/json');
        if (message.id === undefined) {
          response.statusCode = 202;
          response.end();
        } else {
          response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'HTTP tool result' }] } }));
        }
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing HTTP test port.');
      const result = await invokeConfiguredMcpMethod({
        server: { name: 'http-test', transport: 'http', url: `http://127.0.0.1:${String(address.port)}/mcp`, args: [], source: 'test' },
        cwd: process.cwd(), method: 'tools/call', rpcParams: { name: 'demo', arguments: {} },
      });
      expect(JSON.stringify(result)).toContain('HTTP tool result');
      expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
      expect(validateMcpHttpUrl('https://example.com/mcp')).toContain('https://');
      expect(() => validateMcpHttpUrl('http://example.com/mcp')).toThrow('HTTPS or loopback');
    } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
    }
  });

  it('reuses one stdio process across sequential calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-mcp-pool-'));
    const script = join(dir, 'server.mjs');
    const launches = join(dir, 'launches.txt');
    writeFileSync(launches, '');
    writeFileSync(script, `import { appendFileSync } from 'node:fs';
appendFileSync(process.env.LAUNCH_FILE, String(process.pid) + '\\n');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString();
  let index = buffer.indexOf('\\n');
  while (index >= 0) {
    const message = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    if (message.id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { method: message.method } }) + '\\n');
    }
    index = buffer.indexOf('\\n');
  }
});
`);
    chmodSync(script, 0o755);
    const config: ConfiguredMcpServer = {
      name: 'pooled', transport: 'stdio', command: process.execPath, args: [script],
      env: { LAUNCH_FILE: launches }, source: 'test',
    };
    try {
      await invokeConfiguredMcpMethod({ server: config, cwd: dir, method: 'tools/list' });
      await invokeConfiguredMcpMethod({ server: config, cwd: dir, method: 'tools/list' });
      expect(readFileSync(launches, 'utf8').trim().split('\n')).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
