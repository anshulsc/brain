import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import type {
  OrchDispatch,
  OrchDispatchStatus,
  OrchPermissionMode,
  OrchRun,
  OrchRunStatus,
  OrchTask,
  OrchTaskStatus,
} from '@/core/desktop/orchestrationBridge';

export type AgentId = AiCliAgentInfo['id'];

export const AGENT_BRAND: Record<AgentId, { short: string; tagline: string }> = {
  claude: { short: 'CL', tagline: 'Anthropic Claude Code' },
  antigravity: { short: 'AG', tagline: 'Google Antigravity CLI (agy)' },
  kimi: { short: 'KM', tagline: 'Moonshot Kimi Code' },
  codex: { short: 'CX', tagline: 'OpenAI Codex CLI' },
  gemini: { short: 'GM', tagline: 'Google Gemini CLI' },
  opencode: { short: 'OC', tagline: 'OpenCode CLI' },
};

export const EFFORT_CHOICES = [
  { id: 'default', label: 'Auto' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Med' },
  { id: 'high', label: 'High' },
] as const;

export type EffortChoice = (typeof EFFORT_CHOICES)[number]['id'];

export const PERMISSION_CHOICES: readonly {
  id: OrchPermissionMode;
  label: string;
  shortLabel: string;
  description: string;
  tone: 'safe' | 'warn' | 'accent' | 'danger';
}[] = [
  {
    id: 'read-only',
    label: 'Read-Only (Plan)',
    shortLabel: 'Read-Only',
    description: 'Inspect & plan only — no file writes or mutating shell commands.',
    tone: 'safe',
  },
  {
    id: 'ask',
    label: 'Ask / Safe',
    shortLabel: 'Ask',
    description: 'Sandboxed / prompts for approval gate before risky edits or commands.',
    tone: 'warn',
  },
  {
    id: 'workspace-write',
    label: 'Workspace Write',
    shortLabel: 'Write',
    description: 'Auto-accept edits & build/test commands inside this workspace/worktree.',
    tone: 'accent',
  },
  {
    id: 'full-access',
    label: 'Full Access (YOLO)',
    shortLabel: 'Full',
    description: 'Unattended full tool & shell access with permission prompts bypassed.',
    tone: 'danger',
  },
];

export function permissionMeta(mode: OrchPermissionMode) {
  return PERMISSION_CHOICES.find((p) => p.id === mode) ?? PERMISSION_CHOICES[2];
}

export function permissionBadgeClass(mode: OrchPermissionMode): string {
  switch (mode) {
    case 'read-only':
      return 'border-area-career/40 bg-area-career/10 text-area-career';
    case 'ask':
      return 'border-warning/40 bg-warning/10 text-warning';
    case 'full-access':
      return 'border-negative/45 bg-negative/12 text-negative';
    default:
      return 'border-positive/40 bg-positive/10 text-positive';
  }
}

/** Builds a human-readable CLI invocation string matching the adapter's real flags. */
export function formatCliInvocation(
  task: OrchTask,
  dispatch: OrchDispatch | null,
  binary: string,
): string {
  const perm = task.permissionMode;
  const flags: string[] = [];
  switch (task.agentId) {
    case 'claude':
      flags.push('-p', '…', '--output-format', 'stream-json', '--verbose');
      flags.push(
        ...(perm === 'read-only'
          ? ['--permission-mode', 'plan']
          : perm === 'ask'
            ? ['--permission-mode', 'default']
            : perm === 'full-access'
              ? ['--dangerously-skip-permissions']
              : ['--permission-mode', 'acceptEdits']),
      );
      if (task.model) flags.push('--model', task.model);
      if (task.effort !== 'default') flags.push('--effort', task.effort);
      if (dispatch?.sessionId) flags.push('--resume', dispatch.sessionId.slice(0, 10));
      break;
    case 'antigravity':
      flags.push('-p', '…', '--output-format', 'stream-json');
      flags.push(
        ...(perm === 'read-only'
          ? ['--mode', 'plan', '--sandbox']
          : perm === 'ask'
            ? ['--mode', 'accept-edits', '--sandbox']
            : perm === 'full-access'
              ? ['--mode', 'auto', '--dangerously-skip-permissions']
              : ['--mode', 'accept-edits']),
      );
      if (task.model) flags.push('--model', task.model);
      if (task.effort !== 'default') flags.push('--effort', task.effort);
      if (dispatch?.sessionId) flags.push('--resume', dispatch.sessionId.slice(0, 10));
      break;
    case 'codex':
      flags.push('exec', '--json');
      flags.push(
        ...(perm === 'read-only'
          ? ['--sandbox', 'read-only']
          : perm === 'ask'
            ? ['--sandbox', 'workspace-write']
            : perm === 'full-access'
              ? ['--dangerously-bypass-approvals-and-sandbox']
              : ['--full-auto']),
      );
      if (task.model) flags.push('-m', task.model);
      break;
    case 'gemini':
      flags.push('-p', '…', '--output-format', 'stream-json');
      flags.push(
        ...(perm === 'read-only'
          ? ['--approval-mode', 'plan']
          : perm === 'ask'
            ? ['--approval-mode', 'default']
            : perm === 'workspace-write'
              ? ['--approval-mode', 'auto_edit']
              : ['--yolo']),
      );
      if (task.model) flags.push('-m', task.model);
      break;
    case 'kimi':
      flags.push('--prompt', '…', '--output-format', 'stream-json');
      if (task.model) flags.push('--model', task.model);
      if (dispatch?.sessionId) flags.push('--session', dispatch.sessionId.slice(0, 10));
      break;
    default:
      flags.push('run', '--format', 'json');
      if (task.model) flags.push('--model', task.model);
      break;
  }
  return `${binary} ${flags.join(' ')}`;
}

export function statusDotClass(status: OrchRunStatus | OrchTaskStatus | OrchDispatchStatus): string {
  switch (status) {
    case 'active':
    case 'running':
    case 'dispatched':
    case 'starting':
      return 'bg-accent animate-pulse';
    case 'blocked':
    case 'waiting_gate':
      return 'bg-warning animate-pulse';
    case 'completed':
    case 'settled':
      return 'bg-positive';
    case 'failed':
      return 'bg-negative';
    default:
      return 'bg-ink-faint';
  }
}

export function statusLabel(status: OrchRunStatus | OrchTaskStatus | OrchDispatchStatus): string {
  switch (status) {
    case 'active':
    case 'running':
    case 'dispatched':
    case 'starting':
      return 'Running';
    case 'blocked':
    case 'waiting_gate':
      return 'Needs approval';
    case 'completed':
    case 'settled':
      return 'Done';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Stopped';
    default:
      return 'Queued';
  }
}

export function repoBasename(repoPath: string | null): string {
  if (!repoPath) return 'General';
  const parts = repoPath.replace(/\/+$/, '').split('/');
  return parts.at(-1) || repoPath;
}

export interface RepoRunGroup {
  key: string;
  label: string;
  repoPath: string | null;
  runs: OrchRun[];
}

export function groupRunsByRepo(runs: readonly OrchRun[]): RepoRunGroup[] {
  const byKey = new Map<string, RepoRunGroup>();
  for (const run of runs) {
    const key = run.repoPath ?? '__general__';
    const existing = byKey.get(key);
    if (existing) {
      existing.runs.push(run);
    } else {
      byKey.set(key, {
        key,
        label: repoBasename(run.repoPath),
        repoPath: run.repoPath,
        runs: [run],
      });
    }
  }
  return Array.from(byKey.values());
}

export interface DiffFileEntry {
  code: string;
  path: string;
}

export interface DiffSummary {
  added: number;
  removed: number;
  files: DiffFileEntry[];
}

export function parseDiffSummary(diff: string, status: string): DiffSummary {
  let added = 0;
  let removed = 0;
  if (diff) {
    for (const line of diff.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
      else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
    }
  }
  const files: DiffFileEntry[] = [];
  if (status) {
    for (const raw of status.split('\n')) {
      const trimmed = raw.trimEnd();
      if (trimmed.length < 3) continue;
      const code = trimmed.slice(0, 2).trim() || 'M';
      const filePath = trimmed.slice(3).trim();
      if (filePath) files.push({ code, path: filePath });
    }
  }
  return { added, removed, files };
}

export function formatRelativeTime(timestampMs: number): string {
  const deltaSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (deltaSec < 60) return 'now';
  const mins = Math.floor(deltaSec / 60);
  if (mins < 60) return `${String(mins)}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${String(hours)}h`;
  return `${String(Math.floor(hours / 24))}d`;
}
