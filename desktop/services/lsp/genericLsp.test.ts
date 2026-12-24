import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectLspServerForFile,
  GenericLspService,
  MAX_LSP_CLIENTS,
  type LspServerSpec,
} from './genericLsp.js';

const MOCK_SERVER = String.raw`
const fs = require('node:fs');
const logPath = process.argv[2];
let input = Buffer.alloc(0);
let initialized = false;

function frame(message) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf8');
  return Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n', 'ascii'), body]);
}

function sendSplit(message) {
  const data = frame(message);
  process.stdout.write(data.subarray(0, 13));
  setTimeout(() => process.stdout.write(data.subarray(13)), 5);
}

function handle(message) {
  if (message.method === 'initialize') {
    initialized = true;
    sendSplit({ id: message.id, result: { capabilities: { definitionProvider: true, hoverProvider: true } } });
    return;
  }
  if (message.method === 'initialized') {
    fs.appendFileSync(logPath, 'initialized\n');
    return;
  }
  if (message.method === 'textDocument/didOpen') {
    const uri = message.params.textDocument.uri;
    fs.appendFileSync(logPath, 'didOpen:' + message.params.textDocument.text + '\n');
    const first = {
      method: 'textDocument/publishDiagnostics',
      params: {
        uri,
        diagnostics: [{
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } },
          severity: 1,
          code: 'E001',
          source: 'mock-python',
          message: 'Invalid café',
        }],
      },
    };
    const second = {
      method: 'textDocument/publishDiagnostics',
      params: {
        uri,
        diagnostics: [
          first.params.diagnostics[0],
          {
            range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } },
            severity: 2,
            code: 22,
            message: 'Second diagnostic',
          },
        ],
      },
    };
    process.stdout.write(Buffer.concat([frame(first), frame(second)]));
    return;
  }
  if (message.method === 'textDocument/didClose') {
    fs.appendFileSync(logPath, 'didClose:' + message.params.textDocument.uri + '\n');
    return;
  }
  if (message.method === 'textDocument/definition') {
    sendSplit({
      id: message.id,
      result: [{
        targetUri: message.params.textDocument.uri,
        targetRange: { start: { line: 3, character: 4 }, end: { line: 3, character: 9 } },
        targetSelectionRange: { start: { line: 3, character: 5 }, end: { line: 3, character: 8 } },
      }],
    });
    return;
  }
  if (message.method === 'textDocument/hover') {
    sendSplit({
      id: message.id,
      result: {
        contents: [
          { language: 'python', value: 'café(value: str) -> str' },
          'Returns a value.',
        ],
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } },
      },
    });
    return;
  }
  if (message.id !== undefined) {
    process.stdout.write(frame({ id: message.id, result: null }));
  }
}

process.stdin.on('data', (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (true) {
    const headerEnd = input.indexOf('\r\n\r\n');
    if (headerEnd < 0) return;
    const header = input.subarray(0, headerEnd).toString('ascii');
    const match = /Content-Length:\s*(\d+)/i.exec(header);
    if (!match) throw new Error('Missing Content-Length');
    const length = Number(match[1]);
    const bodyStart = headerEnd + 4;
    if (input.length < bodyStart + length) return;
    const body = input.subarray(bodyStart, bodyStart + length).toString('utf8');
    input = input.subarray(bodyStart + length);
    handle(JSON.parse(body));
  }
});
process.stdin.on('end', () => process.exit(initialized ? 0 : 1));
`;

const tempDirs: string[] = [];
const services: GenericLspService[] = [];

function makeFixture(): { root: string; script: string; log: string } {
  const base = mkdtempSync(join(tmpdir(), 'brain-generic-lsp-'));
  tempDirs.push(base);
  const root = join(base, 'workspace');
  mkdirSync(root, { recursive: true });
  const script = join(base, 'mock-server.cjs');
  const log = join(base, 'events.log');
  writeFileSync(script, MOCK_SERVER, 'utf8');
  writeFileSync(log, '', 'utf8');
  return { root, script, log };
}

function spec(id: string, extension: string, script: string, log: string): LspServerSpec {
  return {
    id,
    languageId: id,
    extensions: [extension],
    command: process.execPath,
    args: [script, log],
    executablePath: process.execPath,
  };
}

function service(options: { servers: readonly LspServerSpec[]; diagnosticsWaitMs?: number }): GenericLspService {
  const created = new GenericLspService(options);
  services.push(created);
  return created;
}

interface TestClient {
  child: ChildProcess;
}

function clients(instance: GenericLspService): Map<string, TestClient> {
  return (instance as unknown as { clients: Map<string, TestClient> }).clients;
}

afterEach(() => {
  while (services.length > 0) services.pop()?.closeAll();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('generic Content-Length stdio LSP client', () => {
  it('handles split and coalesced frames, UTF-8 lengths, diagnostics, definition, hover, and didClose', async () => {
    const fixture = makeFixture();
    writeFileSync(join(fixture.root, 'sample.py'), 'value = "café"\nprint(value)\n', 'utf8');
    const server = spec('mock-python', '.py', fixture.script, fixture.log);
    const svc = service({ servers: [server], diagnosticsWaitMs: 1_000 });

    const diagnostics = await svc.diagnoseFile(fixture.root, 'sample.py');
    expect(diagnostics.available).toBe(true);
    expect(diagnostics.engine).toBe('mock-python');
    expect(diagnostics.diagnostics).toHaveLength(2);
    expect(diagnostics.diagnostics[0]).toMatchObject({
      file: 'sample.py',
      line: 1,
      col: 2,
      endLine: 1,
      endCol: 5,
      code: 'E001',
      severity: 'error',
      message: 'Invalid café',
      source: 'mock-python',
    });
    expect(diagnostics.diagnostics[1]).toMatchObject({ line: 2, severity: 'warning', code: 22 });

    const locations = await svc.definition(fixture.root, 'sample.py', 0, 1);
    expect(locations).toEqual([
      expect.objectContaining({ file: 'sample.py', line: 4, col: 6, endLine: 4, endCol: 9 }),
    ]);

    const hover = await svc.hover(fixture.root, 'sample.py', 0, 1);
    expect(hover).toEqual({
      contents: '```python\ncafé(value: str) -> str\n```\n\nReturns a value.',
      line: 1,
      col: 1,
      endLine: 1,
      endCol: 5,
    });

    svc.closeFile(fixture.root, 'sample.py');
    await vi.waitFor(() => {
      expect(readFileSync(fixture.log, 'utf8')).toContain('didClose:file://');
    });
    const log = readFileSync(fixture.log, 'utf8');
    expect(log).toContain('initialized\n');
    expect(log).toContain('didOpen:value = "café"');
    expect(detectLspServerForFile('sample.py', [server])?.executable).toBe(process.execPath);
    expect(detectLspServerForFile('README.md', [server])).toBeNull();
  });

  it('evicts the least recently used of two clients and tears down real processes', async () => {
    const fixture = makeFixture();
    for (const name of ['one.py', 'two.rs', 'three.go']) {
      writeFileSync(join(fixture.root, name), `${name}\nsecond line\n`, 'utf8');
    }
    const servers = [
      spec('python-mock', '.py', fixture.script, fixture.log),
      spec('rust-mock', '.rs', fixture.script, fixture.log),
      spec('go-mock', '.go', fixture.script, fixture.log),
    ];
    const svc = service({ servers, diagnosticsWaitMs: 1_000 });
    expect(MAX_LSP_CLIENTS).toBe(2);

    await svc.diagnoseFile(fixture.root, 'one.py');
    await svc.diagnoseFile(fixture.root, 'two.rs');
    const rustClient = clients(svc).get(`${realpathSync(fixture.root)}::rust-mock`);
    if (!rustClient) throw new Error('Rust LSP client was not created.');
    await svc.diagnoseFile(fixture.root, 'one.py');
    await svc.diagnoseFile(fixture.root, 'three.go');

    const active = svc.listActiveClients();
    expect(active.map((client) => client.serverId).sort()).toEqual(['go-mock', 'python-mock']);
    expect(active).toHaveLength(2);
    await vi.waitFor(() => {
      expect(rustClient.child.exitCode !== null || rustClient.child.signalCode !== null).toBe(true);
    });

    rmSync(fixture.root, { recursive: true, force: true });
    expect(() => {
      svc.closeWorkspace(fixture.root);
    }).not.toThrow();
    expect(svc.listActiveClients()).toEqual([]);
    svc.closeAll();
    expect(clients(svc).size).toBe(0);
  });
});
