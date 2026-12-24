import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { array, boolean, literal, number, object, string, union } from 'zod';
import { buildCliRuntimePath, killProcessTree } from '../ai/cli/process.js';
import type {
  OrchHookAction,
  OrchHookEvent,
  OrchHookTrace,
} from '../../../shared/ipc/orchestration.js';

const DEFAULT_HOOK_TIMEOUT_MS = 30_000;
const MAX_HOOK_OUTPUT_CHARS = 4_000;

export interface HookEntrySpec {
  name: string;
  command: string;
  timeoutMs: number;
  onBlock: OrchHookAction;
  injectOutput: boolean;
}

export interface HooksConfig {
  source: string;
  events: Partial<Record<OrchHookEvent, HookEntrySpec[]>>;
}

export interface RunLifecycleHooksResult {
  traces: OrchHookTrace[];
  blocked: boolean;
  blockAction: 'deny' | 'gate' | null;
  blockReason: string | null;
  injectedContext: string[];
}

const hookEventSchema = union([
  literal('PreDispatch'),
  literal('PostTurn'),
  literal('PreComplete'),
  literal('OnGateOpened'),
  literal('OnRateLimit'),
]);

const hookActionSchema = union([literal('deny'), literal('gate'), literal('warn')]);

const hookItemSchema = union([
  string().trim().min(1).max(500),
  object({
    name: string().trim().min(1).max(80).optional(),
    command: string().trim().min(1).max(500),
    timeoutMs: number().int().min(1_000).max(180_000).optional(),
    onBlock: hookActionSchema.optional(),
    action: hookActionSchema.optional(),
    injectOutput: boolean().optional(),
    injectStdout: boolean().optional(),
  }),
]);

const hookArrayItemSchema = object({
  event: hookEventSchema,
  name: string().trim().min(1).max(80).optional(),
  command: string().trim().min(1).max(500),
  timeoutMs: number().int().min(1_000).max(180_000).optional(),
  onBlock: hookActionSchema.optional(),
  action: hookActionSchema.optional(),
  injectOutput: boolean().optional(),
  injectStdout: boolean().optional(),
});

const hooksObjectMapSchema = object({
  PreDispatch: array(hookItemSchema).max(10).optional(),
  PostTurn: array(hookItemSchema).max(10).optional(),
  PreComplete: array(hookItemSchema).max(10).optional(),
  OnGateOpened: array(hookItemSchema).max(10).optional(),
  OnRateLimit: array(hookItemSchema).max(10).optional(),
});

const hooksFileSchema = union([
  object({
    enabled: boolean().optional(),
    hooks: union([hooksObjectMapSchema, array(hookArrayItemSchema).max(50)]),
  }),
  object({
    enabled: boolean().optional(),
    PreDispatch: array(hookItemSchema).max(10).optional(),
    PostTurn: array(hookItemSchema).max(10).optional(),
    PreComplete: array(hookItemSchema).max(10).optional(),
    OnGateOpened: array(hookItemSchema).max(10).optional(),
    OnRateLimit: array(hookItemSchema).max(10).optional(),
  }),
]);

const HOOK_EVENTS: readonly OrchHookEvent[] = [
  'PreDispatch',
  'PostTurn',
  'PreComplete',
  'OnGateOpened',
  'OnRateLimit',
];

let pluginHookProvider: ((workspacePath: string | null, event: OrchHookEvent) => HookEntrySpec[]) | null = null;

export function setPluginHookProvider(provider: typeof pluginHookProvider): void {
  pluginHookProvider = provider;
}

function normalizeHookItem(
  item:
    | string
    | {
        name?: string | undefined;
        command: string;
        timeoutMs?: number | undefined;
        onBlock?: OrchHookAction | undefined;
        action?: OrchHookAction | undefined;
        injectOutput?: boolean | undefined;
        injectStdout?: boolean | undefined;
      },
  event: OrchHookEvent,
  index: number,
): HookEntrySpec {
  if (typeof item === 'string') {
    return {
      name: `${event.toLowerCase()}-${String(index + 1)}`,
      command: item,
      timeoutMs: DEFAULT_HOOK_TIMEOUT_MS,
      onBlock: event === 'PreDispatch' || event === 'PreComplete' ? 'deny' : 'warn',
      injectOutput: false,
    };
  }
  return {
    name: item.name ?? `${event.toLowerCase()}-${String(index + 1)}`,
    command: item.command,
    timeoutMs: item.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
    onBlock:
      item.onBlock ??
      item.action ??
      (event === 'PreDispatch' || event === 'PreComplete' ? 'deny' : 'warn'),
    injectOutput: item.injectOutput === true || item.injectStdout === true,
  };
}

/**
 * Loads declarative lifecycle hooks from `.brain/hooks.json` in `cwd` (or parent `repoRoot`).
 * Supports both object-keyed (`{ hooks: { PreDispatch: [...] } }` / `{ PreDispatch: [...] }`)
 * and array (`{ hooks: [{ event: "PreDispatch", command: "...", injectStdout: true, action: "gate" }] }`) schemas.
 * Malformed configs are safely ignored rather than crashing agent turns.
 */
export function loadHooksConfig(cwd: string, repoRoot?: string | null): HooksConfig | null {
  const candidates = [
    join(resolve(cwd), '.brain', 'hooks.json'),
    ...(repoRoot && resolve(repoRoot) !== resolve(cwd)
      ? [join(resolve(repoRoot), '.brain', 'hooks.json')]
      : []),
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const raw = readFileSync(candidate, 'utf8');
      const parsedJson: unknown = JSON.parse(raw);
      const parsed = hooksFileSchema.safeParse(parsedJson);
      if (!parsed.success) continue;
      if (parsed.data.enabled === false) return null;
      const events: Partial<Record<OrchHookEvent, HookEntrySpec[]>> = {};

      if ('hooks' in parsed.data && Array.isArray(parsed.data.hooks)) {
        for (const entry of parsed.data.hooks) {
          const list = events[entry.event] ?? [];
          if (list.length >= 10) continue;
          list.push(normalizeHookItem(entry, entry.event, list.length));
          events[entry.event] = list;
        }
      } else {
        const map = ('hooks' in parsed.data ? parsed.data.hooks : parsed.data) as Partial<
          Record<OrchHookEvent, Array<Parameters<typeof normalizeHookItem>[0]>>
        >;
        for (const evt of HOOK_EVENTS) {
          const list = map[evt];
          if (list && list.length > 0) {
            events[evt] = list.map((entry, idx) => normalizeHookItem(entry, evt, idx));
          }
        }
      }
      return { source: candidate, events };
    } catch {
      continue;
    }
  }
  return null;
}

function executeHookCommand(params: {
  cwd: string;
  event: OrchHookEvent;
  spec: HookEntrySpec;
  env: Record<string, string>;
  signal?: AbortSignal;
}): Promise<{ trace: OrchHookTrace; stdout: string }> {
  return new Promise((resolveExec) => {
    const startedAt = Date.now();
    if (params.signal?.aborted) {
      resolveExec({
        stdout: '',
        trace: {
          event: params.event,
          name: params.spec.name,
          command: params.spec.command,
          passed: false,
          exitCode: 130,
          durationMs: 0,
          outputTail: 'Hook aborted.',
          action: params.spec.onBlock,
          ranAt: startedAt,
        },
      });
      return;
    }

    const mergedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...params.env,
      BRAIN_HOOK_EVENT: params.event,
      PATH: buildCliRuntimePath('/bin/sh', process.env.PATH),
    };
    const child = spawn('/bin/sh', ['-c', params.spec.command], {
      cwd: resolve(params.cwd),
      env: mergedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    let stdout = '';
    let combined = '';
    let timedOut = false;
    const killChild = killProcessTree(child);

    const onAbort = (): void => { killChild(); };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, params.spec.timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout = `${stdout}${chunk}`.slice(-MAX_HOOK_OUTPUT_CHARS);
      combined = `${combined}${chunk}`.slice(-MAX_HOOK_OUTPUT_CHARS);
    });
    child.stderr.on('data', (chunk: string) => {
      combined = `${combined}${chunk}`.slice(-MAX_HOOK_OUTPUT_CHARS);
    });

    const finalize = (exitCode: number, note?: string): void => {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
      const outputTail = [combined.trim(), note ?? ''].filter(Boolean).join('\n').slice(-MAX_HOOK_OUTPUT_CHARS);
      const passed = exitCode === 0 && !timedOut && !params.signal?.aborted;
      resolveExec({
        stdout: stdout.trim(),
        trace: {
          event: params.event,
          name: params.spec.name,
          command: params.spec.command,
          passed,
          exitCode,
          durationMs: Math.max(0, Date.now() - startedAt),
          outputTail,
          action: params.spec.onBlock,
          ranAt: startedAt,
        },
      });
    };

    child.once('error', (err) => { finalize(1, err.message); });
    child.once('close', (code) => {
      finalize(
        code ?? 1,
        timedOut ? `Hook timed out after ${String(Math.round(params.spec.timeoutMs / 1000))}s.` : undefined,
      );
    });
  });
}

/**
 * Executes all hooks registered for `event`, returning full telemetry traces,
 * any injected context text, and whether a blocking policy (`deny` or `gate`) fired.
 */
export async function runLifecycleHooks(params: {
  event: OrchHookEvent;
  cwd: string;
  repoRoot?: string | null;
  env: Record<string, string>;
  signal?: AbortSignal;
}): Promise<RunLifecycleHooksResult> {
  const config = loadHooksConfig(params.cwd, params.repoRoot);
  const hooks = [
    ...(config?.events[params.event] ?? []),
    ...(pluginHookProvider?.(params.repoRoot ?? params.cwd, params.event) ?? []),
  ];
  if (hooks.length === 0) {
    return {
      traces: [],
      blocked: false,
      blockAction: null,
      blockReason: null,
      injectedContext: [],
    };
  }

  const traces: OrchHookTrace[] = [];
  const injectedContext: string[] = [];

  for (const spec of hooks) {
    const { trace, stdout } = await executeHookCommand({
      cwd: params.cwd,
      event: params.event,
      spec,
      env: params.env,
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    });
    traces.push(trace);

    if (trace.passed) {
      if (spec.injectOutput && stdout) {
        injectedContext.push(`[Hook ${spec.name}]\n${stdout}`);
      }
      continue;
    }

    if (spec.onBlock === 'deny' || spec.onBlock === 'gate') {
      const reason = trace.outputTail || `Hook "${spec.name}" exited with code ${String(trace.exitCode)}.`;
      return {
        traces,
        blocked: true,
        blockAction: spec.onBlock,
        blockReason: `[${params.event}:${spec.name}] ${reason}`,
        injectedContext,
      };
    }
  }

  return {
    traces,
    blocked: false,
    blockAction: null,
    blockReason: null,
    injectedContext,
  };
}
