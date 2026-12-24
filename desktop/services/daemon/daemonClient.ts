import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import type { OrchDaemonStatus } from '../../../shared/ipc/orchestration.js';

export interface BrainDaemonPaths {
  daemonDir: string;
  scriptPath: string;
  orchDbPath: string;
  automationsPath: string;
}

function socketFile(dir: string): string {
  return join(dir, 'braind.sock');
}

function tokenFile(dir: string): string {
  return join(dir, 'braind.token');
}

function pidFile(dir: string): string {
  return join(dir, 'braind.pid');
}

function statusFile(dir: string): string {
  return join(dir, 'braind.status.json');
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readHeartbeatFallback(dir: string, sockPath: string): OrchDaemonStatus | null {
  try {
    const rawPid = Number(readFileSync(pidFile(dir), 'utf8').trim());
    if (!isPidAlive(rawPid)) return null;
    const raw = JSON.parse(readFileSync(statusFile(dir), 'utf8')) as Record<string, unknown>;
    const startedAt = typeof raw.startedAt === 'number' ? raw.startedAt : Date.now();
    return {
      running: true,
      pid: rawPid,
      socketPath: sockPath,
      startedAt,
      runsCount: typeof raw.runsCount === 'number' ? raw.runsCount : 0,
      automationsCount: typeof raw.automationsCount === 'number' ? raw.automationsCount : 0,
      uptimeMs: Math.max(0, Date.now() - startedAt),
    };
  } catch {
    return null;
  }
}

function readToken(dir: string): string | null {
  try {
    return readFileSync(tokenFile(dir), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

export function callBrainDaemon(
  daemonDir: string,
  method: string,
  timeoutMs = 2_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const sockPath = socketFile(daemonDir);
    const token = readToken(daemonDir);
    if (!existsSync(sockPath) || !token) {
      reject(new Error('braind is not running.'));
      return;
    }
    const client = net.createConnection(sockPath);
    let buf = '';
    let settled = false;
    const finish = (error: Error | null, result?: Record<string, unknown>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        client.destroy();
        reject(error);
      } else {
        if (!result) {
          finish(new Error('braind returned no result.'));
          return;
        }
        client.end();
        resolve(result);
      }
    };
    const timer = setTimeout(() => {
      finish(new Error('braind RPC timed out.'));
    }, timeoutMs);
    timer.unref();

    client.setEncoding('utf8');
    client.on('error', (error) => {
      finish(error);
    });
    client.once('close', () => {
      if (!settled) finish(new Error('braind closed the socket without answering.'));
    });
    client.on('connect', () => {
      client.write(`${JSON.stringify({ method, token })}\n`);
    });
    client.on('data', (chunk: string) => {
      buf += chunk;
      if (buf.length > 262_144) {
        finish(new Error('braind response exceeded 256 KB.'));
        return;
      }
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const line = buf.slice(0, nl);
      try {
        const parsed = JSON.parse(line) as { ok?: boolean; result?: Record<string, unknown>; error?: string };
        if (parsed.ok && parsed.result) {
          finish(null, parsed.result);
        } else {
          finish(new Error(parsed.error ?? 'braind RPC failed.'));
        }
      } catch {
        finish(new Error('Malformed response from braind.'));
      }
    });
  });
}

export async function getBrainDaemonStatus(paths: BrainDaemonPaths): Promise<OrchDaemonStatus> {
  const sockPath = socketFile(paths.daemonDir);
  try {
    const res = await callBrainDaemon(paths.daemonDir, 'status');
    return {
      running: true,
      pid: typeof res.pid === 'number' ? res.pid : null,
      socketPath: sockPath,
      startedAt: typeof res.startedAt === 'number' ? res.startedAt : null,
      runsCount: typeof res.runsCount === 'number' ? res.runsCount : 0,
      automationsCount: typeof res.automationsCount === 'number' ? res.automationsCount : 0,
      uptimeMs: typeof res.uptimeMs === 'number' ? res.uptimeMs : 0,
    };
  } catch {
    const fallback = readHeartbeatFallback(paths.daemonDir, sockPath);
    if (fallback) return fallback;
    return {
      running: false,
      pid: null,
      socketPath: sockPath,
      startedAt: null,
      runsCount: 0,
      automationsCount: 0,
      uptimeMs: 0,
    };
  }
}

export async function startBrainDaemon(paths: BrainDaemonPaths): Promise<OrchDaemonStatus> {
  const current = await getBrainDaemonStatus(paths);
  if (current.running) return current;
  if (!existsSync(paths.scriptPath)) {
    throw new Error(`braind script missing at ${paths.scriptPath}`);
  }

  const child = spawn(process.execPath, [paths.scriptPath], {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      BRAIN_DAEMON_DIR: paths.daemonDir,
      BRAIN_ORCH_DB: paths.orchDbPath,
      BRAIN_AUTOMATIONS_PATH: paths.automationsPath,
    },
  });
  child.on('error', () => undefined);
  child.unref();

  const deadline = Date.now() + 3_500;
  while (Date.now() < deadline) {
    const status = await getBrainDaemonStatus(paths);
    if (status.running) return status;
    await new Promise((r) => setTimeout(r, 120));
  }
  return getBrainDaemonStatus(paths);
}

export async function stopBrainDaemon(paths: BrainDaemonPaths): Promise<OrchDaemonStatus> {
  try {
    await callBrainDaemon(paths.daemonDir, 'shutdown', 1_500);
  } catch {
    // Fallback to SIGTERM via saved PID file.
    try {
      const pid = Number(readFileSync(pidFile(paths.daemonDir), 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGTERM');
    } catch {
      /* ignore */
    }
    rmSync(socketFile(paths.daemonDir), { force: true });
    rmSync(pidFile(paths.daemonDir), { force: true });
    rmSync(statusFile(paths.daemonDir), { force: true });
  }
  await new Promise((r) => setTimeout(r, 150));
  return getBrainDaemonStatus(paths);
}
