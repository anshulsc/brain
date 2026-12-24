import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import type {
  OrchDiagnosticSeverity,
  OrchFileDiagnostic,
  OrchFileDiagnosticsResult,
} from '../../../shared/ipc/orchestration.js';
import { resolveJailedExistingPath } from '../orchestration/worktree.js';
import { killProcessTree } from '../ai/cli/process.js';

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const IDLE_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_TSSERVER_CLIENTS = 2;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_SOURCE_BYTES = 1_048_576;

/** Resolves the workspace's own `typescript/lib/tsserver.js` walking up to 3 levels for monorepos/worktrees. */
export function findWorkspaceTsServer(workspacePath: string): string | null {
  let dir = resolve(workspacePath);
  for (let depth = 0; depth < 4; depth += 1) {
    const candidate = join(dir, 'node_modules', 'typescript', 'lib', 'tsserver.js');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function isTypeScriptDiagnosticFile(relPath: string): boolean {
  return TS_EXTENSIONS.has(extname(relPath).toLowerCase());
}

interface RawTsDiag {
  start?: { line?: number; offset?: number };
  end?: { line?: number; offset?: number };
  text?: string;
  code?: number;
  category?: string;
}

function mapSeverity(category: string | undefined): OrchDiagnosticSeverity {
  if (category === 'warning') return 'warning';
  if (category === 'suggestion' || category === 'message') return 'info';
  return 'error';
}

function mapDiagnostics(file: string, raw: unknown): OrchFileDiagnostic[] {
  if (!Array.isArray(raw)) return [];
  const out: OrchFileDiagnostic[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const d = item as RawTsDiag;
    const line = typeof d.start?.line === 'number' ? d.start.line : 1;
    const col = typeof d.start?.offset === 'number' ? d.start.offset : 1;
    const endLine = typeof d.end?.line === 'number' ? d.end.line : line;
    const endCol = typeof d.end?.offset === 'number' ? d.end.offset : col + 1;
    const message = typeof d.text === 'string' ? d.text : 'TypeScript diagnostic';
    const code = typeof d.code === 'number' ? d.code : 0;
    out.push({
      file,
      line,
      col,
      endLine,
      endCol,
      code,
      severity: mapSeverity(d.category),
      message,
      source: 'tsserver',
    });
  }
  return out;
}

class WorkspaceTsServerClient {
  readonly workspacePath: string;
  private readonly child: ChildProcess;
  private seq = 0;
  private chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private expectedBodyBytes: number | null = null;
  private diagnosticQueue: Promise<void> = Promise.resolve();
  private readonly pending = new Map<
    number,
    { resolve: (body: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private closed = false;
  lastUsedAt = Date.now();

  constructor(workspacePath: string, tsServerPath: string) {
    this.workspacePath = workspacePath;
    this.child = spawn(process.execPath, [tsServerPath, '--disableAutomaticTypingAcquisition'], {
      cwd: workspacePath,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: process.platform !== 'win32',
    });
    this.child.on('error', () => {
      this.close();
    });
    this.child.stdin?.on('error', () => {
      this.close();
    });
    this.child.stdout?.on('data', (chunk: Buffer) => {
      this.consume(chunk);
    });
    this.child.once('close', () => {
      this.closed = true;
      this.rejectPending();
    });
  }

  get isAlive(): boolean {
    return !this.closed && this.child.exitCode === null && this.child.signalCode === null;
  }

  private rejectPending(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('tsserver closed'));
    }
    this.pending.clear();
  }

  private findHeaderEnd(): number {
    const delimiter = [13, 10, 13, 10];
    let matched = 0;
    let index = 0;
    for (const chunk of this.chunks) {
      for (const byte of chunk) {
        matched = byte === delimiter[matched] ? matched + 1 : byte === delimiter[0] ? 1 : 0;
        if (matched === delimiter.length) return index - 3;
        index += 1;
      }
    }
    return -1;
  }

  private takeBytes(length: number): Buffer {
    const output = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const first = this.chunks[0];
      if (!first) break;
      const count = Math.min(first.length, length - offset);
      first.copy(output, offset, 0, count);
      if (count === first.length) this.chunks.shift();
      else this.chunks[0] = first.subarray(count);
      offset += count;
    }
    this.bufferedBytes -= length;
    return output;
  }

  private consume(chunk: Buffer): void {
    if (this.closed) return;
    if (this.bufferedBytes + chunk.length > MAX_BUFFER_BYTES) {
      this.close();
      return;
    }
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
    for (;;) {
      if (this.expectedBodyBytes === null) {
        const headerEnd = this.findHeaderEnd();
        if (headerEnd < 0) return;
        const header = this.takeBytes(headerEnd).toString('ascii');
        this.takeBytes(4);
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match?.[1]) continue;
        this.expectedBodyBytes = Number(match[1]);
        if (this.expectedBodyBytes > MAX_BUFFER_BYTES) {
          this.close();
          return;
        }
      }
      if (this.bufferedBytes < this.expectedBodyBytes) return;
      this.handleMessage(this.takeBytes(this.expectedBodyBytes).toString('utf8'));
      this.expectedBodyBytes = null;
    }
  }

  private handleMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    const msg = parsed as Record<string, unknown>;
    if (msg.type !== 'response' || typeof msg.request_seq !== 'number') return;
    const slot = this.pending.get(msg.request_seq);
    if (!slot) return;
    this.pending.delete(msg.request_seq);
    clearTimeout(slot.timer);
    if (msg.success === false) {
      slot.reject(new Error(typeof msg.message === 'string' ? msg.message : 'tsserver error'));
    } else {
      slot.resolve(msg.body);
    }
  }

  private writeMessage(message: string): boolean {
    const stdin = this.child.stdin;
    if (!this.isAlive || !stdin || stdin.destroyed) return false;
    try {
      stdin.write(message);
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  private sendNotification(command: string, args: Record<string, unknown>): void {
    const seq = ++this.seq;
    this.writeMessage(`${JSON.stringify({ seq, type: 'request', command, arguments: args })}\n`);
  }

  private sendRequest(command: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.isAlive || !this.child.stdin || this.child.stdin.destroyed) {
      return Promise.reject(new Error('tsserver unavailable'));
    }
    const seq = ++this.seq;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        rej(new Error(`tsserver ${command} timed out`));
      }, REQUEST_TIMEOUT_MS);
      timer.unref();
      this.pending.set(seq, { resolve: res, reject: rej, timer });
      if (!this.writeMessage(`${JSON.stringify({ seq, type: 'request', command, arguments: args })}\n`)) {
        clearTimeout(timer);
        this.pending.delete(seq);
        rej(new Error('tsserver write failed'));
      }
    });
  }

  diagnoseFile(absFile: string, relPath: string): Promise<OrchFileDiagnostic[]> {
    this.lastUsedAt = Date.now();
    const run = this.diagnosticQueue.then(
      () => this.diagnoseFileNow(absFile, relPath),
      () => this.diagnoseFileNow(absFile, relPath),
    );
    this.diagnosticQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async diagnoseFileNow(absFile: string, relPath: string): Promise<OrchFileDiagnostic[]> {
    if (statSync(absFile).size > MAX_SOURCE_BYTES) return [];
    const content = readFileSync(absFile, 'utf8');
    if (Buffer.byteLength(content) > MAX_SOURCE_BYTES) return [];
    this.sendNotification('close', { file: absFile });
    try {
      this.sendNotification('open', { file: absFile, fileContent: content });
      const [syntactic, semantic] = await Promise.all([
        this.sendRequest('syntacticDiagnosticsSync', { file: absFile, includeLinePosition: false }),
        this.sendRequest('semanticDiagnosticsSync', { file: absFile, includeLinePosition: false }),
      ]);
      return [...mapDiagnostics(relPath, syntactic), ...mapDiagnostics(relPath, semantic)].slice(0, 80);
    } finally {
      this.sendNotification('close', { file: absFile });
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending();
    this.chunks = [];
    this.bufferedBytes = 0;
    this.expectedBodyBytes = null;
    try {
      this.child.stdin?.end();
    } catch {
      /* ignore */
    }
    killProcessTree(this.child)();
  }
}

/**
 * Lightweight per-workspace TypeScript LSP micro-sensor (`tsserver`) providing
 * sub-second file diagnostics for both CodeEditorPane and agent verification loops.
 */
export class WorkspaceDiagnosticsService {
  private readonly clients = new Map<string, WorkspaceTsServerClient>();
  private readonly reaper: ReturnType<typeof setInterval>;

  constructor() {
    this.reaper = setInterval(() => {
      const now = Date.now();
      for (const [ws, client] of this.clients.entries()) {
        if (!client.isAlive || now - client.lastUsedAt > IDLE_TTL_MS) {
          client.close();
          this.clients.delete(ws);
        }
      }
    }, 60_000);
    this.reaper.unref();
  }

  private getClient(workspacePath: string): WorkspaceTsServerClient | null {
    const key = resolve(workspacePath);
    const existing = this.clients.get(key);
    if (existing?.isAlive) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    if (existing) {
      existing.close();
      this.clients.delete(key);
    }
    const tsServerPath = findWorkspaceTsServer(key);
    if (!tsServerPath) return null;
    if (this.clients.size >= MAX_TSSERVER_CLIENTS) {
      const oldest = [...this.clients.entries()].sort(([, left], [, right]) => left.lastUsedAt - right.lastUsedAt)[0];
      if (oldest) {
        oldest[1].close();
        this.clients.delete(oldest[0]);
      }
    }
    const created = new WorkspaceTsServerClient(key, tsServerPath);
    this.clients.set(key, created);
    return created;
  }

  async diagnoseFile(workspacePath: string, relPath: string): Promise<OrchFileDiagnosticsResult> {
    const started = Date.now();
    if (!isTypeScriptDiagnosticFile(relPath)) {
      return { available: false, engine: 'none', diagnostics: [], durationMs: 0 };
    }
    const client = this.getClient(workspacePath);
    if (!client) {
      return { available: false, engine: 'none', diagnostics: [], durationMs: Date.now() - started };
    }
    try {
      const { full, cleaned } = resolveJailedExistingPath(workspacePath, relPath);
      const diagnostics = await client.diagnoseFile(full, cleaned);
      return {
        available: true,
        engine: 'tsserver',
        diagnostics,
        durationMs: Date.now() - started,
      };
    } catch {
      return { available: true, engine: 'tsserver', diagnostics: [], durationMs: Date.now() - started };
    }
  }

  closeWorkspace(workspacePath: string): void {
    const key = resolve(workspacePath);
    this.clients.get(key)?.close();
    this.clients.delete(key);
  }

  async diagnoseFiles(workspacePath: string, relPaths: readonly string[]): Promise<OrchFileDiagnostic[]> {
    const targets = relPaths.filter((p) => isTypeScriptDiagnosticFile(p)).slice(0, 12);
    if (targets.length === 0) return [];
    const results = await Promise.all(targets.map((rel) => this.diagnoseFile(workspacePath, rel)));
    return results.flatMap((r) => r.diagnostics).slice(0, 60);
  }

  closeAll(): void {
    clearInterval(this.reaper);
    for (const client of this.clients.values()) client.close();
    this.clients.clear();
  }
}
