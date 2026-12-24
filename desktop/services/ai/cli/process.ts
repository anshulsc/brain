import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CliAgentId, CliPermissionMode } from '../../../../shared/ipc/cli.js';
import { resolveSandboxCommand } from './sandbox.js';

export interface SpawnCliOptions {
  executable: string;
  args: readonly string[];
  cwd: string;
  agent?: CliAgentId;
  permissionMode?: CliPermissionMode;
  sandbox?: boolean;
  env?: Record<string, string>;
  unsetEnv?: readonly string[];
  timeoutMs: number;
  outputLimit: number;
  onPid?: (pid: number) => void;
  onStdoutChunk?: (chunk: string) => void;
  onStderrChunk?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface SpawnCliResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  processSignal: NodeJS.Signals | null;
  timedOut: boolean;
  truncated: boolean;
  sandboxed: boolean;
}

const DEFAULT_EXTRA_DIRS = [
  '.local/bin',
  '.kimi-code/bin',
  '.npm-global/bin',
];

const SYSTEM_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

/** Augments PATH with the executable's directory and standard Homebrew/local bin paths
 *  so packaged macOS Electron apps can execute Node/Go CLI shims reliably. */
export function buildCliRuntimePath(executable: string, existingPath?: string): string {
  const home = homedir();
  const dirs = [
    ...(existingPath ?? '').split(':'),
    dirname(executable),
    ...DEFAULT_EXTRA_DIRS.map((rel) => join(home, rel)),
    ...SYSTEM_DIRS,
  ];
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    ordered.push(dir);
  }
  return ordered.join(':');
}

export function findBinaryOnPath(binary: string, extraDirs: readonly string[] = []): string | null {
  const home = homedir();
  const candidates = [
    ...extraDirs,
    ...(process.env.PATH ?? '').split(':'),
    ...DEFAULT_EXTRA_DIRS.map((rel) => join(home, rel)),
    ...SYSTEM_DIRS,
  ];
  const seen = new Set<string>();
  for (const dir of candidates) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const full = join(dir, binary);
    if (existsSync(full)) return full;
  }
  return null;
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signalPidTree(pid: number, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Non-detached children need direct signalling instead.
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    /* The process exited between the liveness check and signal. */
  }
}

export function killProcessTree(child: ChildProcess, graceMs = 2_000): () => void {
  let started = false;
  let escalation: ReturnType<typeof setTimeout> | null = null;
  child.once('close', () => {
    if (escalation) clearTimeout(escalation);
  });

  return () => {
    if (started) return;
    started = true;
    if (child.exitCode !== null) return;
    if (child.pid !== undefined) signalPidTree(child.pid, 'SIGTERM');
    else {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
    escalation = setTimeout(() => {
      if (child.exitCode === null && child.pid !== undefined) {
        signalPidTree(child.pid, 'SIGKILL');
      } else if (child.exitCode === null) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }, graceMs);
    escalation.unref();
  };
}

export function terminatePid(pid: number): void {
  if (!isPidAlive(pid)) return;
  signalPidTree(pid, 'SIGTERM');
  setTimeout(() => {
    if (isPidAlive(pid)) signalPidTree(pid, 'SIGKILL');
  }, 3_000).unref();
}

export function spawnCliProcess(options: SpawnCliOptions): Promise<SpawnCliResult> {
  return new Promise<SpawnCliResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('The run was cancelled before starting.'));
      return;
    }

    const unset = new Set(options.unsetEnv ?? []);
    const baseEnv = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !unset.has(key)),
    );
    const mergedEnv: NodeJS.ProcessEnv = { ...baseEnv, ...options.env };
    mergedEnv.PATH = buildCliRuntimePath(options.executable, mergedEnv.PATH);
    const launch = resolveSandboxCommand({
      executable: options.executable,
      args: options.args,
      cwd: options.cwd,
      ...(options.agent !== undefined ? { agent: options.agent } : {}),
      ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
      ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
    });
    const child = spawn(launch.executable, launch.args, {
      cwd: options.cwd,
      env: mergedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    if (child.pid !== undefined) options.onPid?.(child.pid);

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let truncated = false;
    const killChild = killProcessTree(child, 3_000);

    const onAbort = (): void => { killChild(); };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, options.timeoutMs);

    const cleanup = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      options.onStdoutChunk?.(chunk);
      if (stdout.length + chunk.length > options.outputLimit) {
        truncated = true;
        stdout += chunk.slice(0, Math.max(0, options.outputLimit - stdout.length));
        killChild();
        return;
      }
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      options.onStderrChunk?.(chunk);
      stderr = `${stderr}${chunk}`.slice(-16_000);
    });

    child.once('error', (error) => {
      cleanup();
      reject(error);
    });
    child.once('close', (code, processSignal) => {
      cleanup();
      if (options.signal?.aborted) {
        reject(new Error('The run was stopped by the owner.'));
        return;
      }
      resolve({
        stdout,
        stderr,
        exitCode: code ?? 1,
        processSignal,
        timedOut,
        truncated,
        sandboxed: launch.sandboxed,
      });
    });
  });
}
