import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { OrchDiagnosticSeverity } from '../../../shared/ipc/orchestration.js';
import { findBinaryOnPath, killProcessTree } from '../ai/cli/process.js';
import { resolveJailedExistingPath } from '../orchestration/worktree.js';

export const MAX_LSP_CLIENTS = 2;

const IDLE_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 8_000;
const DIAGNOSTICS_WAIT_MS = 1_500;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_SOURCE_BYTES = 1_048_576;

export interface LspServerSpec {
  id: string;
  languageId: string;
  extensions: readonly string[];
  command: string;
  args: readonly string[];
  /** Optional explicit binary path bypassing PATH lookup (useful in tests or custom installs). */
  executablePath?: string;
}

export interface LspDiagnostic {
  file: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  code: string | number;
  severity: OrchDiagnosticSeverity;
  message: string;
  source: string;
}

export interface GenericLspDiagnosticsResult {
  available: boolean;
  engine: string;
  diagnostics: LspDiagnostic[];
  durationMs: number;
}

export interface LspLocation {
  file: string;
  uri: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
}

export interface LspHoverResult {
  contents: string;
  line?: number;
  col?: number;
  endLine?: number;
  endCol?: number;
}

const DEFAULT_SERVER_SPECS: readonly LspServerSpec[] = [
  {
    id: 'pyright-langserver',
    languageId: 'python',
    extensions: ['.py', '.pyi'],
    command: 'pyright-langserver',
    args: ['--stdio'],
  },
  {
    id: 'ruff',
    languageId: 'python',
    extensions: ['.py', '.pyi'],
    command: 'ruff',
    args: ['server'],
  },
  {
    id: 'rust-analyzer',
    languageId: 'rust',
    extensions: ['.rs'],
    command: 'rust-analyzer',
    args: [],
  },
  {
    id: 'gopls',
    languageId: 'go',
    extensions: ['.go'],
    command: 'gopls',
    args: [],
  },
  {
    id: 'sourcekit-lsp',
    languageId: 'swift',
    extensions: ['.swift'],
    command: 'sourcekit-lsp',
    args: [],
  },
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function mapLspSeverity(raw: unknown): OrchDiagnosticSeverity {
  if (raw === 1) return 'error';
  if (raw === 2) return 'warning';
  return 'info';
}

function mapLspRange(rawRange: unknown): { line: number; col: number; endLine: number; endCol: number } {
  const range = asRecord(rawRange);
  const start = asRecord(range?.start);
  const end = asRecord(range?.end);
  const line = typeof start?.line === 'number' ? start.line + 1 : 1;
  const col = typeof start?.character === 'number' ? start.character + 1 : 1;
  const endLine = typeof end?.line === 'number' ? end.line + 1 : line;
  const endCol = typeof end?.character === 'number' ? end.character + 1 : col;
  return { line, col, endLine, endCol };
}

function uriToWorkspaceRelPath(uri: string, workspacePath: string): string {
  if (!uri.startsWith('file://')) return uri;
  try {
    const abs = fileURLToPath(uri);
    const root = resolve(workspacePath);
    if (abs === root || abs.startsWith(`${root}${sep}`)) {
      return relative(root, abs).split(sep).join('/');
    }
    return abs;
  } catch {
    return uri;
  }
}

function parseLspDiagnostics(
  workspacePath: string,
  uri: string,
  rawList: unknown,
  engineId: string,
): LspDiagnostic[] {
  if (!Array.isArray(rawList)) return [];
  const file = uriToWorkspaceRelPath(uri, workspacePath);
  const out: LspDiagnostic[] = [];
  for (const item of rawList) {
    const diag = asRecord(item);
    if (!diag) continue;
    const { line, col, endLine, endCol } = mapLspRange(diag.range);
    const code =
      typeof diag.code === 'string' || typeof diag.code === 'number' ? diag.code : 0;
    const message = typeof diag.message === 'string' ? diag.message : 'LSP diagnostic';
    const source = typeof diag.source === 'string' && diag.source ? diag.source : engineId;
    out.push({
      file,
      line,
      col,
      endLine,
      endCol,
      code,
      severity: mapLspSeverity(diag.severity),
      message,
      source,
    });
  }
  return out;
}

function parseLspLocations(workspacePath: string, raw: unknown): LspLocation[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const locations: LspLocation[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec) continue;
    const uri =
      typeof rec.uri === 'string'
        ? rec.uri
        : typeof rec.targetUri === 'string'
          ? rec.targetUri
          : '';
    if (!uri) continue;
    const rangeObj = rec.targetSelectionRange ?? rec.targetRange ?? rec.range;
    const { line, col, endLine, endCol } = mapLspRange(rangeObj);
    locations.push({
      file: uriToWorkspaceRelPath(uri, workspacePath),
      uri,
      line,
      col,
      endLine,
      endCol,
    });
  }
  return locations;
}

function extractHoverText(contents: unknown): string {
  if (typeof contents === 'string') return contents;
  if (Array.isArray(contents)) {
    return contents
      .map((entry) => extractHoverText(entry))
      .filter(Boolean)
      .join('\n\n');
  }
  const rec = asRecord(contents);
  if (!rec) return '';
  if (typeof rec.value === 'string') {
    if (typeof rec.language === 'string' && rec.language) {
      return `\`\`\`${rec.language}\n${rec.value}\n\`\`\``;
    }
    return rec.value;
  }
  return '';
}

function parseLspHover(raw: unknown): LspHoverResult | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const contents = extractHoverText(rec.contents).trim();
  if (!contents) return null;
  if (rec.range) {
    const { line, col, endLine, endCol } = mapLspRange(rec.range);
    return { contents, line, col, endLine, endCol };
  }
  return { contents };
}

/** Resolves an installed LSP server specification for a workspace file extension. */
export function detectLspServerForFile(
  relPath: string,
  specs: readonly LspServerSpec[] = DEFAULT_SERVER_SPECS,
): { spec: LspServerSpec; executable: string } | null {
  const ext = extname(relPath).toLowerCase();
  if (!ext) return null;
  for (const spec of specs) {
    if (!spec.extensions.includes(ext)) continue;
    if (spec.executablePath) {
      return { spec, executable: spec.executablePath };
    }
    const found = findBinaryOnPath(spec.command);
    if (found) return { spec, executable: found };
  }
  return null;
}

class GenericLspClient {
  readonly workspacePath: string;
  readonly spec: LspServerSpec;
  private readonly child: ChildProcess;
  private nextId = 0;
  private docVersion = 0;
  private chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private expectedBodyBytes: number | null = null;
  private closed = false;
  private readyPromise: Promise<void>;
  private readonly pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly diagnosticsByUri = new Map<string, LspDiagnostic[]>();
  private readonly diagnosticWaiters = new Map<
    string,
    Set<(diags: LspDiagnostic[]) => void>
  >();
  private readonly openUris = new Set<string>();
  lastUsedAt = Date.now();

  constructor(workspacePath: string, spec: LspServerSpec, executable: string) {
    this.workspacePath = workspacePath;
    this.spec = spec;
    this.child = spawn(executable, [...spec.args], {
      cwd: workspacePath,
      env: process.env,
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

    this.readyPromise = this.initialize();
  }

  get isAlive(): boolean {
    return !this.closed && this.child.exitCode === null;
  }

  private rejectPending(): void {
    for (const slot of this.pending.values()) {
      clearTimeout(slot.timer);
      slot.reject(new Error(`${this.spec.id} LSP server closed`));
    }
    this.pending.clear();
    for (const [uri, waiters] of this.diagnosticWaiters.entries()) {
      const current = this.diagnosticsByUri.get(uri) ?? [];
      for (const resolveWait of waiters) resolveWait(current);
    }
    this.diagnosticWaiters.clear();
  }

  private writeFrame(payload: Record<string, unknown>): boolean {
    if (!this.isAlive || !this.child.stdin || this.child.stdin.destroyed) return false;
    const body = JSON.stringify(payload);
    const frame = `Content-Length: ${String(Buffer.byteLength(body, 'utf8'))}\r\n\r\n${body}`;
    try {
      this.child.stdin.write(frame, 'utf8');
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    this.writeFrame({ jsonrpc: '2.0', method, params });
  }

  private sendRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.isAlive || !this.child.stdin || this.child.stdin.destroyed) {
      return Promise.reject(new Error(`${this.spec.id} LSP server unavailable`));
    }
    const id = ++this.nextId;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`${this.spec.id} ${method} timed out`));
      }, REQUEST_TIMEOUT_MS);
      timer.unref();
      this.pending.set(id, { resolve: res, reject: rej, timer });
      const ok = this.writeFrame({ jsonrpc: '2.0', id, method, params });
      if (!ok) {
        clearTimeout(timer);
        this.pending.delete(id);
        rej(new Error(`${this.spec.id} write failed`));
      }
    });
  }

  private async initialize(): Promise<void> {
    const rootUri = pathToFileURL(this.workspacePath).href;
    await this.sendRequest('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: this.workspacePath }],
      capabilities: {
        textDocument: {
          publishDiagnostics: { relatedInformation: false },
          definition: { linkSupport: true },
          hover: { contentFormat: ['markdown', 'plaintext'] },
        },
      },
    });
    this.sendNotification('initialized', {});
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
        if (!Number.isFinite(this.expectedBodyBytes) || this.expectedBodyBytes > MAX_BUFFER_BYTES) {
          this.close();
          return;
        }
      }
      if (this.bufferedBytes < this.expectedBodyBytes) return;
      const body = this.takeBytes(this.expectedBodyBytes).toString('utf8');
      this.expectedBodyBytes = null;
      this.handleMessage(body);
    }
  }

  private handleMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const msg = asRecord(parsed);
    if (!msg) return;

    // Server -> client request: answer with null so servers never stall.
    if (typeof msg.method === 'string' && 'id' in msg && msg.id !== undefined) {
      this.writeFrame({ jsonrpc: '2.0', id: msg.id, result: null });
      return;
    }

    // Response to client request
    if (typeof msg.id === 'number' && !('method' in msg)) {
      const slot = this.pending.get(msg.id);
      if (!slot) return;
      this.pending.delete(msg.id);
      clearTimeout(slot.timer);
      if (msg.error) {
        const errRec = asRecord(msg.error);
        const errMsg = typeof errRec?.message === 'string' ? errRec.message : 'LSP request failed';
        slot.reject(new Error(errMsg));
      } else {
        slot.resolve(msg.result);
      }
      return;
    }

    // Notification from server
    if (msg.method === 'textDocument/publishDiagnostics') {
      const params = asRecord(msg.params);
      const uri = typeof params?.uri === 'string' ? params.uri : '';
      if (!uri) return;
      const diagnostics = parseLspDiagnostics(
        this.workspacePath,
        uri,
        params?.diagnostics,
        this.spec.id,
      );
      this.diagnosticsByUri.set(uri, diagnostics);
      const waiters = this.diagnosticWaiters.get(uri);
      if (waiters && waiters.size > 0) {
        this.diagnosticWaiters.delete(uri);
        for (const resolveWait of waiters) resolveWait(diagnostics);
      }
    }
  }

  private ensureDocumentSynced(absFile: string): string | null {
    const stat = statSync(absFile);
    if (stat.size > MAX_SOURCE_BYTES) return null;
    const text = readFileSync(absFile, 'utf8');
    if (Buffer.byteLength(text, 'utf8') > MAX_SOURCE_BYTES) return null;

    const uri = pathToFileURL(absFile).href;
    this.docVersion += 1;
    if (this.openUris.has(uri)) {
      this.sendNotification('textDocument/didClose', { textDocument: { uri } });
      this.openUris.delete(uri);
    }
    this.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri,
        languageId: this.spec.languageId,
        version: this.docVersion,
        text,
      },
    });
    this.openUris.add(uri);
    return uri;
  }

  async diagnoseFile(absFile: string, waitMs = DIAGNOSTICS_WAIT_MS): Promise<LspDiagnostic[]> {
    this.lastUsedAt = Date.now();
    await this.readyPromise;
    const uri = this.ensureDocumentSynced(absFile);
    if (!uri) return [];
    const waitPromise = new Promise<LspDiagnostic[]>((res) => {
      const set = this.diagnosticWaiters.get(uri) ?? new Set();
      let settled = false;
      const done = (diags: LspDiagnostic[]): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        set.delete(done);
        res(diags);
      };
      const timer = setTimeout(() => {
        done(this.diagnosticsByUri.get(uri) ?? []);
      }, waitMs);
      timer.unref();
      set.add(done);
      this.diagnosticWaiters.set(uri, set);
    });

    await waitPromise;
    return (this.diagnosticsByUri.get(uri) ?? []).slice(0, 80);
  }

  closeDocument(absFile: string): void {
    const uri = pathToFileURL(absFile).href;
    if (!this.openUris.delete(uri)) return;
    this.sendNotification('textDocument/didClose', { textDocument: { uri } });
    this.diagnosticsByUri.delete(uri);
  }

  async definition(absFile: string, line: number, character: number): Promise<LspLocation[]> {
    this.lastUsedAt = Date.now();
    await this.readyPromise;
    const uri = this.ensureDocumentSynced(absFile);
    if (!uri) return [];
    const result = await this.sendRequest('textDocument/definition', {
      textDocument: { uri },
      position: { line: Math.max(0, line), character: Math.max(0, character) },
    });
    return parseLspLocations(this.workspacePath, result);
  }

  async hover(absFile: string, line: number, character: number): Promise<LspHoverResult | null> {
    this.lastUsedAt = Date.now();
    await this.readyPromise;
    const uri = this.ensureDocumentSynced(absFile);
    if (!uri) return null;
    const result = await this.sendRequest('textDocument/hover', {
      textDocument: { uri },
      position: { line: Math.max(0, line), character: Math.max(0, character) },
    });
    return parseLspHover(result);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const uri of this.openUris) {
      try {
        this.child.stdin?.write(
          `Content-Length: ${String(
            Buffer.byteLength(
              JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/didClose', params: { textDocument: { uri } } }),
              'utf8',
            ),
          )}\r\n\r\n${JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/didClose', params: { textDocument: { uri } } })}`,
        );
      } catch {
        /* ignore */
      }
    }
    this.openUris.clear();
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

export interface GenericLspServiceOptions {
  servers?: readonly LspServerSpec[];
  maxClients?: number;
  diagnosticsWaitMs?: number;
}

/**
 * Multi-language stdio LSP client manager (`pyright-langserver`, `ruff`, `rust-analyzer`,
 * `gopls`, `sourcekit-lsp`) enforcing `MAX_LSP_CLIENTS = 2` LRU eviction and process-tree cleanup.
 */
export class GenericLspService {
  private readonly clients = new Map<string, GenericLspClient>();
  private readonly specs: readonly LspServerSpec[];
  private readonly maxClients: number;
  private readonly diagnosticsWaitMs: number;
  private readonly reaper: ReturnType<typeof setInterval>;

  constructor(options?: GenericLspServiceOptions) {
    this.specs = options?.servers ?? DEFAULT_SERVER_SPECS;
    this.maxClients = Math.max(1, options?.maxClients ?? MAX_LSP_CLIENTS);
    this.diagnosticsWaitMs = options?.diagnosticsWaitMs ?? DIAGNOSTICS_WAIT_MS;
    this.reaper = setInterval(() => {
      const now = Date.now();
      for (const [key, client] of this.clients.entries()) {
        if (!client.isAlive || now - client.lastUsedAt > IDLE_TTL_MS) {
          client.close();
          this.clients.delete(key);
        }
      }
    }, 60_000);
    this.reaper.unref();
  }

  private getClient(workspacePath: string, relPath: string): GenericLspClient | null {
    const detected = detectLspServerForFile(relPath, this.specs);
    if (!detected) return null;

    const root = realpathSync(resolve(workspacePath));
    const key = `${root}::${detected.spec.id}`;
    const existing = this.clients.get(key);
    if (existing?.isAlive) {
      existing.lastUsedAt = Date.now();
      this.clients.delete(key);
      this.clients.set(key, existing);
      return existing;
    }
    if (existing) {
      existing.close();
      this.clients.delete(key);
    }

    while (this.clients.size >= this.maxClients) {
      const oldest = [...this.clients.entries()][0];
      if (!oldest) break;
      oldest[1].close();
      this.clients.delete(oldest[0]);
    }

    const created = new GenericLspClient(root, detected.spec, detected.executable);
    this.clients.set(key, created);
    return created;
  }

  async diagnoseFile(workspacePath: string, relPath: string): Promise<GenericLspDiagnosticsResult> {
    const started = Date.now();
    const client = this.getClient(workspacePath, relPath);
    if (!client) {
      return { available: false, engine: 'none', diagnostics: [], durationMs: Date.now() - started };
    }
    try {
      const { full } = resolveJailedExistingPath(workspacePath, relPath);
      const diagnostics = await client.diagnoseFile(full, this.diagnosticsWaitMs);
      return {
        available: true,
        engine: client.spec.id,
        diagnostics,
        durationMs: Date.now() - started,
      };
    } catch {
      return {
        available: true,
        engine: client.spec.id,
        diagnostics: [],
        durationMs: Date.now() - started,
      };
    }
  }

  /** Requests `textDocument/definition` at a 0-based `(line, character)` position. */
  async definition(
    workspacePath: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<LspLocation[]> {
    const client = this.getClient(workspacePath, relPath);
    if (!client) return [];
    try {
      const { full } = resolveJailedExistingPath(workspacePath, relPath);
      return await client.definition(full, line, character);
    } catch {
      return [];
    }
  }

  /** Requests `textDocument/hover` at a 0-based `(line, character)` position. */
  async hover(
    workspacePath: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<LspHoverResult | null> {
    const client = this.getClient(workspacePath, relPath);
    if (!client) return null;
    try {
      const { full } = resolveJailedExistingPath(workspacePath, relPath);
      return await client.hover(full, line, character);
    } catch {
      return null;
    }
  }

  closeFile(workspacePath: string, relPath: string): void {
    const detected = detectLspServerForFile(relPath, this.specs);
    if (!detected) return;
    const client = this.clients.get(`${realpathSync(resolve(workspacePath))}::${detected.spec.id}`);
    if (!client) return;
    const { full } = resolveJailedExistingPath(workspacePath, relPath);
    client.closeDocument(full);
  }

  listActiveClients(): Array<{ workspacePath: string; serverId: string; lastUsedAt: number; alive: boolean }> {
    return [...this.clients.values()].map((client) => ({
      workspacePath: client.workspacePath,
      serverId: client.spec.id,
      lastUsedAt: client.lastUsedAt,
      alive: client.isAlive,
    }));
  }

  closeWorkspace(workspacePath: string): void {
    const resolved = resolve(workspacePath);
    let root = resolved;
    try {
      root = realpathSync(resolved);
    } catch {
      try {
        root = join(realpathSync(dirname(resolved)), basename(resolved));
      } catch {
        // Cleanup remains best-effort when the worktree has already been removed.
      }
    }
    const prefix = `${root}::`;
    for (const [key, client] of this.clients.entries()) {
      if (key.startsWith(prefix)) {
        client.close();
        this.clients.delete(key);
      }
    }
  }

  closeAll(): void {
    clearInterval(this.reaper);
    for (const client of this.clients.values()) client.close();
    this.clients.clear();
  }
}
