import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decideAcpPermission, runAcpSession } from '../ai/cli/acp.js';
import { isPidAlive } from '../ai/cli/process.js';
import { buildInteractiveCliLaunch, PtyManager } from './ptyManager.js';

const tempDirs: string[] = [];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Interactive POSIX PTY & ACP Protocol (Wave 4 #5)', () => {
  it('builds shell launch by default when no CLI agent is specified', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-pty-launch-'));
    tempDirs.push(dir);
    const launch = buildInteractiveCliLaunch({ workspacePath: dir });
    expect(launch.executable).toMatch(/sh$/);
    expect(launch.args).toEqual(['-l']);
  });

  it('spawns a real POSIX PTY, runs commands, resizes, and exits cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-pty-live-'));
    tempDirs.push(dir);
    const bridgePath = resolve('scripts/brain-pty-bridge.py');
    const prevShell = process.env.SHELL;
    process.env.SHELL = '/bin/sh';
    let output = '';
    let exitCode: number | null = null;

    try {
      const exited = new Promise<number>((res) => {
        const mgr = new PtyManager(bridgePath, {
          onOutput: (_id, chunk) => {
            output += chunk;
          },
          onExit: (_id, code) => {
            exitCode = code;
            res(code);
          },
        });
        const session = mgr.create({
          workspacePath: dir,
          cols: 90,
          rows: 24,
          initialCommand: 'echo BRAIN_PTY_HELLO && exit 0',
        });
        expect(session.alive).toBe(true);
        expect(mgr.resize(session.id, 120, 32)).toBe(true);
        expect(mgr.list()).toHaveLength(1);
      });

      const code = await exited;
      expect(code).toBe(0);
      expect(exitCode).toBe(0);
      expect(output).toContain('BRAIN_PTY_HELLO');
    } finally {
      if (prevShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = prevShell;
    }
  });

  it.skipIf(process.platform === 'win32')('kills a TERM/HUP-ignoring PTY bridge and shell within 3 seconds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-pty-term-'));
    tempDirs.push(dir);
    const bridgePath = resolve('scripts/brain-pty-bridge.py');
    const prevShell = process.env.SHELL;
    process.env.SHELL = '/bin/sh';
    const mgr = new PtyManager(bridgePath, { onOutput: () => undefined, onExit: () => undefined });
    try {
      const session = mgr.create({ workspacePath: dir, initialCommand: 'trap "" HUP TERM; sleep60' });
      const bridgePid = session.pid;
      expect(bridgePid).not.toBeNull();
      const deadline = Date.now() + 3_000;
      let shellPid = 0;
      while (Date.now() < deadline) {
        shellPid = mgr.list().find((item) => item.id === session.id)?.pid ?? 0;
        if (shellPid > 0) break;
        await delay(25);
      }
      expect(shellPid).toBeGreaterThan(0);
      mgr.close(session.id);
      const killDeadline = Date.now() + 3_000;
      while ((isPidAlive(bridgePid ?? 0) || isPidAlive(shellPid)) && Date.now() < killDeadline) {
        await delay(25);
      }
      expect(isPidAlive(bridgePid ?? 0)).toBe(false);
      expect(isPidAlive(shellPid)).toBe(false);
    } finally {
      mgr.closeAll();
      if (prevShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = prevShell;
    }
  }, 8_000);

  it('reclaims short-lived PTY slots and bounds exited history', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-pty-slots-'));
    tempDirs.push(dir);
    const bridgePath = resolve('scripts/brain-pty-bridge.py');
    const prevShell = process.env.SHELL;
    process.env.SHELL = '/bin/sh';
    let resolveCurrentExit: (() => void) | null = null;
    const mgr = new PtyManager(bridgePath, {
      onOutput: () => undefined,
      onExit: () => {
        resolveCurrentExit?.();
        resolveCurrentExit = null;
      },
    });
    try {
      for (let index = 0; index < 15; index += 1) {
        const exited = new Promise<void>((resolveExit) => {
          resolveCurrentExit = resolveExit;
        });
        mgr.create({ workspacePath: dir, initialCommand: 'exit 0' });
        await exited;
        expect(mgr.list().filter((item) => item.alive).length).toBeLessThanOrEqual(12);
      }
      expect(mgr.list().filter((item) => item.alive)).toHaveLength(0);
      expect(mgr.list().length).toBeLessThanOrEqual(10);
    } finally {
      mgr.closeAll();
      if (prevShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = prevShell;
    }
  }, 20_000);

  it('coalesces a 200-line output burst before exit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-pty-burst-'));
    tempDirs.push(dir);
    const bridgePath = resolve('scripts/brain-pty-bridge.py');
    const prevShell = process.env.SHELL;
    process.env.SHELL = '/bin/sh';
    let emissions = 0;
    let output = '';
    let resolveBurstExit = (): void => undefined;
    const exited = new Promise<void>((resolveExit) => {
      resolveBurstExit = resolveExit;
    });
    const mgr = new PtyManager(bridgePath, {
      onOutput: (_id, chunk) => {
        emissions += 1;
        output += chunk;
      },
      onExit: () => { resolveBurstExit(); },
    });
    mgr.create({
      workspacePath: dir,
      initialCommand: 'i=0; while [ "$i" -lt 200 ]; do printf \'burst-%s\\n\' "$i"; i=$((i+1)); done; exit 0',
    });
    try {
      await exited;
      expect(emissions).toBeGreaterThan(0);
      expect(emissions).toBeLessThan(50);
      expect(output).toContain('burst-199');
    } finally {
      mgr.closeAll();
      if (prevShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = prevShell;
    }
  }, 10_000);

  it('enforces CliPermissionMode deterministically in ACP permission requests', () => {
    const options = [
      { optionId: 'allow_1', kind: 'allow_once' },
      { optionId: 'reject_1', kind: 'reject_once' },
    ];
    expect(decideAcpPermission('read-only', 'edit', options)).toEqual({
      outcome: 'rejected',
      optionId: 'reject_1',
    });
    expect(decideAcpPermission('read-only', 'read', options)).toEqual({
      outcome: 'approved',
      optionId: 'allow_1',
    });
    expect(decideAcpPermission('workspace-write', 'edit', options)).toEqual({
      outcome: 'approved',
      optionId: 'allow_1',
    });
  });

  it('speaks JSON-RPC 2.0 ACP over stdio end-to-end with streaming chunks and permission checks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-acp-e2e-'));
    tempDirs.push(dir);
    const serverPath = join(dir, 'mock-acp.mjs');
    writeFileSync(
      serverPath,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let pendingPromptId = null;

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-sess-42' } });
  } else if (msg.method === 'session/prompt') {
    pendingPromptId = msg.id;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tc_1', title: 'Edit main.ts', kind: 'edit', status: 'in_progress' } },
    });
    send({
      jsonrpc: '2.0',
      id: 99,
      method: 'session/request_permission',
      params: {
        toolCall: { title: 'Edit main.ts', kind: 'edit' },
        options: [
          { optionId: 'allow', kind: 'allow_once' },
          { optionId: 'deny', kind: 'reject_once' },
        ],
      },
    });
  } else if (msg.id === 99 && pendingPromptId !== null) {
    const selected = msg.result?.outcome?.optionId || 'none';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Permission=' + selected } } },
    });
    send({
      jsonrpc: '2.0',
      id: pendingPromptId,
      result: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 25, cachedTokens: 10 } },
    });
  }
});
`,
      'utf8',
    );

    const streamed: string[] = [];
    const readOnlyRes = await runAcpSession({
      executable: process.execPath,
      args: [serverPath],
      cwd: dir,
      prompt: 'Edit main.ts',
      permissionMode: 'read-only',
      onTextChunk: (c) => { streamed.push(c); },
    });

    expect(readOnlyRes.sessionId).toBe('acp-sess-42');
    expect(readOnlyRes.text).toBe('Permission=deny');
    expect(streamed).toEqual(['Permission=deny']);
    expect(readOnlyRes.toolEvents).toHaveLength(1);
    expect(readOnlyRes.permissionDecisions).toEqual([{ toolTitle: 'Edit main.ts', outcome: 'rejected' }]);
    expect(readOnlyRes.usage).toEqual({ inputTokens: 120, outputTokens: 25, cachedTokens: 10 });

    const writeRes = await runAcpSession({
      executable: process.execPath,
      args: [serverPath],
      cwd: dir,
      prompt: 'Edit main.ts',
      permissionMode: 'workspace-write',
    });
    expect(writeRes.text).toBe('Permission=allow');
    expect(writeRes.permissionDecisions).toEqual([{ toolTitle: 'Edit main.ts', outcome: 'approved' }]);
  });

  it('handles an ACP server exiting before the initialize write', async () => {
    await expect(
      runAcpSession({
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: process.cwd(),
        prompt: 'hello',
        permissionMode: 'read-only',
      }),
    ).rejects.toThrow(/exited early/);
  });

  it.skipIf(process.platform === 'win32')('escalates an ACP process that ignores SIGTERM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-acp-term-'));
    tempDirs.push(dir);
    const pidPath = join(dir, 'server.pid');
    const controller = new AbortController();
    let pid = 0;
    const pending = runAcpSession({
      executable: process.execPath,
      args: [
        '-e',
        `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(pidPath)}, String(process.pid)); process.stdin.resume();`,
      ],
      cwd: dir,
      prompt: 'hello',
      permissionMode: 'read-only',
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    try {
      const deadline = Date.now() + 3_000;
      while (!existsSync(pidPath) && Date.now() < deadline) await delay(25);
      pid = Number(readFileSync(pidPath, 'utf8'));
      expect(pid).toBeGreaterThan(0);
      controller.abort();
      await expect(pending).rejects.toThrow(/cancelled/);
      const killDeadline = Date.now() + 3_500;
      while (isPidAlive(pid) && Date.now() < killDeadline) await delay(25);
      expect(isPidAlive(pid)).toBe(false);
    } finally {
      if (pid > 0) {
        try { process.kill(-pid, 'SIGKILL'); } catch { /* already dead */ }
        try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
      }
    }
  });
});
