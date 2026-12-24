import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CLI_ADAPTERS } from './adapters.js';
import { runAcpSession, type AcpStreamEvent, type AcpWorkerRequest } from './acp.js';
import { buildCliRuntimePath, spawnCliProcess } from './process.js';
import {
  CLI_AGENT_IDS,
  type CliAgentAdapter,
  type CliAgentId,
  type CliAgentInfo,
  type CliWorkerResult,
} from '../../../../shared/ipc/cli.js';

const execFileAsync = promisify(execFile);
const DEFAULT_WORKER_TIMEOUT_MS = 15 * 60_000;
const WORKER_OUTPUT_LIMIT = 16_000_000;
const CACHE_TTL_MS = 30_000;
const VERSION_CACHE_TTL_MS = 5 * 60_000;

const customAdapters = new Map<CliAgentId, CliAgentAdapter>();
let cachedInfo: { at: number; agents: CliAgentInfo[] } | null = null;
let inFlightList: Promise<CliAgentInfo[]> | null = null;
const versionCache = new Map<string, { at: number; version: string | null }>();

/** Register or override a CLI agent adapter cleanly without modifying core adapter tables. */
export function registerCliAdapter(adapter: CliAgentAdapter): () => void {
  customAdapters.set(adapter.id, adapter);
  cachedInfo = null;
  return () => {
    if (customAdapters.get(adapter.id) === adapter) {
      customAdapters.delete(adapter.id);
      cachedInfo = null;
    }
  };
}

export function unregisterCliAdapter(id: CliAgentId): void {
  customAdapters.delete(id);
  cachedInfo = null;
}

/** Extracts a clean semver-like CLI version token (e.g. `1.5.18`, `2.1.44`) from `--version` stdout. */
export function parseCliVersionOutput(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const match = /\b(?:v)?(\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?)\b/.exec(cleaned);
  if (match?.[1]) return match[1];
  const firstLine = cleaned.split('\n')[0]?.trim() ?? '';
  return firstLine.length > 0 && firstLine.length <= 32 ? firstLine : null;
}

async function probeCliVersion(executable: string, refresh: boolean): Promise<string | null> {
  const cached = versionCache.get(executable);
  if (!refresh && cached && Date.now() - cached.at < VERSION_CACHE_TTL_MS) {
    return cached.version;
  }
  let version: string | null;
  try {
    const { stdout } = await execFileAsync(executable, ['--version'], {
      timeout: 1_200,
      maxBuffer: 64_000,
      encoding: 'utf8',
      env: { ...process.env, PATH: buildCliRuntimePath(executable, process.env.PATH) },
    });
    version = parseCliVersionOutput(stdout);
  } catch {
    version = null;
  }
  versionCache.set(executable, { at: Date.now(), version });
  return version;
}

export function getCliAdapter(id: CliAgentId): CliAgentAdapter {
  return customAdapters.get(id) ?? CLI_ADAPTERS[id];
}

export async function listCliAgents(refresh = false): Promise<CliAgentInfo[]> {
  if (!refresh && cachedInfo && Date.now() - cachedInfo.at < CACHE_TTL_MS) {
    return cachedInfo.agents;
  }
  if (!refresh && inFlightList) return inFlightList;

  const task = Promise.all(
    CLI_AGENT_IDS.map(async (id): Promise<CliAgentInfo> => {
      const adapter = getCliAdapter(id);
      const executable = adapter.findExecutable();
      return {
        id: adapter.id,
        label: adapter.label,
        binary: adapter.binary,
        installed: executable !== null,
        executable,
        version: executable ? await probeCliVersion(executable, refresh) : null,
        models: [...adapter.models],
        supportsEffort: adapter.supportsEffort,
        authHint: adapter.authHint,
      };
    }),
  ).then((agents) => {
    cachedInfo = { at: Date.now(), agents };
    return agents;
  });

  if (!refresh) {
    inFlightList = task.finally(() => {
      if (inFlightList === task) inFlightList = null;
    });
    return inFlightList;
  }
  return task;
}

export async function runCliWorker(request: AcpWorkerRequest): Promise<CliWorkerResult> {
  const adapter = getCliAdapter(request.agent);
  const executable = adapter.findExecutable();
  if (!executable) {
    throw new Error(`${adapter.label} CLI (\`${adapter.binary}\`) was not found on PATH.`);
  }
  if (request.transport === 'acp') {
    const acpExecutable =
      adapter.findAcpExecutable?.() ?? (adapter.supportsAcp ? executable : null);
    if (adapter.supportsAcp && adapter.acpArgs && acpExecutable) {
      let acpActivity = false;
      const onAcpEvent = (event: AcpStreamEvent): void => {
        if (event.type !== 'error') acpActivity = true;
        request.onAcpEvent?.(event);
      };
      try {
        const acp = await runAcpSession({
          executable: acpExecutable,
          args: adapter.acpArgs(request),
          cwd: request.cwd,
          prompt: request.prompt,
          permissionMode: request.permissionMode ?? 'workspace-write',
          agent: request.agent,
          ...(request.sandbox !== undefined ? { sandbox: request.sandbox } : {}),
          ...(request.sessionId ? { sessionId: request.sessionId } : {}),
          ...(request.env !== undefined ? { env: request.env } : {}),
          ...(request.unsetEnv !== undefined ? { unsetEnv: request.unsetEnv } : {}),
          timeoutMs: request.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS,
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
          ...(request.onPid !== undefined ? { onPid: request.onPid } : {}),
          ...(request.onOutput !== undefined ? { onTextChunk: request.onOutput } : {}),
          ...(request.onStderr !== undefined ? { onStderrChunk: request.onStderr } : {}),
          onEvent: onAcpEvent,
          onToolEvent: (event) => {
            request.onOutput?.(
              `\n[ACP ${event.status}] ${event.title}${event.output ? `\n${event.output}` : ''}\n`,
            );
          },
        });
        if (acp.stopReason !== 'end_turn') {
          acpActivity = true;
          onAcpEvent({
            type: 'error',
            message: `ACP session ended with stop reason: ${acp.stopReason}.`,
          });
          throw new Error(`ACP session did not complete: ${acp.stopReason}.`);
        }
        return {
          text: acp.text,
          sessionId: acp.sessionId,
          ...(acp.usage !== undefined ? { usage: acp.usage } : {}),
          exitCode: 0,
          stderr: '',
        };
      } catch (error) {
        if (acpActivity) throw error;
        request.onStderr?.(
          `ACP failed (${error instanceof Error ? error.message : String(error)}); falling back to CLI streaming.\n`,
        );
      }
    } else {
      request.onStderr?.(
        `${adapter.label} ACP transport is unavailable; falling back to CLI streaming.\n`,
      );
    }
  }

  const args = adapter.buildWorkerArgs(request);
  const res = await spawnCliProcess({
    executable,
    args,
    cwd: request.cwd,
    agent: request.agent,
    ...(request.permissionMode !== undefined ? { permissionMode: request.permissionMode } : {}),
    ...(request.sandbox !== undefined ? { sandbox: request.sandbox } : {}),
    ...(request.env !== undefined ? { env: request.env } : {}),
    ...(request.unsetEnv !== undefined ? { unsetEnv: request.unsetEnv } : {}),
    timeoutMs: request.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS,
    outputLimit: WORKER_OUTPUT_LIMIT,
    ...(request.onPid !== undefined ? { onPid: request.onPid } : {}),
    ...(request.onOutput !== undefined ? { onStdoutChunk: request.onOutput } : {}),
    ...(request.onStderr !== undefined ? { onStderrChunk: request.onStderr } : {}),
    ...(request.signal !== undefined ? { signal: request.signal } : {}),
  });

  const parsed = adapter.parseWorkerStdout(res.stdout);
  if (res.exitCode !== 0) {
    const detail = res.stderr.trim().slice(-2_000) || `exit ${String(res.exitCode)}`;
    const reason = res.timedOut
      ? `${adapter.label} timed out.`
      : res.truncated
        ? `${adapter.label} exceeded output limit.`
        : detail;
    const auth = /sign[ -]?in|login|unauthorized|\b401\b/i.test(reason)
      ? ` ${adapter.authHint}`
      : '';
    throw new Error(`${adapter.label} failed: ${reason}${auth}`);
  }
  return {
    text: parsed.text,
    ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
    ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
    exitCode: res.exitCode,
    stderr: res.stderr,
  };
}
