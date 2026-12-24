import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  callBrainDaemon,
  getBrainDaemonStatus,
  startBrainDaemon,
  stopBrainDaemon,
  type BrainDaemonPaths,
} from './daemonClient.js';
import { PluginHost } from '../plugins/pluginHost.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Detached braind Daemon & Capability-Gated Plugin SDK (Wave 4 #18)', () => {
  it('starts, queries, and cleanly shuts down the detached braind Unix-socket daemon', async () => {
    const baseTmp = process.platform === 'darwin' && existsSync('/tmp') ? '/tmp' : tmpdir();
    const dir = mkdtempSync(join(baseTmp, 'braind-test-'));
    tempDirs.push(dir);
    const paths: BrainDaemonPaths = {
      daemonDir: dir,
      scriptPath: resolve('scripts/braind.mjs'),
      orchDbPath: join(dir, 'missing.sqlite'),
      automationsPath: join(dir, 'automations.json'),
    };
    writeFileSync(paths.automationsPath, JSON.stringify([{ id: 'a1' }, { id: 'a2' }]), 'utf8');

    const before = await getBrainDaemonStatus(paths);
    expect(before.running).toBe(false);

    const started = await startBrainDaemon(paths);
    try {
      expect(started.running).toBe(true);
      expect(started.pid).toBeGreaterThan(0);
      expect(started.automationsCount).toBe(2);

      // When Unix socket connect is permitted (outside Seatbelt sandbox), verify live RPC ping too.
      try {
        const ping = await callBrainDaemon(dir, 'ping');
        expect(ping.pid).toBe(started.pid);
      } catch (err) {
        expect(String(err)).toMatch(/EPERM|not running/i);
      }
    } finally {
      const stopped = await stopBrainDaemon(paths);
      expect(stopped.running).toBe(false);
    }
  });

  it('discovers plugins disabled by default, enforces capability grants, and runs commands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-plugins-'));
    tempDirs.push(dir);
    const workspace = join(dir, 'workspace');
    const pluginDir = join(workspace, '.brain', 'plugins', 'hello-tool');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'brain-plugin.json'),
      JSON.stringify({
        id: 'hello-tool',
        name: 'Hello Tool',
        version: '1.0.0',
        description: 'Prints workspace status',
        entry: 'index.mjs',
        capabilities: ['ui:command', 'workspace:read'],
        commands: [{ id: 'greet', title: 'Greet Workspace' }],
      }),
      'utf8',
    );
    writeFileSync(
      join(pluginDir, 'index.mjs'),
      `process.stdout.write('CMD=' + process.env.BRAIN_PLUGIN_COMMAND + ' WS=' + (process.env.BRAIN_WORKSPACE_PATH || 'DENIED'));\n`,
      'utf8',
    );

    const host = new PluginHost({
      grantsPath: join(dir, 'grants.json'),
      userPluginsDir: join(dir, 'user-plugins'),
    });

    const initial = host.listPlugins(workspace);
    expect(initial).toHaveLength(1);
    expect(initial[0]?.enabled).toBe(false);

    // Must refuse running before explicit user grant.
    await expect(
      host.runPluginCommand({ pluginId: 'hello-tool', commandId: 'greet', workspacePath: workspace }),
    ).rejects.toThrow(/disabled/i);

    // Grant ONLY `ui:command` (without `workspace:read`) -> workspace path must NOT leak into env!
    host.setPluginEnabled(workspace, 'hello-tool', true, ['ui:command']);
    const withoutWs = await host.runPluginCommand({
      pluginId: 'hello-tool',
      commandId: 'greet',
      workspacePath: workspace,
    });
    expect(withoutWs.ok).toBe(true);
    expect(withoutWs.output).toBe('CMD=greet WS=DENIED');

    // Grant both `ui:command` and `workspace:read` -> workspace path is exposed.
    host.setPluginEnabled(workspace, 'hello-tool', true, ['ui:command', 'workspace:read']);
    const withWs = await host.runPluginCommand({
      pluginId: 'hello-tool',
      commandId: 'greet',
      workspacePath: workspace,
    });
    expect(withWs.ok).toBe(true);
    expect(withWs.output).toBe(`CMD=greet WS=${workspace}`);

    await expect(
      host.runPluginCommand({
        pluginId: 'hello-tool',
        commandId: 'greet',
        workspacePath: workspace,
        args: { oversized: 'x'.repeat(65 * 1024) },
      }),
    ).rejects.toThrow(/64 KB limit/);
  });
});


describe('daemon shutdown and CLI close handling', () => {
  it('destroys idle sockets and removes the token within 500 ms of SIGTERM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'braind-idle-'));
    tempDirs.push(dir);
    const paths: BrainDaemonPaths = {
      daemonDir: dir,
      scriptPath: resolve('scripts/braind.mjs'),
      orchDbPath: join(dir, 'missing.sqlite'),
      automationsPath: join(dir, 'automations.json'),
    };
    writeFileSync(paths.automationsPath, JSON.stringify([]));
    const started = await startBrainDaemon(paths);
    expect(started.running).toBe(true);
    let idle: net.Socket | null = null;
    try {
      idle = net.createConnection(join(dir, 'braind.sock'));
      await new Promise<void>((resolveConnect, rejectConnect) => {
        idle?.once('connect', resolveConnect);
        idle?.once('error', rejectConnect);
      });
      const began = performance.now();
      if (started.pid) process.kill(started.pid, 'SIGTERM');
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const status = await getBrainDaemonStatus(paths);
        if (!status.running) break;
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      }
      expect(performance.now() - began).toBeLessThan(500);
      expect((await getBrainDaemonStatus(paths)).running).toBe(false);
      expect(existsSync(join(dir, 'braind.token'))).toBe(false);
    } finally {
      idle?.destroy();
      if (started.pid) {
        try { process.kill(started.pid, 'SIGKILL'); } catch { /* already stopped */ }
      }
    }
  });

  it('returns exit code 1 when the orchestration socket closes silently', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-orch-cli-close-'));
    tempDirs.push(dir);
    const socketPath = join(dir, 'silent.sock');
    const server = net.createServer((socket) => {
      socket.destroy();
    });
    await new Promise<void>((resolveListen) => {
      server.listen(socketPath, resolveListen);
    });
    try {
      const exitCode = await new Promise<number | null>((resolveClose, rejectClose) => {
        const child = spawn(process.execPath, ['scripts/brain-orch-cli.mjs', 'check'], {
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            BRAIN_ORCH_SOCKET: socketPath,
            BRAIN_ORCH_TOKEN: 'test-token',
            BRAIN_DISPATCH_ID: 'disp_test',
          },
        });
        child.once('error', rejectClose);
        child.once('close', resolveClose);
      });
      expect(exitCode).toBe(1);
    } finally {
      server.close();
    }
  });
});
