import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { array, object, record, string } from 'zod';
import { buildCliRuntimePath, killProcessTree } from '../ai/cli/process.js';
import type {
  OrchMcpServerInfo,
  OrchMcpToolCallResult,
  OrchMcpToolInfo,
} from '../../../shared/ipc/orchestration.js';

const MAX_MCP_BUFFER_CHARS = 4 * 1024 * 1024;
const MCP_IDLE_TTL_MS = 60_000;
let pluginMcpProvider: ((workspacePath: string | null) => ConfiguredMcpServer[]) | null = null;

export function setPluginMcpProvider(provider: typeof pluginMcpProvider): void {
  pluginMcpProvider = provider;
}

const mcpServerEntrySchema = object({
  type: string().optional(),
  command: string().trim().min(1).max(400).optional(),
  args: array(string().max(400)).max(32).optional(),
  env: record(string(), string().max(2_000)).optional(),
  url: string().trim().min(1).max(500).optional(),
  headers: record(string(), string().max(2_000)).optional(),
});
const mcpFileSchema = object({ mcpServers: record(string().min(1).max(80), mcpServerEntrySchema) });

export interface ConfiguredMcpServer {
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  source: string;
}

export function validateMcpHttpUrl(raw: string): string {
  const url = new URL(raw);
  const localhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localhost)) {
    throw new Error('MCP HTTP servers must use HTTPS or loopback HTTP.');
  }
  return url.toString();
}

export function loadMcpServersConfig(
  workspacePath: string | null,
  homeDir = homedir(),
): ConfiguredMcpServer[] {
  const candidates = [
    ...(workspacePath ? [{ path: join(resolve(workspacePath), '.mcp.json'), source: '.mcp.json' }] : []),
    { path: join(resolve(homeDir), '.brain', 'mcp.json'), source: '~/.brain/mcp.json' },
  ];
  const byName = new Map<string, ConfiguredMcpServer>();
  for (const candidate of candidates) {
    if (!existsSync(candidate.path)) continue;
    try {
      const parsed = mcpFileSchema.safeParse(JSON.parse(readFileSync(candidate.path, 'utf8')) as unknown);
      if (!parsed.success) continue;
      for (const [name, entry] of Object.entries(parsed.data.mcpServers)) {
        if (byName.has(name)) continue;
        if (entry.command) {
          byName.set(name, {
            name, transport: 'stdio', command: entry.command, args: entry.args ?? [],
            ...(entry.env ? { env: entry.env } : {}), source: candidate.source,
          });
        } else if (entry.url) {
          byName.set(name, {
            name, transport: 'http', args: [], url: validateMcpHttpUrl(entry.url),
            ...(entry.headers ? { headers: entry.headers } : {}), source: candidate.source,
          });
        }
      }
    } catch {
      continue;
    }
  }
  const configured = [...byName.values()];
  const names = new Set(configured.map((server) => server.name));
  const pluginServers = pluginMcpProvider?.(workspacePath).filter((server) => !names.has(server.name)) ?? [];
  return [...configured, ...pluginServers];
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class StdioMcpClient {
  private readonly child: ChildProcess;
  private readonly server: ConfiguredMcpServer;
  private readonly onClosed: () => void;
  private readonly pending = new Map<number, PendingCall>();
  private nextId = 1;
  private buffer = '';
  private stderr = '';
  private closed = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private initialized: Promise<void> | null = null;

  constructor(server: ConfiguredMcpServer, cwd: string, onClosed: () => void) {
    this.server = server;
    this.onClosed = onClosed;
    if (!server.command) throw new Error(`Server "${server.name}" has no stdio command.`);
    this.child = spawn(server.command, server.args, {
      cwd: resolve(cwd),
      env: {
        ...process.env,
        ...(server.env ?? {}),
        PATH: buildCliRuntimePath(server.command, process.env.PATH),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    this.child.stdin?.on('error', () => undefined);
    this.child.stdout?.setEncoding('utf8');
    this.child.stderr?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => { this.onStdout(chunk); });
    this.child.stderr?.on('data', (chunk: string) => { this.stderr = `${this.stderr}${chunk}`.slice(-2_000); });
    this.child.once('error', (error) => { this.fail(error); });
    this.child.once('close', () => { this.fail(new Error(this.stderr.trim() || 'MCP server closed.')); });
  }

  async call(method: string, rpcParams: Record<string, unknown> | undefined, timeoutMs: number): Promise<unknown> {
    if (this.closed) throw new Error('MCP client is closed.');
    this.initialized ??= this.request('initialize', {
      protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'brain-desktop', version: '0.12.0' },
    }, timeoutMs).then(() => {
      this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    });
    await this.initialized;
    return this.request(method, rpcParams, timeoutMs);
  }

  private request(method: string, params: Record<string, unknown> | undefined, timeoutMs: number): Promise<unknown> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const id = this.nextId++;
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCall(new Error(`MCP ${method} timed out after ${String(timeoutMs)}ms.`));
        this.scheduleIdleClose();
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
      this.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    });
  }

  private send(message: Record<string, unknown>): void {
    if (!this.closed && this.child.stdin && !this.child.stdin.destroyed) {
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  }

  private onStdout(chunk: string): void {
    if (this.buffer.length + chunk.length > MAX_MCP_BUFFER_CHARS) {
      this.fail(new Error(`MCP server "${this.server.name}" exceeded the 4 MB response limit.`));
      return;
    }
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.startsWith('{')) {
        try {
          const message = JSON.parse(line) as { id?: unknown; result?: unknown; error?: { message?: string } };
          if (typeof message.id === 'number') {
            const call = this.pending.get(message.id);
            if (call) {
              this.pending.delete(message.id);
              clearTimeout(call.timer);
              if (message.error) call.reject(new Error(message.error.message ?? 'MCP request failed.'));
              else call.resolve(message.result);
            }
          }
        } catch {
          /* Ignore non-JSON process noise. */
        }
      }
      newline = this.buffer.indexOf('\n');
    }
    if (this.pending.size === 0 && this.initialized) this.scheduleIdleClose();
  }

  private scheduleIdleClose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { this.close(); }, MCP_IDLE_TTL_MS);
    this.idleTimer.unref();
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    this.pending.clear();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    killProcessTree(this.child);
    this.onClosed();
  }

  close(): void {
    this.fail(new Error('MCP client closed.'));
  }
}

const stdioPool = new Map<string, StdioMcpClient>();

function callStdioMcp(
  server: ConfiguredMcpServer,
  cwd: string,
  method: string,
  rpcParams?: Record<string, unknown>,
  timeoutMs = 8_000,
): Promise<unknown> {
  const key = `${server.source}:${server.name}:${resolve(cwd)}`;
  let client = stdioPool.get(key);
  if (!client) {
    client = new StdioMcpClient(server, cwd, () => { stdioPool.delete(key); });
    stdioPool.set(key, client);
  }
  return client.call(method, rpcParams, timeoutMs);
}

export function closeAllMcpClients(): void {
  for (const client of stdioPool.values()) client.close();
  stdioPool.clear();
}

function parseJsonRpcResponse(raw: string, id: number): unknown {
  if (raw.trim().startsWith('{')) {
    const message = JSON.parse(raw) as { result?: unknown; error?: { message?: string } };
    if (message.error) throw new Error(message.error.message ?? 'MCP HTTP request failed.');
    return message.result;
  }
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data.startsWith('{')) continue;
    const message = JSON.parse(data) as { id?: unknown; result?: unknown; error?: { message?: string } };
    if (message.id === id) {
      if (message.error) throw new Error(message.error.message ?? 'MCP HTTP request failed.');
      return message.result;
    }
  }
  throw new Error('MCP HTTP response did not contain the request result.');
}

async function postHttp(
  server: ConfiguredMcpServer,
  payload: Record<string, unknown>,
  sessionId: string | null,
): Promise<{ raw: string; sessionId: string | null; response: Response }> {
  if (!server.url) throw new Error(`Server "${server.name}" has no HTTP URL.`);
  const response = await fetch(validateMcpHttpUrl(server.url), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      ...(server.headers ?? {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`MCP HTTP ${String(response.status)}: ${(await response.text()).slice(0, 1_000)}`);
  return {
    raw: (await response.text()).slice(0, MAX_MCP_BUFFER_CHARS),
    sessionId: response.headers.get('mcp-session-id') ?? sessionId,
    response,
  };
}

async function callHttpMcp(
  server: ConfiguredMcpServer,
  method: string,
  rpcParams?: Record<string, unknown>,
): Promise<unknown> {
  const initialized = await postHttp(server, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'brain-desktop', version: '0.12.0' } },
  }, null);
  parseJsonRpcResponse(initialized.raw, 1);
  const notification = await postHttp(server, { jsonrpc: '2.0', method: 'notifications/initialized' }, initialized.sessionId);
  if (notification.response.status >= 400) throw new Error('MCP initialized notification failed.');
  const called = await postHttp(server, { jsonrpc: '2.0', id: 2, method, ...(rpcParams ? { params: rpcParams } : {}) }, notification.sessionId);
  return parseJsonRpcResponse(called.raw, 2);
}

export async function invokeConfiguredMcpMethod(params: {
  server: ConfiguredMcpServer;
  cwd: string;
  method: string;
  rpcParams?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<unknown> {
  return params.server.transport === 'http'
    ? callHttpMcp(params.server, params.method, params.rpcParams)
    : callStdioMcp(params.server, params.cwd, params.method, params.rpcParams, params.timeoutMs ?? 8_000);
}

function mcpServerStatus(server: ConfiguredMcpServer, status: OrchMcpServerInfo['status'], tools: OrchMcpToolInfo[], error?: string): OrchMcpServerInfo {
  return {
    name: server.name,
    transport: server.transport,
    source: server.source,
    commandPreview: server.command ? [server.command, ...server.args].join(' ').slice(0, 120) : (server.url ?? ''),
    status,
    tools,
    ...(error ? { error } : {}),
  };
}

export async function listWorkspaceMcpServers(workspacePath: string | null, probeTools = false): Promise<OrchMcpServerInfo[]> {
  const cwd = workspacePath ? resolve(workspacePath) : process.cwd();
  return Promise.all(loadMcpServersConfig(workspacePath).map(async (server) => {
    if (!probeTools) return mcpServerStatus(server, 'configured', []);
    try {
      const result = await invokeConfiguredMcpMethod({ server, cwd, method: 'tools/list', timeoutMs: 5_000 }) as { tools?: Array<{ name?: unknown; description?: unknown }> } | null;
      const tools = Array.isArray(result?.tools)
        ? result.tools.filter((tool) => typeof tool.name === 'string' && tool.name.length > 0).map((tool) => ({
            name: String(tool.name), description: typeof tool.description === 'string' ? tool.description : '',
          })).slice(0, 40)
        : [];
      return mcpServerStatus(server, 'ready', tools);
    } catch (error) {
      return mcpServerStatus(server, 'error', [], error instanceof Error ? error.message : String(error));
    }
  }));
}

export async function invokeWorkspaceMcpTool(params: {
  workspacePath: string | null;
  serverName: string;
  toolName: string;
  arguments?: Record<string, unknown>;
}): Promise<OrchMcpToolCallResult> {
  const server = loadMcpServersConfig(params.workspacePath).find((entry) => entry.name === params.serverName);
  if (!server) throw new Error(`MCP server "${params.serverName}" is not configured.`);
  const raw = await invokeConfiguredMcpMethod({
    server,
    cwd: params.workspacePath ? resolve(params.workspacePath) : process.cwd(),
    method: 'tools/call',
    rpcParams: { name: params.toolName, arguments: params.arguments ?? {} },
    timeoutMs: 20_000,
  }) as { content?: Array<{ type?: string; text?: string }>; isError?: boolean } | null;
  const text = Array.isArray(raw?.content)
    ? raw.content.map((item) => typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n')
    : JSON.stringify(raw ?? {});
  return { serverName: server.name, toolName: params.toolName, text, isError: raw?.isError === true };
}

export function buildBrainMcpSnippet(params: {
  serverScriptPath: string;
  snapshotPath: string;
  inboxDir: string;
  orchDbPath: string;
}): string {
  return JSON.stringify({
    mcpServers: {
      brain: {
        type: 'stdio',
        command: 'node',
        args: [params.serverScriptPath],
        env: {
          BRAIN_KNOWLEDGE_SNAPSHOT: params.snapshotPath,
          BRAIN_MCP_INBOX_DIR: params.inboxDir,
          BRAIN_ORCH_DB: params.orchDbPath,
        },
      },
    },
  }, null, 2);
}
