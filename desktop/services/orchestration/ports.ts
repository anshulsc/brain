import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { OrchWorkspacePort } from '../../../shared/ipc/orchestration.js';

const runFile = promisify(execFile);

export interface RawLsofListener {
  pid: number;
  command: string;
  port: number;
  host: string;
}

/** Parses `lsof -nP -iTCP -sTCP:LISTEN -F pcn` machine-readable output into listening TCP sockets. */
export function parseLsofListeners(stdout: string): RawLsofListener[] {
  const results: RawLsofListener[] = [];
  let pid = 0;
  let command = '';

  for (const rawLine of stdout.split('\n')) {
    if (!rawLine) continue;
    const tag = rawLine[0];
    const value = rawLine.slice(1).trim();
    if (tag === 'p') {
      pid = Number.parseInt(value, 10) || 0;
      command = '';
    } else if (tag === 'c') {
      command = value;
    } else if (tag === 'n' && pid > 0) {
      // Examples: "127.0.0.1:5173", "*:3000", "[::1]:4173"
      const match = /^(.*):(\d+)$/.exec(value);
      if (!match) continue;
      const hostRaw = match[1] ?? '';
      const port = Number.parseInt(match[2] ?? '', 10);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) continue;
      const host =
        hostRaw === '*' || hostRaw === '0.0.0.0' || hostRaw === '[::]' || hostRaw === '[::1]' || hostRaw === '127.0.0.1'
          ? 'localhost'
          : hostRaw.replace(/^\[|\]$/g, '');
      results.push({ pid, command: command || 'process', port, host });
    }
  }
  return results;
}

/** Parses `lsof -a -d cwd -F pn` output into a PID -> CWD lookup map. */
export function parseLsofCwds(stdout: string): Map<number, string> {
  const map = new Map<number, string>();
  let pid = 0;
  for (const rawLine of stdout.split('\n')) {
    if (!rawLine) continue;
    const tag = rawLine[0];
    const value = rawLine.slice(1).trim();
    if (tag === 'p') {
      pid = Number.parseInt(value, 10) || 0;
    } else if (tag === 'n' && pid > 0 && value.startsWith('/')) {
      map.set(pid, value);
    }
  }
  return map;
}

function realOrAbs(dirPath: string): string {
  const abs = resolve(dirPath);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * Discovers active local TCP listening ports, classifying processes whose CWD is inside
 * `workspacePath` as `'workspace'` and other local dev ports as `'other'`.
 */
export async function listWorkspaceListeningPorts(
  workspacePath: string,
): Promise<OrchWorkspacePort[]> {
  if (process.platform === 'win32') return [];
  const realWorkspace = realOrAbs(workspacePath);

  let listenersRaw: string;
  try {
    const res = await runFile('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'], {
      timeout: 3_000,
      maxBuffer: 2_000_000,
    });
    listenersRaw = res.stdout;
  } catch {
    return [];
  }

  const parsed = parseLsofListeners(listenersRaw);
  if (parsed.length === 0) return [];

  // Deduplicate by port (keeping first listener per port).
  const byPort = new Map<number, RawLsofListener>();
  for (const entry of parsed) {
    if (!byPort.has(entry.port)) byPort.set(entry.port, entry);
  }

  const uniquePids = Array.from(new Set(Array.from(byPort.values()).map((e) => e.pid)));
  let cwdByPid = new Map<number, string>();
  if (uniquePids.length > 0) {
    try {
      const cwdRes = await runFile(
        'lsof',
        ['-nP', '-a', '-d', 'cwd', '-p', uniquePids.join(','), '-F', 'pn'],
        { timeout: 3_000, maxBuffer: 2_000_000 },
      );
      cwdByPid = parseLsofCwds(cwdRes.stdout);
    } catch {
      cwdByPid = new Map();
    }
  }

  const ports: OrchWorkspacePort[] = [];
  for (const item of byPort.values()) {
    const rawCwd = cwdByPid.get(item.pid);
    const realCwd = rawCwd ? realOrAbs(rawCwd) : null;
    const isWorkspace =
      realCwd !== null &&
      (realCwd === realWorkspace || realCwd.startsWith(`${realWorkspace}${sep}`));
    ports.push({
      port: item.port,
      pid: item.pid,
      processName: item.command,
      url: `http://${item.host}:${String(item.port)}`,
      scope: isWorkspace ? 'workspace' : 'other',
      ...(realCwd ? { cwd: realCwd } : {}),
    });
  }

  return ports
    .sort((a, b) => {
      if (a.scope !== b.scope) return a.scope === 'workspace' ? -1 : 1;
      return a.port - b.port;
    })
    .slice(0, 24);
}
