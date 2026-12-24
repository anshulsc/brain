import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  findWorkspaceTsServer,
  isTypeScriptDiagnosticFile,
  WorkspaceDiagnosticsService,
} from './tsserver.js';

const tempDirs: string[] = [];

interface TestClient {
  child: ChildProcess;
  readonly isAlive: boolean;
  sendNotification: (command: string, args: Record<string, unknown>) => void;
}

function clients(service: WorkspaceDiagnosticsService): Map<string, TestClient> {
  return (service as unknown as { clients: Map<string, TestClient> }).clients;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('TypeScript LSP Diagnostics Micro-Sensor (Wave 4 #17)', () => {
  it('identifies TypeScript/JavaScript diagnostic file extensions and finds tsserver', () => {
    expect(isTypeScriptDiagnosticFile('src/app.tsx')).toBe(true);
    expect(isTypeScriptDiagnosticFile('README.md')).toBe(false);
    expect(findWorkspaceTsServer(resolve('.'))).toMatch(/tsserver\.js$/);
  });

  it('reports real tsserver semantic type errors and clears them once fixed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-lsp-'));
    tempDirs.push(dir);
    symlinkSync(resolve('node_modules'), join(dir, 'node_modules'));
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', noEmit: true } }),
      'utf8',
    );
    const brokenFile = join(dir, 'sample.ts');
    writeFileSync(brokenFile, 'export const answer: number = "not-a-number";\n', 'utf8');

    const svc = new WorkspaceDiagnosticsService();
    try {
      const broken = await svc.diagnoseFile(dir, 'sample.ts');
      expect(broken.available).toBe(true);
      expect(broken.engine).toBe('tsserver');
      expect(broken.diagnostics.length).toBeGreaterThan(0);
      expect(broken.diagnostics.some((d) => d.code === 2322 && d.line === 1)).toBe(true);

      writeFileSync(brokenFile, 'export const answer: number = 42;\n', 'utf8');
      const fixed = await svc.diagnoseFile(dir, 'sample.ts');
      expect(fixed.available).toBe(true);
      expect(fixed.diagnostics).toEqual([]);

      const client = clients(svc).get(dir);
      expect(client).toBeDefined();
      if (!client) throw new Error('Missing tsserver client.');
      const commands: string[] = [];
      const sendNotification = client.sendNotification.bind(client);
      client.sendNotification = (command, args) => {
        commands.push(command);
        sendNotification(command, args);
      };
      await svc.diagnoseFile(dir, 'sample.ts');
      expect(commands.at(-1)).toBe('close');

      writeFileSync(brokenFile, `export const huge = '${'x'.repeat(1_048_600)}';\n`);
      const callsBeforeHuge = commands.length;
      const huge = await svc.diagnoseFile(dir, 'sample.ts');
      expect(huge.diagnostics).toEqual([]);
      expect(commands).toHaveLength(callsBeforeHuge);

      writeFileSync(brokenFile, 'export const answer: number = 42;\n');
      const stdin = client.child.stdin;
      if (!stdin) throw new Error('Missing tsserver stdin.');
      Object.defineProperty(stdin, 'write', {
        value: () => {
          throw new Error('synchronous write failure');
        },
      });
      const failedWrite = await svc.diagnoseFile(dir, 'sample.ts');
      expect(failedWrite.diagnostics).toEqual([]);
      expect(client.isAlive).toBe(false);

      expect(() => {
        stdin.emit('error', new Error('EPIPE'));
        const closeListeners = client.child.listenerCount('close');
        client.child.emit('error', new Error('child failed'));
        expect(client.child.listenerCount('close')).toBe(closeListeners);
      }).not.toThrow();
      expect(client.isAlive).toBe(false);
    } finally {
      svc.closeAll();
    }
  });

  it('caps live workspaces at two with LRU eviction and explicit workspace close', async () => {
    const dirs = [0, 1, 2].map((index) => {
      const dir = mkdtempSync(join(tmpdir(), `brain-lsp-${String(index)}-`));
      tempDirs.push(dir);
      symlinkSync(resolve('node_modules'), join(dir, 'node_modules'));
      writeFileSync(join(dir, 'sample.ts'), 'export const answer: number = 42;\n');
      return dir;
    });
    const svc = new WorkspaceDiagnosticsService();
    try {
      for (const dir of dirs) await svc.diagnoseFile(dir, 'sample.ts');
      expect(clients(svc).size).toBe(2);
      expect(clients(svc).has(dirs[0] ?? '')).toBe(false);
      svc.closeWorkspace(dirs[1] ?? '');
      expect(clients(svc).size).toBe(1);
    } finally {
      svc.closeAll();
    }
  });
});
