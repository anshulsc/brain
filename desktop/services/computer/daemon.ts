import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { killProcessTree } from '../ai/cli/process.js';

interface PendingCall {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface DaemonConnection {
  process: ChildProcess;
  killChild: () => void;
  pending: Map<string, PendingCall>;
  buffer: string;
}

const REQUEST_TIMEOUT_MS = 35_000;

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/**
 * Manages a persistent BrainComputerHelper daemon over private stdin/stdout JSON-RPC pipes.
 * Private pipes avoid socket files, token races, and sandbox AF_UNIX restrictions while
 * keeping AX element indexes warm across steps.
 */
export class ComputerDaemonClient {
  private readonly executablePath: () => string;
  private active: DaemonConnection | null = null;
  private starting: Promise<DaemonConnection> | null = null;
  private startingConn: DaemonConnection | null = null;
  private stoppedEpoch = 0;

  constructor(executablePath: () => string) {
    this.executablePath = executablePath;
  }

  async call(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const connection = await this.ensureConnected();
    return this.send(connection, method, params, timeoutMs);
  }

  stop(): void {
    this.stoppedEpoch += 1;
    const current = this.active;
    const inFlight = this.startingConn;
    this.active = null;
    this.starting = null;
    this.startingConn = null;
    if (inFlight && inFlight !== current) {
      this.teardown(inFlight, 'Computer helper daemon stopped.');
    }
    if (current) {
      this.teardown(current, 'Computer helper daemon stopped.');
    }
  }

  private async ensureConnected(): Promise<DaemonConnection> {
    if (this.active && this.active.process.exitCode === null && !this.active.process.stdin?.destroyed) {
      return this.active;
    }
    const myEpoch = this.stoppedEpoch;
    if (this.starting) {
      const conn = await this.starting;
      if (this.stoppedEpoch !== myEpoch) {
        this.teardown(conn, 'Computer helper daemon stopped.');
        throw new Error('Computer helper daemon stopped.');
      }
      return conn;
    }
    const pendingStart = this.start(myEpoch);
    this.starting = pendingStart;
    try {
      const conn = await pendingStart;
      if (this.stoppedEpoch !== myEpoch) {
        this.teardown(conn, 'Computer helper daemon stopped.');
        throw new Error('Computer helper daemon stopped.');
      }
      this.active = conn;
      return conn;
    } finally {
      if (this.starting === pendingStart) this.starting = null;
    }
  }

  private async start(myEpoch: number): Promise<DaemonConnection> {
    const child = spawn(this.executablePath(), ['--agent-stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const conn: DaemonConnection = {
      process: child,
      killChild: killProcessTree(child, 2_000),
      pending: new Map(),
      buffer: '',
    };
    this.startingConn = conn;
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
    child.stdin.on('error', () => {
      if (this.active === conn) this.active = null;
      this.teardown(conn, 'BrainComputerHelper stdin stream closed.');
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (conn.buffer.length + chunk.length > 32 * 1024 * 1024) {
        if (this.active === conn) this.active = null;
        this.teardown(conn, 'BrainComputerHelper response exceeded 32 MB safety cap.');
        return;
      }
      conn.buffer += chunk;
      let newline = conn.buffer.indexOf('\n');
      while (newline !== -1) {
        const line = conn.buffer.slice(0, newline).trim();
        conn.buffer = conn.buffer.slice(newline + 1);
        if (line) this.handleLine(conn, line);
        newline = conn.buffer.indexOf('\n');
      }
    });
    child.once('exit', (code) => {
      if (this.active === conn) this.active = null;
      const detail = stderr.trim();
      const reason = detail
        ? `BrainComputerHelper exited (${String(code)}): ${detail}`
        : `BrainComputerHelper exited (${String(code)}).`;
      this.teardown(conn, reason);
    });
    child.once('error', (error) => {
      if (this.active === conn) this.active = null;
      this.teardown(conn, `BrainComputerHelper spawn failed: ${error.message}`);
    });

    try {
      await this.send(conn, 'handshake', {}, 5_000);
      if (this.stoppedEpoch !== myEpoch) {
        this.teardown(conn, 'Computer helper daemon stopped.');
        throw new Error('Computer helper daemon stopped.');
      }
      return conn;
    } catch (error) {
      this.teardown(conn, error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      if (this.startingConn === conn) this.startingConn = null;
    }
  }

  private handleLine(conn: DaemonConnection, line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const frame = asRecord(parsed);
    const id = typeof frame.id === 'string' ? frame.id : '';
    const pending = conn.pending.get(id);
    if (!pending) return;
    conn.pending.delete(id);
    clearTimeout(pending.timer);
    if (frame.ok === true) {
      pending.resolve(asRecord(frame.result));
      return;
    }
    const err = asRecord(frame.error);
    const code = typeof err.code === 'string' ? err.code : 'helper_error';
    const message = typeof err.message === 'string' ? err.message : 'Helper action failed.';
    pending.reject(new Error(`${code}: ${message}`));
  }

  private send(
    conn: DaemonConnection,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const stdin = conn.process.stdin;
      if (!stdin || stdin.destroyed || conn.process.exitCode !== null) {
        reject(new Error('Computer helper process is closed.'));
        return;
      }
      const id = randomUUID();
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        reject(new Error(`action_timeout: ${method} timed out after ${String(timeoutMs)}ms.`));
      }, timeoutMs);
      timer.unref();
      conn.pending.set(id, { resolve, reject, timer });
      stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  private teardown(conn: DaemonConnection, reason: string): void {
    for (const [id, pending] of conn.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      conn.pending.delete(id);
    }
    try { conn.process.stdin?.end(); } catch { /* ignore */ }
    if (conn.process.exitCode === null) {
      conn.killChild();
    }
  }
}
