import { spawn } from 'node:child_process';
import type {
  CliAgentId,
  CliPermissionMode,
  CliWorkerRequest,
  CliWorkerUsage,
} from '../../../../shared/ipc/cli.js';
import { buildCliRuntimePath, killProcessTree } from './process.js';
import { resolveSandboxCommand } from './sandbox.js';

const MAX_ACP_BUFFER_CHARS = 4 * 1024 * 1024;
const MAX_ACP_TEXT_CHARS = 4 * 1024 * 1024;
const MAX_ACP_TOOL_OUTPUT_CHARS = 4_000;
const MAX_ACP_EVENT_HISTORY = 500;

export interface AcpToolEvent {
  toolCallId: string;
  title: string;
  kind: string;
  status: string;
  phase: 'start' | 'update' | 'finish';
  input?: string;
  output?: string;
}

export interface AcpPermissionEvent {
  toolCallId: string | null;
  title: string;
  kind: string;
  outcome: 'approved' | 'rejected';
  optionId: string | null;
}

export type AcpStreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; event: AcpToolEvent }
  | { type: 'permission'; event: AcpPermissionEvent }
  | { type: 'error'; message: string };

export interface AcpWorkerRequest extends CliWorkerRequest {
  onAcpEvent?: (event: AcpStreamEvent) => void;
}

export interface AcpSessionRequest {
  executable: string;
  args: readonly string[];
  cwd: string;
  prompt: string;
  permissionMode: CliPermissionMode;
  agent?: CliAgentId;
  sandbox?: boolean;
  sessionId?: string;
  env?: Record<string, string>;
  unsetEnv?: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onPid?: (pid: number) => void;
  onTextChunk?: (chunk: string) => void;
  onStderrChunk?: (chunk: string) => void;
  onToolEvent?: (event: AcpToolEvent) => void;
  onPermissionEvent?: (event: AcpPermissionEvent) => void;
  onEvent?: (event: AcpStreamEvent) => void;
}

export interface AcpSessionResult {
  sessionId: string;
  text: string;
  stopReason: string;
  toolEvents: AcpToolEvent[];
  permissionDecisions: Array<{ toolTitle: string; outcome: 'approved' | 'rejected' }>;
  usage?: CliWorkerUsage;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * Deterministic ACP permission policy mapping Brain's `CliPermissionMode` onto
 * incoming `session/request_permission` JSON-RPC prompts from an ACP agent.
 */
export function decideAcpPermission(
  permissionMode: CliPermissionMode,
  toolKind: string,
  options: readonly Record<string, unknown>[],
): { outcome: 'approved' | 'rejected'; optionId: string | null } {
  const normalizedKind = toolKind.toLowerCase();
  const isReadOnlyTool =
    normalizedKind === 'read' ||
    normalizedKind === 'search' ||
    normalizedKind === 'fetch' ||
    normalizedKind === 'think';

  const allow =
    permissionMode === 'full-access'
      ? true
      : permissionMode === 'workspace-write'
        ? normalizedKind !== 'delete_outside_workspace'
        : isReadOnlyTool;

  if (allow) {
    const picked = options.find((opt) => {
      const kind = str(opt.kind).toLowerCase();
      return kind === 'allow_once' || kind === 'allow_always' || kind === 'allow';
    });
    const fallback = options[0];
    const id = str(picked?.optionId ?? fallback?.optionId) || null;
    return { outcome: 'approved', optionId: id };
  }

  const rejected = options.find((opt) => {
    const kind = str(opt.kind).toLowerCase();
    return kind === 'reject_once' || kind === 'reject_always' || kind === 'reject';
  });
  return { outcome: 'rejected', optionId: str(rejected?.optionId) || null };
}

/**
 * Agent Client Protocol (ACP) JSON-RPC 2.0 stdio client transport.
 * Speaks `initialize` -> `session/new` (or resumed `sessionId`) -> `session/prompt`,
 * streaming `session/update` notifications and handling `session/request_permission`.
 */
export function runAcpSession(request: AcpSessionRequest): Promise<AcpSessionResult> {
  return new Promise<AcpSessionResult>((resolve, reject) => {
    if (request.signal?.aborted) {
      reject(new Error('ACP session cancelled before start.'));
      return;
    }

    const command = resolveSandboxCommand({
      executable: request.executable,
      args: request.args,
      cwd: request.cwd,
      permissionMode: request.permissionMode,
      ...(request.agent !== undefined ? { agent: request.agent } : {}),
      ...(request.sandbox !== undefined ? { sandbox: request.sandbox } : {}),
      ...(request.env !== undefined ? { env: request.env } : {}),
    });
    const unsetEnv = new Set(request.unsetEnv ?? []);
    const env: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries({
        ...process.env,
        ...request.env,
        PATH: buildCliRuntimePath(request.executable, process.env.PATH),
      }).filter(([key]) => !unsetEnv.has(key)),
    );
    const child = spawn(command.executable, command.args, {
      cwd: request.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    if (child.pid !== undefined) request.onPid?.(child.pid);
    child.stdin.on('error', () => {
      /* The close event reports early child termination. */
    });
    const killChild = killProcessTree(child);

    let nextId = 1;
    let lineBuf = '';
    let stderr = '';
    let settled = false;
    let activeSessionId = request.sessionId ?? '';
    const textChunks: string[] = [];
    let textChars = 0;
    let toolEventSequence = 0;
    let lastToolCallId = '';
    const toolEvents: AcpToolEvent[] = [];
    const permissionDecisions: Array<{ toolTitle: string; outcome: 'approved' | 'rejected' }> = [];

    const pending = new Map<
      number,
      { resolve: (result: unknown) => void; reject: (err: Error) => void }
    >();

    const sendJson = (payload: Record<string, unknown>): void => {
      if (!child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      }
    };

    const callRpc = (method: string, params: Record<string, unknown>): Promise<unknown> => {
      const id = nextId++;
      return new Promise((res, rej) => {
        pending.set(id, { resolve: res, reject: rej });
        sendJson({ jsonrpc: '2.0', id, method, params });
      });
    };

    const cleanup = (): void => {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
      try {
        child.stdin.end();
      } catch {
        /* ignore */
      }
      killChild();
    };

    const isSettled = (): boolean => settled;

    const fail = (err: Error): void => {
      if (isSettled()) return;
      settled = true;
      request.onEvent?.({ type: 'error', message: err.message });
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
      cleanup();
      reject(err);
    };

    const onAbort = (): void => {
      if (activeSessionId) {
        sendJson({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: activeSessionId },
        });
      }
      fail(new Error('ACP session cancelled.'));
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(
      () => {
        fail(new Error('ACP session timed out.'));
      },
      request.timeoutMs ?? 10 * 60_000,
    );
    timer.unref();

    const handleNotification = (method: string, params: Record<string, unknown>): void => {
      if (method !== 'session/update') return;
      const update = asRecord(params.update) ?? params;
      const kind = str(update.sessionUpdate ?? update.type);
      if (kind === 'agent_message_chunk') {
        const content = asRecord(update.content);
        const text = str(content?.text ?? update.text);
        if (text) {
          if (textChars < MAX_ACP_TEXT_CHARS) {
            const retained = text.slice(0, MAX_ACP_TEXT_CHARS - textChars);
            textChunks.push(retained);
            textChars += retained.length;
          }
          request.onEvent?.({ type: 'text', delta: text });
          request.onTextChunk?.(text);
        }
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const status = str(update.status, 'in_progress').slice(0, 128);
        const suppliedId = str(update.toolCallId);
        const toolCallId = suppliedId || (kind === 'tool_call_update' ? lastToolCallId : '');
        if (!toolCallId) {
          toolEventSequence += 1;
        }
        const stableToolCallId = toolCallId || `tool_${String(toolEventSequence)}`;
        lastToolCallId = stableToolCallId;
        const rawInput = update.rawInput;
        const ev: AcpToolEvent = {
          toolCallId: stableToolCallId,
          title: str(update.title, 'tool').slice(0, MAX_ACP_TOOL_OUTPUT_CHARS),
          kind: str(update.kind, 'other').slice(0, 128),
          status,
          phase:
            status === 'completed' || status === 'failed' || status === 'cancelled'
              ? 'finish'
              : kind === 'tool_call'
                ? 'start'
                : 'update',
          ...(rawInput !== undefined
            ? { input: JSON.stringify(rawInput).slice(0, MAX_ACP_TOOL_OUTPUT_CHARS) }
            : {}),
          ...(typeof update.output === 'string'
            ? { output: update.output.slice(0, MAX_ACP_TOOL_OUTPUT_CHARS) }
            : {}),
        };
        if (toolEvents.length < MAX_ACP_EVENT_HISTORY) toolEvents.push(ev);
        request.onEvent?.({ type: 'tool', event: ev });
        request.onToolEvent?.(ev);
      }
    };

    const handleServerRequest = (
      id: unknown,
      method: string,
      params: Record<string, unknown>,
    ): void => {
      if (method === 'session/request_permission') {
        const toolCall = asRecord(params.toolCall);
        const toolKind = str(toolCall?.kind, 'edit');
        const toolTitle = str(toolCall?.title, toolKind);
        const rawOptions = Array.isArray(params.options)
          ? params.options.map(asRecord).filter((o): o is Record<string, unknown> => o !== null)
          : [];
        const decision = decideAcpPermission(request.permissionMode, toolKind, rawOptions);
        const matchingTool = toolEvents
          .slice()
          .reverse()
          .find((event) => event.title === toolTitle && event.kind === toolKind);
        const permissionEvent: AcpPermissionEvent = {
          toolCallId: str(toolCall?.toolCallId) || matchingTool?.toolCallId || null,
          title: toolTitle.slice(0, MAX_ACP_TOOL_OUTPUT_CHARS),
          kind: toolKind,
          outcome: decision.outcome,
          optionId: decision.optionId,
        };
        request.onEvent?.({ type: 'permission', event: permissionEvent });
        request.onPermissionEvent?.(permissionEvent);
        if (permissionDecisions.length < MAX_ACP_EVENT_HISTORY) {
          permissionDecisions.push({
            toolTitle: toolTitle.slice(0, MAX_ACP_TOOL_OUTPUT_CHARS),
            outcome: decision.outcome,
          });
        }
        sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            outcome: decision.optionId
              ? { outcome: 'selected', optionId: decision.optionId }
              : { outcome: 'cancelled' },
          },
        });
        return;
      }
      sendJson({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unsupported ACP client method: ${method}` },
      });
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (lineBuf.length + chunk.length > MAX_ACP_BUFFER_CHARS) {
        fail(new Error('ACP server exceeded the 4 MB line buffer limit.'));
        return;
      }
      lineBuf += chunk;
      let nl = lineBuf.indexOf('\n');
      while (nl !== -1) {
        const raw = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (raw.startsWith('{')) {
          try {
            const msg = asRecord(JSON.parse(raw));
            if (msg) {
              if (typeof msg.method === 'string' && msg.id !== undefined) {
                handleServerRequest(msg.id, msg.method, asRecord(msg.params) ?? {});
              } else if (typeof msg.method === 'string') {
                handleNotification(msg.method, asRecord(msg.params) ?? {});
              } else if (typeof msg.id === 'number') {
                const slot = pending.get(msg.id);
                if (slot) {
                  pending.delete(msg.id);
                  const rpcErr = asRecord(msg.error);
                  if (rpcErr) {
                    slot.reject(new Error(str(rpcErr.message, 'ACP JSON-RPC error')));
                  } else {
                    slot.resolve(msg.result);
                  }
                }
              }
            }
          } catch {
            // Ignore non-JSON preamble noise.
          }
        }
        nl = lineBuf.indexOf('\n');
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-8_000);
      request.onStderrChunk?.(chunk);
    });

    child.once('error', (err) => {
      fail(err);
    });
    child.once('close', (code) => {
      if (!settled) {
        fail(new Error(`ACP server exited early (code ${String(code ?? 1)}): ${stderr.trim()}`));
      }
    });

    void (async () => {
      await callRpc('initialize', {
        protocolVersion: 1,
        clientInfo: { name: 'Brain', version: '0.12.0' },
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: request.permissionMode !== 'read-only' },
        },
      });

      if (!activeSessionId) {
        const created = asRecord(
          await callRpc('session/new', { cwd: request.cwd, mcpServers: [] }),
        );
        activeSessionId = str(created?.sessionId, `acp_${String(Date.now())}`);
      }

      const promptRes = asRecord(
        await callRpc('session/prompt', {
          sessionId: activeSessionId,
          prompt: [{ type: 'text', text: request.prompt }],
        }),
      );

      if (isSettled()) return;
      settled = true;
      cleanup();
      const u = asRecord(promptRes?.usage);
      const usage: CliWorkerUsage | undefined = u
        ? {
            inputTokens: typeof u.inputTokens === 'number' ? u.inputTokens : 0,
            outputTokens: typeof u.outputTokens === 'number' ? u.outputTokens : 0,
            cachedTokens: typeof u.cachedTokens === 'number' ? u.cachedTokens : 0,
          }
        : undefined;
      resolve({
        sessionId: activeSessionId,
        text: textChunks.join('').trim() || str(promptRes?.text).trim(),
        stopReason: str(promptRes?.stopReason, 'end_turn'),
        toolEvents,
        permissionDecisions,
        ...(usage ? { usage } : {}),
      });
    })().catch((err: unknown) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });
  });
}
