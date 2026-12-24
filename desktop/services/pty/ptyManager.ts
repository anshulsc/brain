import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { CliAgentId } from '../../../shared/ipc/cli.js';
import type { OrchPtyCreateInput, OrchPtySession } from '../../../shared/ipc/orchestration.js';
import { buildCliRuntimePath, killProcessTree } from '../ai/cli/process.js';
import { getCliAdapter } from '../ai/cli/registry.js';
import type { HibernatableResource } from '../orchestration/hibernation.js';

const MAX_ACTIVE_PTYS = 12;
const MAX_BUFFER_CHARS = 96_000;
const MAX_LINE_BUFFER_CHARS = 2 * 1024 * 1024;
const MAX_EXITED_HISTORY = 10;
const EXITED_HISTORY_TTL_MS = 5 * 60_000;
const OUTPUT_FLUSH_MS = 25;

export interface PtyManagerCallbacks {
  onOutput: (ptyId: string, chunk: string) => void;
  onExit: (ptyId: string, exitCode: number) => void;
}

export interface PtyManagerOptions {
  /** Opt-in OSC 133 semantic prompt/command hooks for standard zsh/bash shells (never alters ~/.zshrc). */
  shellIntegration?: boolean;
}

export interface InteractiveCliLaunch {
  executable: string;
  args: string[];
  displayCommand: string;
  title: string;
}

function defaultInteractiveShell(): string {
  const envShell = process.env.SHELL?.trim();
  if (envShell && existsSync(envShell)) return envShell;
  if (existsSync('/bin/zsh')) return '/bin/zsh';
  return '/bin/sh';
}

/**
 * Builds an interactive CLI resume command for seamless Chat <-> PTY handoff,
 * or falls back to the user's interactive login shell when no agent is specified.
 */
export function buildInteractiveCliLaunch(input: OrchPtyCreateInput): InteractiveCliLaunch {
  if (input.agentId) {
    const adapter = getCliAdapter(input.agentId);
    const executable = adapter.findExecutable();
    if (!executable) {
      throw new Error(`${adapter.label} CLI (\`${adapter.binary}\`) was not found on PATH.`);
    }
    const sid = input.sessionId?.trim();
    let args: string[];
    if (sid) {
      switch (input.agentId) {
        case 'claude':
        case 'gemini':
        case 'antigravity':
          args = ['--resume', sid];
          break;
        case 'kimi':
        case 'opencode':
          args = ['--session', sid];
          break;
        case 'codex':
          args = ['resume', sid];
          break;
      }
    } else {
      args = [];
    }
    const displayCommand = [adapter.binary, ...args].join(' ');
    return {
      executable,
      args,
      displayCommand,
      title: input.title?.trim() || `${adapter.label} PTY`,
    };
  }

  const shell = defaultInteractiveShell();
  const shellName = basename(shell) || 'shell';
  return {
    executable: shell,
    args: ['-l'],
    displayCommand: `${shellName} -l`,
    title: input.title?.trim() || `${basename(input.workspacePath) || 'Workspace'} (${shellName})`,
  };
}

interface LivePtyRecord {
  session: OrchPtySession;
  child: ChildProcess;
  bufferChunks: string[];
  bufferChars: number;
  pendingOutput: string[];
  flushTimer: ReturnType<typeof setTimeout> | null;
  pendingInitialCommand: string | null;
  initialCommandTimer: ReturnType<typeof setTimeout> | null;
  exited: boolean;
  hibernating: boolean;
  createInput: OrchPtyCreateInput;
  cols: number;
  rows: number;
}

interface ExitedPtyRecord {
  session: OrchPtySession;
  buffer: string;
  exitedAt: number;
}

interface HibernatedPtyRecord {
  session: OrchPtySession;
  createInput: OrchPtyCreateInput;
  buffer: string;
  cols: number;
  rows: number;
}

function findPythonBinary(): string {
  for (const candidate of ['/usr/bin/python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3']) {
    if (existsSync(candidate)) return candidate;
  }
  return 'python3';
}

/**
 * Manages real POSIX interactive pseudo-terminals without native Node addon builds,
 * using macOS/Linux's built-in Python `pty` module as an isolated bridge subprocess.
 */
export class PtyManager {
  private readonly bridgeScriptPath: string;
  private readonly callbacks: PtyManagerCallbacks;
  private readonly sessions = new Map<string, LivePtyRecord>();
  private readonly hibernated = new Map<string, HibernatedPtyRecord>();
  private readonly exitedHistory = new Map<string, ExitedPtyRecord>();

  constructor(bridgeScriptPath: string, callbacks: PtyManagerCallbacks) {
    this.bridgeScriptPath = bridgeScriptPath;
    this.callbacks = callbacks;
  }

  private pruneExitedHistory(): void {
    const now = Date.now();
    for (const [id, item] of this.exitedHistory) {
      if (now - item.exitedAt > EXITED_HISTORY_TTL_MS) {
        this.exitedHistory.delete(id);
      }
    }
    while (this.exitedHistory.size > MAX_EXITED_HISTORY) {
      const oldestKey = this.exitedHistory.keys().next().value;
      if (oldestKey === undefined) break;
      this.exitedHistory.delete(oldestKey);
    }
  }

  private joinBuffer(record: LivePtyRecord): string {
    if (record.bufferChunks.length === 0) return '';
    const joined = record.bufferChunks.join('');
    return joined.length > MAX_BUFFER_CHARS ? joined.slice(-MAX_BUFFER_CHARS) : joined;
  }

  private flushPendingOutput(record: LivePtyRecord): void {
    if (record.flushTimer) {
      clearTimeout(record.flushTimer);
      record.flushTimer = null;
    }
    if (record.pendingOutput.length === 0) return;
    const batch = record.pendingOutput.join('');
    record.pendingOutput.length = 0;
    if (batch) {
      this.callbacks.onOutput(record.session.id, batch);
    }
  }

  private appendOutput(record: LivePtyRecord, chunk: string): void {
    if (!chunk) return;
    record.bufferChunks.push(chunk);
    record.bufferChars += chunk.length;
    while (record.bufferChars > MAX_BUFFER_CHARS && record.bufferChunks.length > 1) {
      const removed = record.bufferChunks.shift();
      if (removed !== undefined) {
        record.bufferChars -= removed.length;
      }
    }
    if (record.bufferChars > MAX_BUFFER_CHARS && record.bufferChunks.length === 1) {
      const only = record.bufferChunks[0] ?? '';
      const trimmed = only.slice(-MAX_BUFFER_CHARS);
      record.bufferChunks[0] = trimmed;
      record.bufferChars = trimmed.length;
    }

    record.pendingOutput.push(chunk);
    if (!record.flushTimer) {
      record.flushTimer = setTimeout(() => {
        this.flushPendingOutput(record);
      }, OUTPUT_FLUSH_MS);
      record.flushTimer.unref();
    }
  }

  private markExited(record: LivePtyRecord, code: number): void {
    if (record.exited || record.hibernating) return;
    record.exited = true;
    this.flushPendingOutput(record);
    if (record.initialCommandTimer) {
      clearTimeout(record.initialCommandTimer);
      record.initialCommandTimer = null;
    }
    record.pendingInitialCommand = null;
    record.session.alive = false;
    record.session.exitCode = code;
    this.sessions.delete(record.session.id);
    this.exitedHistory.set(record.session.id, {
      session: { ...record.session },
      buffer: this.joinBuffer(record),
      exitedAt: Date.now(),
    });
    this.pruneExitedHistory();
    this.callbacks.onExit(record.session.id, code);
  }

  create(input: OrchPtyCreateInput): OrchPtySession {
    return this.spawn(input);
  }

  private spawn(input: OrchPtyCreateInput, restore?: HibernatedPtyRecord): OrchPtySession {
    this.pruneExitedHistory();
    if (this.sessions.size >= MAX_ACTIVE_PTYS) {
      throw new Error(`Maximum of ${String(MAX_ACTIVE_PTYS)} interactive terminals reached.`);
    }
    if (!existsSync(this.bridgeScriptPath)) {
      throw new Error(`PTY bridge script missing at ${this.bridgeScriptPath}`);
    }

    const cols = restore?.cols ?? Math.max(20, Math.min(400, Math.trunc(input.cols ?? 100)));
    const rows = restore?.rows ?? Math.max(6, Math.min(200, Math.trunc(input.rows ?? 30)));
    const launch = buildInteractiveCliLaunch(input);
    const id = restore?.session.id ?? `pty_${randomUUID().slice(0, 10)}`;

    const mergedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      PATH: buildCliRuntimePath(launch.executable, process.env.PATH),
    };

    const child = spawn(
      findPythonBinary(),
      [this.bridgeScriptPath, String(cols), String(rows), launch.executable, ...launch.args],
      {
        cwd: input.workspacePath,
        env: mergedEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      },
    );

    const session: OrchPtySession = {
      id,
      title: launch.title,
      workspacePath: input.workspacePath,
      command: launch.displayCommand,
      pid: child.pid ?? null,
      alive: true,
      exitCode: null,
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      createdAt: restore?.session.createdAt ?? Date.now(),
    };

    const restoredBuffer = restore?.buffer ?? '';
    const record: LivePtyRecord = {
      session,
      child,
      bufferChunks: restoredBuffer ? [restoredBuffer] : [],
      bufferChars: restoredBuffer.length,
      pendingOutput: [],
      flushTimer: null,
      pendingInitialCommand: restore ? null : (input.initialCommand?.trim() || null),
      initialCommandTimer: null,
      exited: false,
      hibernating: false,
      createInput: { ...input },
      cols,
      rows,
    };
    this.sessions.set(id, record);

    child.on('error', () => {
      this.markExited(record, 1);
    });
    child.stdin.on('error', () => {
      this.markExited(record, 1);
    });

    let lineBuf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (raw: string) => {
      lineBuf += raw;
      if (lineBuf.length > MAX_LINE_BUFFER_CHARS) {
        lineBuf = lineBuf.slice(-MAX_LINE_BUFFER_CHARS);
      }
      let nl = lineBuf.indexOf('\n');
      while (nl !== -1) {
        const line = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (line) this.handleBridgeMessage(record, line);
        nl = lineBuf.indexOf('\n');
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (errText: string) => {
      if (!errText) return;
      this.appendOutput(record, errText);
    });

    child.once('close', (code) => {
      this.markExited(record, code ?? 0);
    });

    if (record.pendingInitialCommand) {
      // Fallback flush in case the spawned shell/command does not print an initial prompt banner.
      record.initialCommandTimer = setTimeout(() => {
        record.initialCommandTimer = null;
        this.flushInitialCommand(record);
      }, 650);
      record.initialCommandTimer.unref();
    }

    return { ...session };
  }

  private flushInitialCommand(record: LivePtyRecord): void {
    const cmd = record.pendingInitialCommand;
    if (!cmd || !record.session.alive || record.exited) return;
    record.pendingInitialCommand = null;
    if (record.initialCommandTimer) {
      clearTimeout(record.initialCommandTimer);
      record.initialCommandTimer = null;
    }
    this.write(record.session.id, `${cmd}\n`);
  }

  private handleBridgeMessage(record: LivePtyRecord, line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    const msg = parsed as Record<string, unknown>;
    if (msg.op === 'ready' && typeof msg.pid === 'number') {
      record.session.pid = msg.pid;
    } else if (msg.op === 'data' && typeof msg.b64 === 'string') {
      const chunk = Buffer.from(msg.b64, 'base64').toString('utf8');
      if (!chunk) return;
      this.appendOutput(record, chunk);
      if (record.pendingInitialCommand) {
        if (record.initialCommandTimer) clearTimeout(record.initialCommandTimer);
        record.initialCommandTimer = setTimeout(() => {
          record.initialCommandTimer = null;
          this.flushInitialCommand(record);
        }, 60);
        record.initialCommandTimer.unref();
      }
    } else if (msg.op === 'exit') {
      const code = typeof msg.code === 'number' ? msg.code : 0;
      this.markExited(record, code);
    }
  }

  write(ptyId: string, data: string): boolean {
    const rec = this.sessions.get(ptyId);
    if (!rec || !rec.session.alive || rec.exited || !rec.child.stdin || rec.child.stdin.destroyed) {
      return false;
    }
    try {
      rec.child.stdin.write(`${JSON.stringify({ op: 'input', data })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  resize(ptyId: string, cols: number, rows: number): boolean {
    const rec = this.sessions.get(ptyId);
    if (!rec || !rec.session.alive || rec.exited || !rec.child.stdin || rec.child.stdin.destroyed) {
      return false;
    }
    try {
      rec.child.stdin.write(
        `${JSON.stringify({
          op: 'resize',
          cols: Math.max(20, Math.min(400, Math.trunc(cols))),
          rows: Math.max(6, Math.min(200, Math.trunc(rows))),
        })}\n`,
      );
      return true;
    } catch {
      return false;
    }
  }

  close(ptyId: string): boolean {
    const rec = this.sessions.get(ptyId);
    if (!rec) {
      return this.hibernated.delete(ptyId) || this.exitedHistory.delete(ptyId);
    }
    this.sessions.delete(ptyId);
    this.exitedHistory.delete(ptyId);
    if (rec.flushTimer) {
      clearTimeout(rec.flushTimer);
      rec.flushTimer = null;
    }
    if (rec.initialCommandTimer) {
      clearTimeout(rec.initialCommandTimer);
      rec.initialCommandTimer = null;
    }
    rec.pendingInitialCommand = null;
    rec.exited = true;
    if (rec.session.alive) {
      rec.session.alive = false;
      try {
        rec.child.stdin?.end();
      } catch {
        /* ignore */
      }
      killProcessTree(rec.child, 2_000)();
    }
    return true;
  }

  hibernate(ptyId: string): boolean {
    const record = this.sessions.get(ptyId);
    if (!record) return this.hibernated.has(ptyId);
    record.hibernating = true;
    this.sessions.delete(ptyId);
    if (record.initialCommandTimer) clearTimeout(record.initialCommandTimer);
    if (record.flushTimer) clearTimeout(record.flushTimer);
    record.initialCommandTimer = null;
    record.flushTimer = null;
    record.pendingInitialCommand = null;
    record.pendingOutput.length = 0;
    record.session.alive = false;
    record.session.pid = null;
    const createInput: OrchPtyCreateInput = {
      ...record.createInput,
      ...(record.session.sessionId !== undefined ? { sessionId: record.session.sessionId } : {}),
      cols: record.cols,
      rows: record.rows,
    };
    delete createInput.initialCommand;
    this.hibernated.set(ptyId, {
      session: { ...record.session },
      createInput,
      buffer: this.joinBuffer(record),
      cols: record.cols,
      rows: record.rows,
    });
    try {
      record.child.stdin?.end();
    } catch {
      /* The bridge may already be closed. */
    }
    killProcessTree(record.child, 2_000)();
    return true;
  }

  wake(ptyId: string): OrchPtySession | null {
    const saved = this.hibernated.get(ptyId);
    if (!saved) return null;
    const restored: HibernatedPtyRecord = {
      ...saved,
      session: { ...saved.session, alive: true, exitCode: null },
    };
    const session = this.spawn(saved.createInput, restored);
    this.hibernated.delete(ptyId);
    return session;
  }

  isHibernated(ptyId: string): boolean {
    return this.hibernated.has(ptyId);
  }

  listHibernatableResources(): HibernatableResource[] {
    return [...this.sessions.values()]
      .filter((record) => record.session.agentId !== undefined)
      .map((record) => {
        const ptyId = record.session.id;
        return {
          id: `pty:${ptyId}`,
          kind: 'pty',
          label: record.session.title,
          snapshotState: () => ({ ptyId, protocolVersion: 1 }),
          hibernate: () => {
            if (!this.hibernate(ptyId)) throw new Error(`Unable to hibernate PTY ${ptyId}.`);
          },
          wake: () => {
            if (!this.wake(ptyId)) throw new Error(`Unable to wake PTY ${ptyId}.`);
          },
        };
      });
  }

  list(): OrchPtySession[] {
    this.pruneExitedHistory();
    const active = Array.from(this.sessions.values()).map((r) => ({ ...r.session }));
    const dormant = Array.from(this.hibernated.values()).map((r) => ({ ...r.session }));
    const exited = Array.from(this.exitedHistory.values()).map((r) => ({ ...r.session }));
    return [...active, ...dormant, ...exited];
  }

  getBuffer(ptyId: string): string {
    const live = this.sessions.get(ptyId);
    if (live) return this.joinBuffer(live);
    const dormant = this.hibernated.get(ptyId);
    if (dormant) return dormant.buffer;
    this.pruneExitedHistory();
    return this.exitedHistory.get(ptyId)?.buffer ?? '';
  }

  closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.close(id);
    }
    this.hibernated.clear();
    this.exitedHistory.clear();
  }
}

export type { CliAgentId };
