export const CLI_AGENT_IDS = ['kimi', 'claude', 'antigravity', 'codex', 'gemini', 'opencode'] as const;
export type CliAgentId = (typeof CLI_AGENT_IDS)[number];

export const CLI_EFFORT_LEVELS = ['default', 'low', 'medium', 'high'] as const;
export type CliEffortLevel = (typeof CLI_EFFORT_LEVELS)[number];

export const CLI_PERMISSION_MODES = ['read-only', 'ask', 'workspace-write', 'full-access'] as const;
export type CliPermissionMode = (typeof CLI_PERMISSION_MODES)[number];

export interface CliModelOption {
  id: string;
  label: string;
  tag?: string;
}

export interface CliAgentInfo {
  id: CliAgentId;
  label: string;
  binary: string;
  installed: boolean;
  executable: string | null;
  version: string | null;
  models: CliModelOption[];
  supportsEffort: boolean;
  authHint: string;
}

export interface CliWorkerUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export interface CliWorkerRequest {
  agent: CliAgentId;
  prompt: string;
  cwd: string;
  model?: string;
  effort?: CliEffortLevel;
  permissionMode?: CliPermissionMode;
  /** Enforce OS-level macOS Seatbelt confinement for non-full-access permission modes (default true). */
  sandbox?: boolean;
  sessionId?: string;
  transport?: 'cli' | 'acp';
  env?: Record<string, string>;
  unsetEnv?: readonly string[];
  timeoutMs?: number;
  onPid?: (pid: number) => void;
  onOutput?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface CliWorkerParsed {
  text: string;
  sessionId?: string;
  usage?: CliWorkerUsage;
}

export interface CliWorkerResult {
  text: string;
  sessionId?: string;
  usage?: CliWorkerUsage;
  exitCode: number;
  stderr: string;
}

export interface CliAgentAdapter {
  readonly id: CliAgentId;
  readonly label: string;
  readonly binary: string;
  readonly authHint: string;
  readonly supportsEffort: boolean;
  readonly models: readonly CliModelOption[];
  readonly supportsAcp?: boolean;
  findExecutable: () => string | null;
  findAcpExecutable?: () => string | null;
  acpArgs?: (request: CliWorkerRequest) => string[];
  buildWorkerArgs: (request: CliWorkerRequest) => string[];
  parseWorkerStdout: (stdout: string) => CliWorkerParsed;
}

export function isCliAgentId(value: unknown): value is CliAgentId {
  return CLI_AGENT_IDS.some((id) => id === value);
}

export function isCliEffortLevel(value: unknown): value is CliEffortLevel {
  return CLI_EFFORT_LEVELS.some((level) => level === value);
}

export function isCliPermissionMode(value: unknown): value is CliPermissionMode {
  return CLI_PERMISSION_MODES.some((mode) => mode === value);
}
