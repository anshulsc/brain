import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isPidAlive } from '../ai/cli/process.js';
import { PluginHost } from '../plugins/pluginHost.js';
import { runLifecycleHooks } from './hooks.js';
import { applyWorkspaceRecipe } from './recipes.js';
import { runVerificationSuite } from './verifier.js';

const tempDirs: string[] = [];
const trackedPids = new Set<number>();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForPids(path: string, count: number): Promise<number[]> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const pids = readFileSync(path, 'utf8')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(Number);
      if (pids.length === count && pids.every((pid) => Number.isInteger(pid) && pid > 0)) {
        for (const pid of pids) trackedPids.add(pid);
        return pids;
      }
    }
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${String(count)} PIDs in ${path}.`);
}

async function expectTreeDead(pids: readonly number[]): Promise<void> {
  const deadline = Date.now() + 3_500;
  while (Date.now() < deadline && pids.some(isPidAlive)) await delay(25);
  for (const pid of pids) expect(isPidAlive(pid), `PID ${String(pid)} should be dead`).toBe(false);
}

async function runAbortScenario(
  configure: (workspace: string, command: string) => void,
  start: (workspace: string, command: string, signal: AbortSignal) => Promise<unknown>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'brain-process-tree-'));
  tempDirs.push(dir);
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const pidPath = join(dir, 'pids.txt');
  const command = `sleep 60 & child=$!; printf '%s %s\\n' "$$" "$child" > ${JSON.stringify(pidPath)}; wait`;
  configure(workspace, command);
  const controller = new AbortController();
  const pending = start(workspace, command, controller.signal);
  const pids = await waitForPids(pidPath, 2);
  controller.abort();
  await pending;
  await expectTreeDead(pids);
}

afterEach(() => {
  for (const pid of trackedPids) {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already dead */ }
    try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
  }
  trackedPids.clear();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform === 'win32')('subprocess tree cleanup', () => {
  it('kills verification shells and grandchildren on abort', async () => {
    await runAbortScenario(
      () => undefined,
      (cwd, command, signal) =>
        runVerificationSuite({
          cwd,
          commands: [{ name: 'process-tree', command, timeoutMs: 60_000 }],
          signal,
        }),
    );
  });

  it('kills lifecycle hook shells and grandchildren on abort', async () => {
    await runAbortScenario(
      (workspace, command) => {
        mkdirSync(join(workspace, '.brain'), { recursive: true });
        writeFileSync(
          join(workspace, '.brain', 'hooks.json'),
          JSON.stringify({ hooks: { PreDispatch: [{ command, onBlock: 'deny' }] } }),
        );
      },
      (cwd, _command, signal) =>
        runLifecycleHooks({ event: 'PreDispatch', cwd, env: {}, signal }),
    );
  });

  it('kills workspace setup shells and grandchildren on abort', async () => {
    await runAbortScenario(
      (workspace, command) => {
        writeFileSync(join(workspace, 'brain.yaml'), `setup: |\n  ${command}\n`);
      },
      (workspace, _command, signal) =>
        applyWorkspaceRecipe({ repoRoot: workspace, worktreePath: workspace, signal }),
    );
  });

  it('does not spawn a setup command when already aborted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-setup-abort-'));
    tempDirs.push(dir);
    const marker = join(dir, 'spawned');
    writeFileSync(join(dir, 'brain.yaml'), `setup: |\n  touch ${JSON.stringify(marker)}\n`);
    const controller = new AbortController();
    controller.abort();
    const result = await applyWorkspaceRecipe({
      repoRoot: dir,
      worktreePath: dir,
      signal: controller.signal,
    });
    expect(result?.errors[0]).toMatch(/cancelled/);
    expect(existsSync(marker)).toBe(false);
  });

  it('escalates plugin closeAll and kills its entire process tree', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-plugin-tree-'));
    tempDirs.push(dir);
    const workspace = join(dir, 'workspace');
    const pluginDir = join(workspace, '.brain', 'plugins', 'tree-tool');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'brain-plugin.json'),
      JSON.stringify({
        id: 'tree-tool',
        name: 'Tree Tool',
        version: '1.0.0',
        entry: 'index.mjs',
        capabilities: ['ui:command'],
        commands: [{ id: 'run', title: 'Run' }],
      }),
    );
    const pluginPidPath = join(dir, 'plugin.pid');
    const shellPidPath = join(dir, 'shell.pid');
    const sleepPidPath = join(dir, 'sleep.pid');
    writeFileSync(
      join(pluginDir, 'index.mjs'),
      `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
const child = spawn('/bin/sh', ['-c', 'sleep 60 & printf "%s\\n" "$!" > ${JSON.stringify(sleepPidPath)}; wait'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(pluginPidPath)}, String(process.pid));
writeFileSync(${JSON.stringify(shellPidPath)}, String(child.pid));
setInterval(() => {}, 1000);
`,
    );
    const host = new PluginHost({
      grantsPath: join(dir, 'grants.json'),
      userPluginsDir: join(dir, 'user-plugins'),
    });
    host.setPluginEnabled(workspace, 'tree-tool', true, ['ui:command']);
    const pending = host.runPluginCommand({ pluginId: 'tree-tool', commandId: 'run', workspacePath: workspace });
    const pids = [
      ...(await waitForPids(pluginPidPath, 1)),
      ...(await waitForPids(shellPidPath, 1)),
      ...(await waitForPids(sleepPidPath, 1)),
    ];
    host.closeAll();
    const result = await pending;
    expect(result.ok).toBe(false);
    await expectTreeDead(pids);
  });
});
