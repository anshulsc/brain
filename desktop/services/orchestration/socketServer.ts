import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OrchestrationDb } from './db.js';

export interface OrchSocketCallbacks {
  onWorkerDone: (runId: string, dispatchId: string) => void;
  onWorkerQuestion: (runId: string, dispatchId: string, subject: string, body: string) => void;
  onDecisionGate: (runId: string, gateId: string) => void;
  onBrowserCommand?: (
    op: 'screenshot' | 'eval',
    expr?: string,
  ) => Promise<Record<string, unknown>>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * Local Unix-domain-socket callback server for spawned orchestration worker CLIs.
 * Every request is authenticated against the dispatch's SHA-256 token hash.
 */
export class OrchSocketServer {
  readonly socketPath: string;
  private readonly socketDir: string;
  private readonly server: net.Server;
  private readonly sockets = new Set<net.Socket>();
  private readonly db: OrchestrationDb;
  private readonly callbacks: OrchSocketCallbacks;
  private dirCreated = false;

  constructor(db: OrchestrationDb, callbacks: OrchSocketCallbacks) {
    this.db = db;
    this.callbacks = callbacks;
    const baseTmp = process.platform === 'darwin' && existsSync('/tmp') ? '/tmp' : tmpdir();
    this.socketDir = join(baseTmp, `brain-orch-${randomUUID().slice(0, 12)}`);
    this.socketPath = join(this.socketDir, 'orch.sock');
    this.server = net.createServer((socket) => {
      this.handleConnection(socket);
    });
    this.server.maxConnections = 64;
    // Persistent error listener prevents uncaught EventEmitter errors after startup.
    this.server.on('error', () => {
      /* Startup errors are forwarded via onStartError; post-startup socket errors stay isolated. */
    });
  }

  start(): Promise<void> {
    if (!this.dirCreated) {
      mkdirSync(this.socketDir, { recursive: true, mode: 0o700 });
      try { chmodSync(this.socketDir, 0o700); } catch { /* ignore */ }
      this.dirCreated = true;
    }
    return new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.server.off('error', onError);
        try { chmodSync(this.socketPath, 0o600); } catch { /* ignore */ }
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.socketPath);
    });
  }

  close(): void {
    for (const socket of this.sockets) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    this.sockets.clear();
    try { this.server.close(); } catch { /* ignore */ }
    if (this.dirCreated) {
      this.dirCreated = false;
      rmSync(this.socketDir, { recursive: true, force: true });
    }
  }

  private handleConnection(socket: net.Socket): void {
    const MAX_BUFFER_BYTES = 262_144;
    this.sockets.add(socket);
    socket.once('close', () => {
      this.sockets.delete(socket);
    });
    socket.setTimeout(30_000, () => {
      socket.destroy();
    });
    socket.setEncoding('utf8');
    socket.on('error', () => {
      socket.destroy();
    });
    let buffer = '';
    socket.on('data', (chunk: string) => {
      if (buffer.length + chunk.length > MAX_BUFFER_BYTES) {
        socket.end(`${JSON.stringify({ ok: false, error: 'payload_too_large' })}\n`);
        socket.destroy();
        return;
      }
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line && !socket.destroyed) {
          void Promise.resolve(this.handleRawRequestAsync(line))
            .then((response) => {
              if (!socket.destroyed) socket.write(`${JSON.stringify(response)}\n`);
            })
            .catch((error: unknown) => {
              if (!socket.destroyed) {
                const message = error instanceof Error ? error.message : String(error);
                socket.write(`${JSON.stringify({ ok: false, error: message })}\n`);
              }
            });
        }
        nl = buffer.indexOf('\n');
      }
    });
  }

  private safeVerifyDispatchToken(dispatchId: string, token: string): ReturnType<OrchestrationDb['verifyDispatchToken']> {
    try {
      return this.db.verifyDispatchToken(dispatchId, token);
    } catch {
      return null;
    }
  }

  handleRawRequest(line: string): Record<string, unknown> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { ok: false, error: 'Malformed JSON request.' };
    }
    const req = asRecord(parsed);
    const method = str(req.method);
    const dispatchId = str(req.dispatchId);
    const token = str(req.token);
    const params = asRecord(req.params);

    const dispatch = this.safeVerifyDispatchToken(dispatchId, token);
    if (!dispatch) {
      return { ok: false, error: 'unauthorized: invalid dispatch token.' };
    }

    try {
      switch (method) {
        case 'done': {
          const outcome = params.outcome === 'failed' ? 'failed' : 'succeeded';
          const summary = str(params.summary).trim() || 'Completed.';
          const evidence = str(params.evidence).trim();
          const settled = this.db.settleDispatch({
            dispatchId: dispatch.id,
            outcome,
            summary,
            evidence,
          });
          this.callbacks.onWorkerDone(settled.runId, dispatch.id);
          return { ok: true, result: { settled: true, taskId: settled.taskId, convergence: settled.convergence } };
        }
        case 'ask': {
          const subject = str(params.subject).trim() || 'Worker question';
          const body = str(params.body).trim();
          if (!body) return { ok: false, error: 'invalid_argument: ask requires body.' };
          const msg = this.db.recordMessage({
            runId: dispatch.runId,
            dispatchId: dispatch.id,
            fromHandle: dispatch.id,
            toHandle: 'coordinator',
            kind: 'question',
            subject,
            body,
          });
          this.callbacks.onWorkerQuestion(dispatch.runId, dispatch.id, subject, body);
          return { ok: true, result: { messageId: msg.id } };
        }
        case 'gate': {
          const question = str(params.question).trim();
          if (!question) return { ok: false, error: 'invalid_argument: gate requires question.' };
          const options = Array.isArray(params.options)
            ? params.options.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            : undefined;
          const gate = this.db.openDecisionGate({
            dispatchId: dispatch.id,
            question,
            ...(options !== undefined ? { options } : {}),
          });
          this.callbacks.onDecisionGate(dispatch.runId, gate.id);
          return { ok: true, result: { gateId: gate.id, status: gate.status } };
        }
        case 'check': {
          const messages = this.db.consumeUnreadMessages(dispatch.id);
          return { ok: true, result: { messages } };
        }
        default:
          return { ok: false, error: `Unknown orchestration method: ${method}` };
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async handleRawRequestAsync(line: string): Promise<Record<string, unknown>> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { ok: false, error: 'Malformed JSON request.' };
    }
    const req = asRecord(parsed);
    if (str(req.method) !== 'browser') {
      return this.handleRawRequest(line);
    }
    const dispatch = this.safeVerifyDispatchToken(str(req.dispatchId), str(req.token));
    if (!dispatch) {
      return { ok: false, error: 'unauthorized: invalid dispatch token.' };
    }
    if (!this.callbacks.onBrowserCommand) {
      return { ok: false, error: 'Preview browser integration is not active.' };
    }
    const params = asRecord(req.params);
    const op = params.op === 'eval' ? 'eval' : 'screenshot';
    const expr = str(params.expr).trim();
    try {
      const result = await this.callbacks.onBrowserCommand(op, expr || undefined);
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
