import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { array, boolean, number, object, string, union } from 'zod';
import { buildCliRuntimePath, killProcessTree } from '../ai/cli/process.js';
import type {
  OrchVerificationCheck,
  OrchVerificationState,
} from '../../../shared/ipc/orchestration.js';

const runFile = promisify(execFile);
const MAX_CHECK_OUTPUT_CHARS = 6_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_TIMEOUT_MS = 120_000;

export interface VerificationCommandSpec {
  name: string;
  command: string;
  timeoutMs: number;
}

export interface WorkspaceVerifyConfig {
  enabled: boolean;
  maxRetries: number;
  timeoutMs: number;
  onlyWhenDirty: boolean;
  commands: VerificationCommandSpec[];
  source: string;
}

const commandEntrySchema = union([
  string().trim().min(1).max(500),
  object({
    name: string().trim().min(1).max(80),
    command: string().trim().min(1).max(500),
    timeoutMs: number().int().min(5_000).max(600_000).optional(),
  }),
]);

const verifyFileSchema = object({
  enabled: boolean().optional(),
  maxRetries: number().int().min(0).max(5).optional(),
  timeoutMs: number().int().min(5_000).max(600_000).optional(),
  onlyWhenDirty: boolean().optional(),
  commands: array(commandEntrySchema).min(1).max(10),
});

function deriveCheckName(command: string, index: number): string {
  const trimmed = command.trim();
  const npmMatch = /^(?:npm|pnpm|yarn)\s+(?:run\s+)?([a-zA-Z0-9:_-]+)/.exec(trimmed);
  if (npmMatch?.[1]) return npmMatch[1];
  const firstToken = trimmed.split(/\s+/)[0] ?? '';
  return firstToken.slice(0, 32) || `check-${String(index + 1)}`;
}

export function buildVerifyConfigFromCommands(params: {
  commands: readonly string[];
  maxRetries?: number;
  onlyWhenDirty?: boolean;
  timeoutMs?: number;
}): WorkspaceVerifyConfig | null {
  const cleaned = params.commands.map((c) => c.trim()).filter(Boolean).slice(0, 10);
  if (cleaned.length === 0) return null;
  const timeoutMs = Math.min(600_000, Math.max(5_000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const maxRetries = Math.min(5, Math.max(0, Math.trunc(params.maxRetries ?? DEFAULT_MAX_RETRIES)));
  return {
    enabled: true,
    maxRetries,
    timeoutMs,
    onlyWhenDirty: params.onlyWhenDirty ?? false,
    commands: cleaned.map((command, idx) => ({
      name: deriveCheckName(command, idx),
      command,
      timeoutMs,
    })),
    source: 'task',
  };
}

/**
 * Loads optional deterministic verification checks from `.brain/verify.json`
 * (searching `cwd` first, then `fallbackRoot` for linked worktrees).
 */
export function loadWorkspaceVerifyConfig(
  cwd: string,
  fallbackRoot?: string | null,
): WorkspaceVerifyConfig | null {
  const candidates = [
    join(resolve(cwd), '.brain', 'verify.json'),
    ...(fallbackRoot && resolve(fallbackRoot) !== resolve(cwd)
      ? [join(resolve(fallbackRoot), '.brain', 'verify.json')]
      : []),
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const raw = readFileSync(candidate, 'utf8');
      const parsedJson: unknown = JSON.parse(raw);
      const parsed = verifyFileSchema.safeParse(parsedJson);
      if (!parsed.success) continue;
      if (parsed.data.enabled === false) return null;
      const defaultTimeout = parsed.data.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const commands: VerificationCommandSpec[] = parsed.data.commands.map((entry, idx) =>
        typeof entry === 'string'
          ? { name: deriveCheckName(entry, idx), command: entry, timeoutMs: defaultTimeout }
          : {
              name: entry.name,
              command: entry.command,
              timeoutMs: entry.timeoutMs ?? defaultTimeout,
            },
      );
      return {
        enabled: true,
        maxRetries: parsed.data.maxRetries ?? DEFAULT_MAX_RETRIES,
        timeoutMs: defaultTimeout,
        onlyWhenDirty: parsed.data.onlyWhenDirty ?? true,
        commands,
        source: candidate,
      };
    } catch {
      continue;
    }
  }
  return null;
}

/** Returns true when `cwd` has uncommitted git modifications (or is not a git repo). */
export async function hasWorkspaceChanges(cwd: string): Promise<boolean> {
  try {
    const { stdout } = await runFile('git', ['-C', resolve(cwd), 'status', '--porcelain'], {
      timeout: 5_000,
      maxBuffer: 512_000,
    });
    return stdout.trim().length > 0;
  } catch {
    return true;
  }
}

function runShellCheck(params: {
  cwd: string;
  spec: VerificationCommandSpec;
  signal?: AbortSignal;
}): Promise<OrchVerificationCheck> {
  return new Promise<OrchVerificationCheck>((resolveCheck) => {
    const startedAt = Date.now();
    if (params.signal?.aborted) {
      resolveCheck({
        name: params.spec.name,
        command: params.spec.command,
        passed: false,
        exitCode: 130,
        durationMs: 0,
        outputTail: 'Verification cancelled.',
      });
      return;
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: buildCliRuntimePath('/bin/sh', process.env.PATH),
      CI: '1',
    };
    const child = spawn('/bin/sh', ['-c', params.spec.command], {
      cwd: resolve(params.cwd),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    let combined = '';
    let timedOut = false;
    const killChild = killProcessTree(child);

    const onAbort = (): void => { killChild(); };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    const timeout = setTimeout(() => {
      timedOut = true;
      killChild();
    }, params.spec.timeoutMs);

    const append = (chunk: string): void => {
      combined = `${combined}${chunk}`.slice(-MAX_CHECK_OUTPUT_CHARS);
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const finalize = (exitCode: number, extraNote?: string): void => {
      clearTimeout(timeout);
      params.signal?.removeEventListener('abort', onAbort);
      const outputTail = [combined.trim(), extraNote ?? ''].filter(Boolean).join('\n').slice(-MAX_CHECK_OUTPUT_CHARS);
      resolveCheck({
        name: params.spec.name,
        command: params.spec.command,
        passed: exitCode === 0 && !timedOut && !params.signal?.aborted,
        exitCode,
        durationMs: Math.max(0, Date.now() - startedAt),
        outputTail,
      });
    };

    child.once('error', (error) => {
      finalize(1, error.message);
    });
    child.once('close', (code) => {
      finalize(
        code ?? 1,
        timedOut
          ? `Verification check timed out after ${String(Math.round(params.spec.timeoutMs / 1000))}s.`
          : undefined,
      );
    });
  });
}

/** Runs configured verification checks sequentially, stopping at the first failing check. */
export async function runVerificationSuite(params: {
  cwd: string;
  commands: readonly VerificationCommandSpec[];
  signal?: AbortSignal;
}): Promise<{ passed: boolean; checks: OrchVerificationCheck[] }> {
  const checks: OrchVerificationCheck[] = [];
  for (const spec of params.commands) {
    const result = await runShellCheck({
      cwd: params.cwd,
      spec,
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    });
    checks.push(result);
    if (!result.passed) {
      return { passed: false, checks };
    }
  }
  return { passed: true, checks };
}

export function buildVerificationRetryPrompt(params: {
  attempt: number;
  maxRetries: number;
  checks: readonly OrchVerificationCheck[];
}): string {
  const failed = params.checks.find((c) => !c.passed) ?? params.checks.at(-1);
  if (!failed) return 'Verification checks failed. Inspect and fix the workspace.';
  const tail = failed.outputTail.trim() || '(no output captured)';
  return [
    `Deterministic verification failed (attempt ${String(params.attempt)}/${String(params.maxRetries + 1)}).`,
    `Check \`${failed.name}\` (\`${failed.command}\`) exited with code ${String(failed.exitCode)}:`,
    '',
    '```text',
    tail,
    '```',
    '',
    'Fix the root cause of this failure in the workspace, re-verify locally, and summarize what you fixed.',
  ].join('\n');
}

export function formatVerificationSummary(state: OrchVerificationState): string {
  const lines = state.checks.map((c) => {
    const icon = c.passed ? 'PASS' : 'FAIL';
    const secs = (c.durationMs / 1000).toFixed(1);
    return `[${icon}] ${c.name} (${c.command}) — ${secs}s (exit ${String(c.exitCode)})`;
  });
  const header = `Verification ${state.status.toUpperCase()} (attempt ${String(state.attempt)}/${String(state.maxAttempts)})`;
  const failed = state.checks.find((c) => !c.passed);
  const failedTail = failed?.outputTail.trim()
    ? `\n\nFailure tail (${failed.name}):\n${failed.outputTail.trim()}`
    : '';
  return `${header}\n${lines.join('\n')}${failedTail}`;
}
