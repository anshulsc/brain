import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  isCliEffortLevel,
  isCliPermissionMode,
  type CliAgentId,
  type CliEffortLevel,
  type CliPermissionMode,
} from '../../../shared/ipc/cli.js';
import { mapActivityRow, validateActivityInput } from './activity.js';
import type { CostTotals, TokenUsage } from './costPricing.js';
import type {
  OrchActivityEvent,
  OrchActivityEventInput,
  OrchCheckpoint,
  OrchCostAnalytics,
  OrchCostAnalyticsFilter,
  OrchCostBreakdown,
  OrchCreateRunInput,
  OrchDagConvergence,
  OrchDecisionGate,
  OrchDispatch,
  OrchDispatchStatus,
  OrchDispatchTelemetry,
  OrchMessage,
  OrchMessageKind,
  OrchPermissionMode,
  OrchQueuedPrompt,
  OrchRun,
  OrchRunDetail,
  OrchRunStatus,
  OrchTask,
  OrchTaskStatus,
  OrchVerificationState,
  OrchWorkerMode,
  OrchWorktreeMode,
} from '../../../shared/ipc/orchestration.js';

const MAX_DB_OUTPUT_TAIL = 64_000;
const MAX_SUMMARY_CHARS = 32_000;
const MAX_EVIDENCE_CHARS = 16_000;
const MAX_MESSAGE_BODY_CHARS = 32_000;
const DEFAULT_TAIL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type BudgetedCreateRunInput = OrchCreateRunInput & { budgetUsd?: number | null };
export type BudgetedOrchRun = OrchRun & { budgetUsd: number | null };

export interface DispatchUsageInput extends TokenUsage {
  dispatchId: string;
  turnIndex: number;
  model: string | null;
  agentId: CliAgentId;
  estimatedCostUsd: number | null;
  occurredAt?: number;
}

export type CostAnalyticsFilter = OrchCostAnalyticsFilter;
export type CostBreakdown = OrchCostBreakdown;
export type CostAnalytics = OrchCostAnalytics;

export interface ActivityAppendResult {
  event: OrchActivityEvent;
  inserted: boolean;
}

function computeDagConvergence(statuses: readonly OrchTaskStatus[]): OrchDagConvergence {
  if (statuses.length === 0) return 'empty';
  if (statuses.every((s) => s === 'completed' || s === 'failed' || s === 'cancelled')) {
    return 'all-done';
  }
  const hasActive = statuses.some((s) => s === 'ready' || s === 'dispatched' || s === 'pending');
  const hasBlocked = statuses.some((s) => s === 'blocked');
  if (!hasActive && hasBlocked) return 'stuck';
  return 'active';
}

function trimTailAtLineBoundary(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const sliced = text.slice(-limit);
  const firstNl = sliced.indexOf('\n');
  return firstNl !== -1 && firstNl < sliced.length - 1 ? sliced.slice(firstNl + 1) : sliced;
}

export function hashDispatchToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function asStr(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asOptStr(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNum(value: unknown): number {
  return typeof value === 'number' ? value : Number(value ?? 0);
}

function asOptNum(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

function mapCostTotals(row: Record<string, unknown> | undefined): CostTotals {
  return {
    inputTokens: asNum(row?.input_tokens),
    cachedTokens: asNum(row?.cached_tokens),
    outputTokens: asNum(row?.output_tokens),
    estimatedCostUsd: asNum(row?.estimated_cost_usd),
    unpricedDispatches: asNum(row?.unpriced_dispatches),
  };
}

function mapRun(row: Record<string, unknown>): BudgetedOrchRun {
  return {
    id: asStr(row.id),
    objective: asStr(row.objective),
    repoPath: asOptStr(row.repo_path),
    status: asStr(row.status) as OrchRunStatus,
    budgetUsd: asOptNum(row.budget_usd),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function isWorkerMode(value: string | null): value is OrchWorkerMode {
  return (
    value === 'plan' ||
    value === 'architect' ||
    value === 'code' ||
    value === 'review' ||
    value === 'debug'
  );
}

function mapTask(row: Record<string, unknown>): OrchTask {
  const rawOutcome = asOptStr(row.outcome);
  const rawEffort = asOptStr(row.effort);
  const effort: CliEffortLevel = isCliEffortLevel(rawEffort) ? rawEffort : 'default';
  const rawPerm = asOptStr(row.permission_mode);
  const permissionMode: CliPermissionMode = isCliPermissionMode(rawPerm)
    ? rawPerm
    : 'workspace-write';
  return {
    id: asStr(row.id),
    runId: asStr(row.run_id),
    title: asStr(row.title),
    spec: asStr(row.spec),
    deps: parseJsonStringArray(row.deps_json),
    agentId: asStr(row.agent_id) as CliAgentId,
    model: asOptStr(row.model),
    effort,
    mode: isWorkerMode(asOptStr(row.mode)) ? (asStr(row.mode) as OrchWorkerMode) : 'code',
    permissionMode,
    worktreeMode: asStr(row.worktree_mode) as OrchWorktreeMode,
    status: asStr(row.status) as OrchTaskStatus,
    outcome: rawOutcome === 'succeeded' || rawOutcome === 'failed' ? rawOutcome : null,
    summary: asOptStr(row.summary),
    evidence: asOptStr(row.evidence),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function parseVerificationState(raw: unknown): OrchVerificationState | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const status = obj.status;
    if (status !== 'idle' && status !== 'running' && status !== 'passed' && status !== 'failed') {
      return null;
    }
    const checksRaw = Array.isArray(obj.checks) ? obj.checks : [];
    const checks = checksRaw
      .filter(
        (c): c is Record<string, unknown> =>
          typeof c === 'object' && c !== null && !Array.isArray(c),
      )
      .map((c) => ({
        name: asStr(c.name),
        command: asStr(c.command),
        passed: c.passed === true,
        exitCode: asNum(c.exitCode),
        durationMs: asNum(c.durationMs),
        outputTail: asStr(c.outputTail),
      }));
    return {
      status,
      attempt: asNum(obj.attempt),
      maxAttempts: asNum(obj.maxAttempts),
      checks,
      updatedAt: asNum(obj.updatedAt),
    };
  } catch {
    return null;
  }
}

function parseTelemetry(raw: unknown): OrchDispatchTelemetry | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const perm = asStr(obj.permissionMode);
    const effort = asStr(obj.effort);
    const hooksRaw = Array.isArray(obj.hooks) ? obj.hooks : [];
    const hooks = hooksRaw
      .filter(
        (h): h is Record<string, unknown> =>
          typeof h === 'object' && h !== null && !Array.isArray(h),
      )
      .map((h) => ({
        event: asStr(h.event) as OrchDispatchTelemetry['hooks'][number]['event'],
        name: asStr(h.name),
        command: asStr(h.command),
        passed: h.passed === true,
        exitCode: asNum(h.exitCode),
        durationMs: asNum(h.durationMs),
        outputTail: asStr(h.outputTail),
        action: (asStr(h.action) || 'warn') as OrchDispatchTelemetry['hooks'][number]['action'],
        ranAt: asNum(h.ranAt),
      }));
    return {
      sandboxed: obj.sandboxed === true,
      permissionMode: isCliPermissionMode(perm) ? perm : 'workspace-write',
      model: asOptStr(obj.model),
      effort: isCliEffortLevel(effort) ? effort : 'default',
      cwd: asStr(obj.cwd),
      instructionFiles: Array.isArray(obj.instructionFiles)
        ? obj.instructionFiles.filter((x): x is string => typeof x === 'string')
        : [],
      preamblePreview: asStr(obj.preamblePreview),
      contextLimitTokens: asNum(obj.contextLimitTokens) || 200_000,
      inputTokens: asNum(obj.inputTokens),
      outputTokens: asNum(obj.outputTokens),
      cachedTokens: asNum(obj.cachedTokens),
      turnsCount: asNum(obj.turnsCount),
      lastTurnDurationMs: asOptNum(obj.lastTurnDurationMs),
      accountId: asOptStr(obj.accountId),
      recipeApplied: asOptStr(obj.recipeApplied),
      hooks,
      updatedAt: asNum(obj.updatedAt),
    };
  } catch {
    return null;
  }
}

function mapDispatch(row: Record<string, unknown>): OrchDispatch {
  return {
    id: asStr(row.id),
    taskId: asStr(row.task_id),
    runId: asStr(row.run_id),
    agentId: asStr(row.agent_id) as CliAgentId,
    pid: asOptNum(row.pid),
    sessionId: asOptStr(row.session_id),
    worktreePath: asOptStr(row.worktree_path),
    branchName: asOptStr(row.branch_name),
    status: asStr(row.status) as OrchDispatchStatus,
    lastOutputTail: asStr(row.last_output_tail),
    verification: parseVerificationState(row.verification_json),
    telemetry: parseTelemetry(row.telemetry_json),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function mapCheckpoint(row: Record<string, unknown>): OrchCheckpoint {
  return {
    id: asStr(row.id),
    runId: asStr(row.run_id),
    taskId: asStr(row.task_id),
    dispatchId: asStr(row.dispatch_id),
    turnIndex: asNum(row.turn_index),
    label: asStr(row.label),
    worktreePath: asStr(row.worktree_path),
    refName: asStr(row.ref_name),
    commitSha: asStr(row.commit_sha),
    headSha: asStr(row.head_sha),
    fileCount: asNum(row.file_count),
    restoredAt: asOptNum(row.restored_at),
    createdAt: asNum(row.created_at),
  };
}

function mapMessage(row: Record<string, unknown>): OrchMessage {
  return {
    id: asStr(row.id),
    runId: asStr(row.run_id),
    dispatchId: asOptStr(row.dispatch_id),
    fromHandle: asStr(row.from_handle),
    toHandle: asStr(row.to_handle),
    kind: asStr(row.kind) as OrchMessageKind,
    subject: asStr(row.subject),
    body: asStr(row.body),
    read: asNum(row.read) !== 0,
    createdAt: asNum(row.created_at),
  };
}

function mapGate(row: Record<string, unknown>): OrchDecisionGate {
  return {
    id: asStr(row.id),
    runId: asStr(row.run_id),
    taskId: asStr(row.task_id),
    dispatchId: asStr(row.dispatch_id),
    question: asStr(row.question),
    options: parseJsonStringArray(row.options_json),
    status: asStr(row.status) as OrchDecisionGate['status'],
    decision: asOptStr(row.decision),
    createdAt: asNum(row.created_at),
    decidedAt: asOptNum(row.decided_at),
  };
}

function validateDag(tasks: readonly { id: string; deps: readonly string[] }[]): void {
  const ids = new Set(tasks.map((t) => t.id));
  if (ids.size !== tasks.length) throw new Error('Orchestration run contains duplicate task IDs.');
  for (const task of tasks) {
    for (const dep of task.deps) {
      if (!ids.has(dep)) throw new Error(`Task ${task.id} depends on unknown task ${dep}.`);
      if (dep === task.id) throw new Error(`Task ${task.id} cannot depend on itself.`);
    }
  }
  // Kahn's topological sort to reject dependency cycles.
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const task of tasks) {
    inDegree.set(task.id, task.deps.length);
    for (const dep of task.deps) {
      const list = children.get(dep) ?? [];
      list.push(task.id);
      children.set(dep, list);
    }
  }
  const queue = tasks.filter((t) => (inDegree.get(t.id) ?? 0) === 0).map((t) => t.id);
  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    visited += 1;
    for (const next of children.get(current) ?? []) {
      const remaining = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  if (visited !== tasks.length) {
    throw new Error('Orchestration task dependencies contain a cycle.');
  }
}

/**
 * Durable Mac-local orchestration store backed by Node's built-in node:sqlite (zero npm dependencies).
 * Adapted from stablyai/orca's OrchestrationDb (Runs, Tasks DAG, Dispatches, Messages, DecisionGates).
 */
export class OrchestrationDb {
  private readonly db: DatabaseSync;
  private readonly persistent: boolean;

  constructor(dbPath: string) {
    this.persistent = dbPath !== ':memory:';
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        objective TEXT NOT NULL,
        repo_path TEXT,
        status TEXT NOT NULL CHECK (status IN ('active','completed','failed','cancelled')),
        budget_usd REAL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        spec TEXT NOT NULL,
        deps_json TEXT NOT NULL DEFAULT '[]',
        agent_id TEXT NOT NULL,
        model TEXT,
        effort TEXT NOT NULL DEFAULT 'default',
        mode TEXT NOT NULL DEFAULT 'code',
        permission_mode TEXT NOT NULL DEFAULT 'workspace-write',
        worktree_mode TEXT NOT NULL DEFAULT 'none',
        verify_commands_json TEXT,
        max_verify_retries INTEGER,
        status TEXT NOT NULL CHECK (status IN ('pending','ready','dispatched','blocked','completed','failed','cancelled')),
        outcome TEXT,
        summary TEXT,
        evidence TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dispatches (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        pid INTEGER,
        session_id TEXT,
        worktree_path TEXT,
        branch_name TEXT,
        status TEXT NOT NULL CHECK (status IN ('starting','running','waiting_gate','settled','failed','stopped')),
        last_output_tail TEXT NOT NULL DEFAULT '',
        verification_json TEXT,
        telemetry_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        dispatch_id TEXT REFERENCES dispatches(id) ON DELETE SET NULL,
        from_handle TEXT NOT NULL,
        to_handle TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('worker_done','question','answer','steer','decision_gate','escalation','verification')),
        subject TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        read INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS queued_prompts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued','dispatched','cancelled')),
        created_at INTEGER NOT NULL,
        dispatched_at INTEGER,
        sequence INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS decision_gates (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
        question TEXT NOT NULL,
        options_json TEXT NOT NULL DEFAULT '["Approve","Reject"]',
        status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
        decision TEXT,
        created_at INTEGER NOT NULL,
        decided_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
        turn_index INTEGER NOT NULL DEFAULT 0,
        label TEXT NOT NULL DEFAULT '',
        worktree_path TEXT NOT NULL,
        ref_name TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        file_count INTEGER NOT NULL DEFAULT 0,
        restored_at INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS activity_events (
        id TEXT PRIMARY KEY,
        dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        session_id TEXT,
        sequence INTEGER NOT NULL CHECK (sequence > 0),
        kind TEXT NOT NULL CHECK (kind IN ('user_delta','assistant_delta','tool_start','tool_update','tool_finish','permission','verification','checkpoint','status','error','outcome_unknown')),
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(dispatch_id, sequence)
      );

      CREATE TABLE IF NOT EXISTS dispatch_usage (
        id TEXT PRIMARY KEY,
        dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        turn_index INTEGER NOT NULL,
        workspace_path TEXT,
        model TEXT,
        agent_id TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        cached_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        estimated_cost_usd REAL,
        occurred_at INTEGER NOT NULL,
        UNIQUE(dispatch_id, turn_index)
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_run ON tasks(run_id, status);
      CREATE INDEX IF NOT EXISTS idx_dispatches_run ON dispatches(run_id, status);
      CREATE INDEX IF NOT EXISTS idx_messages_run ON messages(run_id, to_handle, read);
      CREATE INDEX IF NOT EXISTS idx_gates_run ON decision_gates(run_id, status);
      CREATE INDEX IF NOT EXISTS idx_checkpoints_run ON checkpoints(run_id, dispatch_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_activity_dispatch_sequence ON activity_events(dispatch_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_activity_run_sequence ON activity_events(run_id, dispatch_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_activity_session ON activity_events(session_id, dispatch_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_dispatch_usage_run ON dispatch_usage(run_id, occurred_at);
      CREATE INDEX IF NOT EXISTS idx_dispatch_usage_workspace ON dispatch_usage(workspace_path, occurred_at);
      CREATE INDEX IF NOT EXISTS idx_dispatch_usage_occurred ON dispatch_usage(occurred_at);
    `);
    const runCols = new Set(
      (this.db.prepare('PRAGMA table_info(runs)').all() as Record<string, unknown>[]).map((c) =>
        asStr(c.name),
      ),
    );
    if (!runCols.has('budget_usd')) {
      this.db.exec('ALTER TABLE runs ADD COLUMN budget_usd REAL');
    }
    const taskCols = new Set(
      (this.db.prepare('PRAGMA table_info(tasks)').all() as Record<string, unknown>[]).map((c) =>
        asStr(c.name),
      ),
    );
    if (!taskCols.has('effort')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN effort TEXT NOT NULL DEFAULT 'default'");
    }
    if (!taskCols.has('mode')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN mode TEXT NOT NULL DEFAULT 'code'");
    }
    if (!taskCols.has('permission_mode')) {
      this.db.exec(
        "ALTER TABLE tasks ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'workspace-write'",
      );
    }
    if (!taskCols.has('verify_commands_json')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN verify_commands_json TEXT');
    }
    if (!taskCols.has('max_verify_retries')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN max_verify_retries INTEGER');
    }
    const dispatchCols = new Set(
      (this.db.prepare('PRAGMA table_info(dispatches)').all() as Record<string, unknown>[]).map(
        (c) => asStr(c.name),
      ),
    );
    if (!dispatchCols.has('verification_json')) {
      this.db.exec('ALTER TABLE dispatches ADD COLUMN verification_json TEXT');
    }
    if (!dispatchCols.has('telemetry_json')) {
      this.db.exec('ALTER TABLE dispatches ADD COLUMN telemetry_json TEXT');
    }
    const queuedPromptCols = new Set(
      (this.db.prepare('PRAGMA table_info(queued_prompts)').all() as Record<string, unknown>[]).map(
        (column) => asStr(column.name),
      ),
    );
    if (!queuedPromptCols.has('sequence')) {
      this.db.exec('ALTER TABLE queued_prompts ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0');
      this.db.exec('UPDATE queued_prompts SET sequence = rowid WHERE sequence = 0');
    }
    // Upgrade legacy `messages` CHECK constraint seamlessly to allow `verification` messages.
    const msgTable = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
      .get() as Record<string, unknown> | undefined;
    if (msgTable && !asStr(msgTable.sql).includes("'verification'")) {
      this.db.exec('PRAGMA foreign_keys = OFF;');
      this.db.exec('BEGIN');
      try {
        this.db.exec(`
          CREATE TABLE messages_v2 (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
            dispatch_id TEXT REFERENCES dispatches(id) ON DELETE SET NULL,
            from_handle TEXT NOT NULL,
            to_handle TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('worker_done','question','answer','steer','decision_gate','escalation','verification')),
            subject TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL,
            read INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
          );
          INSERT INTO messages_v2 SELECT * FROM messages;
          DROP TABLE messages;
          ALTER TABLE messages_v2 RENAME TO messages;
          CREATE INDEX IF NOT EXISTS idx_messages_run ON messages(run_id, to_handle, read);
        `);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON;');
      }
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_recipient_unread ON messages(to_handle, read, created_at);
      CREATE INDEX IF NOT EXISTS idx_messages_dispatch_kind ON messages(dispatch_id, kind);
      CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_updated ON runs(updated_at DESC);
    `);
    if (dbPath !== ':memory:' && existsSync(dbPath)) {
      try {
        chmodSync(dbPath, 0o600);
      } catch {
        /* ignore */
      }
    }
  }

  close(): void {
    if (this.persistent) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        /* Database may already be closed during shutdown races. */
      }
    }
    this.db.close();
  }

  createRun(input: BudgetedCreateRunInput): OrchRunDetail {
    if (input.tasks.length === 0)
      throw new Error('An orchestration run requires at least one task.');
    const budgetUsd = input.budgetUsd ?? null;
    if (budgetUsd !== null && (!Number.isFinite(budgetUsd) || budgetUsd <= 0)) {
      throw new Error('Run budget must be a positive finite USD amount.');
    }
    const now = Date.now();
    const runId = `run_${randomUUID().slice(0, 12)}`;
    const localTasks = input.tasks.map((task, idx) => ({
      localId: task.id?.trim() || `${runId}_t${String(idx + 1)}`,
      title: task.title.trim(),
      spec: task.spec.trim(),
      deps: task.deps ?? [],
      agentId: task.agentId,
      model: task.model?.trim() || null,
      effort: task.effort ?? 'default',
      mode: task.mode ?? 'code',
      permissionMode:
        task.mode === 'plan' || task.mode === 'architect' || task.mode === 'review'
          ? 'read-only'
          : (task.permissionMode ?? 'workspace-write'),
      worktreeMode: task.worktreeMode ?? 'none',
      verifyCommands: task.verifyCommands?.map((c) => c.trim()).filter(Boolean) ?? null,
      maxVerifyRetries:
        typeof task.maxVerifyRetries === 'number' && Number.isInteger(task.maxVerifyRetries)
          ? Math.min(5, Math.max(0, task.maxVerifyRetries))
          : null,
    }));
    const existsStmt = this.db.prepare('SELECT 1 FROM tasks WHERE id = ? LIMIT 1');
    const hasCollision = localTasks.some((t) => existsStmt.get(t.localId) !== undefined);
    const idMap = new Map<string, string>();
    for (const t of localTasks) {
      idMap.set(t.localId, hasCollision ? `${runId}_${t.localId}` : t.localId);
    }
    const normalized = localTasks.map((t) => ({
      id: idMap.get(t.localId) ?? t.localId,
      title: t.title,
      spec: t.spec,
      deps: t.deps.map((dep) => idMap.get(dep) ?? dep),
      agentId: t.agentId,
      model: t.model,
      effort: t.effort,
      mode: t.mode,
      permissionMode: t.permissionMode,
      worktreeMode: t.worktreeMode,
      verifyCommands: t.verifyCommands,
      maxVerifyRetries: t.maxVerifyRetries,
    }));
    validateDag(normalized);

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          'INSERT INTO runs (id, objective, repo_path, status, budget_usd, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          runId,
          input.objective.trim(),
          input.repoPath?.trim() || null,
          'active',
          budgetUsd,
          now,
          now,
        );

      const insertTask = this.db.prepare(
        'INSERT INTO tasks (id, run_id, title, spec, deps_json, agent_id, model, effort, mode, permission_mode, worktree_mode, verify_commands_json, max_verify_retries, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const task of normalized) {
        const status: OrchTaskStatus = task.deps.length === 0 ? 'ready' : 'pending';
        insertTask.run(
          task.id,
          runId,
          task.title,
          task.spec,
          JSON.stringify(task.deps),
          task.agentId,
          task.model,
          task.effort,
          task.mode,
          task.permissionMode,
          task.worktreeMode,
          task.verifyCommands && task.verifyCommands.length > 0
            ? JSON.stringify(task.verifyCommands)
            : null,
          task.maxVerifyRetries,
          status,
          now,
          now,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const detail = this.getRunDetail(runId);
    if (!detail) throw new Error('Failed to read created orchestration run.');
    return detail;
  }

  listRuns(limit = 30): OrchRun[] {
    const rows = this.db
      .prepare('SELECT * FROM runs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map(mapRun);
  }

  getRun(runId: string): BudgetedOrchRun | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as
      Record<string, unknown> | undefined;
    return row ? mapRun(row) : null;
  }

  setRunBudget(runId: string, budgetUsd: number | null): boolean {
    if (budgetUsd !== null && (!Number.isFinite(budgetUsd) || budgetUsd <= 0)) {
      throw new Error('Run budget must be a positive finite USD amount or null.');
    }
    const result = this.db
      .prepare('UPDATE runs SET budget_usd = ?, updated_at = ? WHERE id = ?')
      .run(budgetUsd, Date.now(), runId);
    return Number(result.changes) > 0;
  }

  recordDispatchUsage(input: DispatchUsageInput): boolean {
    const dispatch = this.getDispatch(input.dispatchId);
    if (!dispatch) throw new Error('Cannot record usage for an unknown dispatch.');
    const run = this.getRun(dispatch.runId);
    if (!run) throw new Error('Cannot record usage for an unknown run.');
    for (const [label, value] of [
      ['inputTokens', input.inputTokens],
      ['cachedTokens', input.cachedTokens],
      ['outputTokens', input.outputTokens],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new Error(`${label} must be a non-negative safe integer.`);
      }
    }
    if (
      input.estimatedCostUsd !== null &&
      (!Number.isFinite(input.estimatedCostUsd) || input.estimatedCostUsd < 0)
    ) {
      throw new Error('estimatedCostUsd must be null or a non-negative finite number.');
    }
    const result = this.db
      .prepare(
        `
      INSERT INTO dispatch_usage (
        id, dispatch_id, run_id, turn_index, workspace_path, model, agent_id,
        input_tokens, cached_tokens, output_tokens, estimated_cost_usd, occurred_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(dispatch_id, turn_index) DO NOTHING
    `,
      )
      .run(
        `usage_${randomUUID().slice(0, 12)}`,
        dispatch.id,
        dispatch.runId,
        input.turnIndex,
        run.repoPath ?? dispatch.worktreePath,
        input.model,
        input.agentId,
        input.inputTokens,
        input.cachedTokens,
        input.outputTokens,
        input.estimatedCostUsd,
        input.occurredAt ?? Date.now(),
      );
    return Number(result.changes) > 0;
  }

  getRunCostTotals(runId: string): CostTotals {
    return this.queryCostTotals({ runId });
  }

  getWorkspaceCostTotals(workspacePath: string): CostTotals {
    return this.queryCostTotals({ workspacePath });
  }

  getDailyCostTotals(day: string): CostTotals {
    const rows = this.db
      .prepare(
        `
      SELECT
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd,
        SUM(CASE WHEN estimated_cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced_dispatches
      FROM dispatch_usage
      WHERE date(occurred_at / 1000, 'unixepoch', 'localtime') = ?
    `,
      )
      .get(day) as Record<string, unknown> | undefined;
    return mapCostTotals(rows);
  }

  getCostAnalytics(filter: CostAnalyticsFilter = {}): CostAnalytics {
    const total = this.queryCostTotals(filter);
    const budgetUsd = filter.runId ? (this.getRun(filter.runId)?.budgetUsd ?? null) : null;
    const daily = this.queryCostBreakdown(
      "date(occurred_at / 1000, 'unixepoch', 'localtime')",
      filter,
      'occurred_at DESC',
      30,
    ).map((entry) => ({ ...entry, day: entry.key }));
    const models = this.queryCostBreakdown(
      "COALESCE(model, '(default model)')",
      filter,
      'estimated_cost_usd DESC',
    ).map((entry) => ({ ...entry, model: entry.key }));
    const runs = this.queryCostBreakdown('run_id', filter, 'estimated_cost_usd DESC').map(
      (entry) => ({ ...entry, runId: entry.key }),
    );
    const workspaces = this.queryCostBreakdown(
      "COALESCE(workspace_path, '(no workspace)')",
      filter,
      'estimated_cost_usd DESC',
    ).map((entry) => ({ ...entry, workspacePath: entry.key }));
    return { ...total, budgetUsd, daily, models, runs, workspaces };
  }

  getTask(taskId: string): OrchTask | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as
      Record<string, unknown> | undefined;
    return row ? mapTask(row) : null;
  }

  getRunDetail(runId: string): OrchRunDetail | null {
    const runRow = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as
      Record<string, unknown> | undefined;
    if (!runRow) return null;
    const tasks = (
      this.db
        .prepare('SELECT * FROM tasks WHERE run_id = ? ORDER BY created_at ASC, id ASC')
        .all(runId) as Record<string, unknown>[]
    ).map(mapTask);
    const dispatches = (
      this.db
        .prepare('SELECT * FROM dispatches WHERE run_id = ? ORDER BY created_at ASC')
        .all(runId) as Record<string, unknown>[]
    ).map(mapDispatch);
    const messages = (
      this.db
        .prepare('SELECT * FROM messages WHERE run_id = ? ORDER BY created_at ASC')
        .all(runId) as Record<string, unknown>[]
    ).map(mapMessage);
    const gates = (
      this.db
        .prepare('SELECT * FROM decision_gates WHERE run_id = ? ORDER BY created_at ASC')
        .all(runId) as Record<string, unknown>[]
    ).map(mapGate);
    const checkpoints = (
      this.db
        .prepare('SELECT * FROM checkpoints WHERE run_id = ? ORDER BY created_at ASC')
        .all(runId) as Record<string, unknown>[]
    ).map(mapCheckpoint);
    const queuedPrompts = (
      this.db
        .prepare(
          "SELECT * FROM queued_prompts WHERE run_id = ? AND status = 'queued' ORDER BY sequence ASC",
        )
        .all(runId) as Record<string, unknown>[]
    ).map((row): OrchQueuedPrompt => ({
      id: asStr(row.id),
      dispatchId: asStr(row.dispatch_id),
      text: asStr(row.text),
      createdAt: asNum(row.created_at),
    }));
    return {
      run: mapRun(runRow),
      tasks,
      dispatches,
      messages,
      gates,
      checkpoints,
      queuedPrompts,
      convergence: computeDagConvergence(tasks.map((task) => task.status)),
    };
  }

  listReadyTasks(runId: string): OrchTask[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM tasks WHERE run_id = ? AND status = 'ready' ORDER BY created_at ASC, id ASC",
      )
      .all(runId) as Record<string, unknown>[];
    return rows.map(mapTask);
  }

  getDispatch(dispatchId: string): OrchDispatch | null {
    const row = this.db.prepare('SELECT * FROM dispatches WHERE id = ?').get(dispatchId) as
      Record<string, unknown> | undefined;
    return row ? mapDispatch(row) : null;
  }

  appendActivity(input: OrchActivityEventInput): ActivityAppendResult {
    validateActivityInput(input);
    const dispatch = this.getDispatch(input.dispatchId);
    if (!dispatch) throw new Error('Cannot record activity for an unknown dispatch.');
    const eventId = input.id ?? `act_${randomUUID()}`;
    const sessionId = input.sessionId === undefined ? dispatch.sessionId : input.sessionId;
    const createdAt = input.createdAt ?? Date.now();
    const payloadJson = JSON.stringify(input.payload);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existingRow = this.db
        .prepare('SELECT * FROM activity_events WHERE id = ?')
        .get(eventId) as Record<string, unknown> | undefined;
      if (existingRow) {
        const existing = mapActivityRow(existingRow);
        if (
          existing.dispatchId !== dispatch.id ||
          existing.kind !== input.kind ||
          JSON.stringify(existing.payload) !== payloadJson
        ) {
          throw new Error(`activity_id_conflict: ${eventId}`);
        }
        this.db.exec('COMMIT');
        return { event: existing, inserted: false };
      }
      const sequenceRow = this.db
        .prepare(
          'SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence FROM activity_events WHERE dispatch_id = ?',
        )
        .get(dispatch.id) as Record<string, unknown> | undefined;
      const sequence = asNum(sequenceRow?.next_sequence);
      this.db
        .prepare(
          'INSERT INTO activity_events (id, dispatch_id, run_id, session_id, sequence, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          eventId,
          dispatch.id,
          dispatch.runId,
          sessionId,
          sequence,
          input.kind,
          payloadJson,
          createdAt,
        );
      const insertedRow = this.db
        .prepare('SELECT * FROM activity_events WHERE id = ?')
        .get(eventId) as Record<string, unknown> | undefined;
      if (!insertedRow) throw new Error('Failed to read appended activity event.');
      const event = mapActivityRow(insertedRow);
      this.db.exec('COMMIT');
      return { event, inserted: true };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getActivitySince(dispatchId: string, afterSequence = 0): OrchActivityEvent[] {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) {
      throw new Error('Activity sequence must be a non-negative safe integer.');
    }
    const rows = this.db
      .prepare(
        'SELECT * FROM activity_events WHERE dispatch_id = ? AND sequence > ? ORDER BY sequence ASC',
      )
      .all(dispatchId, afterSequence) as Record<string, unknown>[];
    return rows.map(mapActivityRow);
  }

  listActiveDispatchIds(): ReadonlySet<string> {
    const rows = this.db
      .prepare("SELECT id FROM dispatches WHERE status IN ('starting', 'running', 'waiting_gate')")
      .all() as Record<string, unknown>[];
    return new Set(rows.map((row) => String(row.id)));
  }

  listKnownWorktreePaths(): string[] {
    const rows = this.db
      .prepare('SELECT worktree_path FROM dispatches WHERE worktree_path IS NOT NULL')
      .all() as Record<string, unknown>[];
    return rows.map((row) => asStr(row.worktree_path)).filter(Boolean);
  }

  pruneOldOutputTails(olderThanMs = DEFAULT_TAIL_RETENTION_MS): number {
    const cutoff = Date.now() - olderThanMs;
    const result = this.db
      .prepare(
        "UPDATE dispatches SET last_output_tail = '' WHERE updated_at < ? AND last_output_tail <> '' AND status IN ('settled', 'failed', 'stopped')",
      )
      .run(cutoff);
    return Number(result.changes);
  }

  createDispatch(params: {
    taskId: string;
    runId: string;
    agentId: CliAgentId;
    token: string;
    worktreePath: string | null;
    branchName: string | null;
    sessionId?: string;
  }): OrchDispatch {
    const now = Date.now();
    const id = `disp_${randomUUID().slice(0, 12)}`;
    const tokenHash = hashDispatchToken(params.token);
    this.db.exec('BEGIN');
    try {
      const updated = this.db
        .prepare(
          "UPDATE tasks SET status = 'dispatched', updated_at = ? WHERE id = ? AND run_id = ? AND status = 'ready'",
        )
        .run(now, params.taskId, params.runId);
      if (updated.changes !== 1) {
        throw new Error(`task_not_startable: task ${params.taskId} is not ready.`);
      }
      this.db
        .prepare(
          'INSERT INTO dispatches (id, task_id, run_id, agent_id, token_hash, worktree_path, branch_name, session_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          id,
          params.taskId,
          params.runId,
          params.agentId,
          tokenHash,
          params.worktreePath,
          params.branchName,
          params.sessionId ?? null,
          'starting',
          now,
          now,
        );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const created = this.getDispatch(id);
    if (!created) throw new Error('Failed to create dispatch.');
    return created;
  }

  verifyDispatchToken(dispatchId: string, rawToken: string): OrchDispatch | null {
    const row = this.db.prepare('SELECT * FROM dispatches WHERE id = ?').get(dispatchId) as
      Record<string, unknown> | undefined;
    if (!row) return null;
    const storedHash = asStr(row.token_hash);
    const candidateHash = hashDispatchToken(rawToken);
    const a = Buffer.from(storedHash, 'utf8');
    const b = Buffer.from(candidateHash, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return mapDispatch(row);
  }

  markDispatchRunning(dispatchId: string, pid: number): void {
    this.db
      .prepare("UPDATE dispatches SET status = 'running', pid = ?, updated_at = ? WHERE id = ?")
      .run(pid, Date.now(), dispatchId);
  }

  updateDispatchSession(dispatchId: string, sessionId: string): void {
    this.db
      .prepare('UPDATE dispatches SET session_id = ?, updated_at = ? WHERE id = ?')
      .run(sessionId, Date.now(), dispatchId);
  }

  updateDispatchOutputTail(dispatchId: string, tail: string): void {
    this.db
      .prepare('UPDATE dispatches SET last_output_tail = ?, updated_at = ? WHERE id = ?')
      .run(trimTailAtLineBoundary(tail, MAX_DB_OUTPUT_TAIL), Date.now(), dispatchId);
  }

  updateDispatchVerification(dispatchId: string, state: OrchVerificationState | null): void {
    this.db
      .prepare('UPDATE dispatches SET verification_json = ?, updated_at = ? WHERE id = ?')
      .run(state ? JSON.stringify(state) : null, Date.now(), dispatchId);
  }

  updateDispatchTelemetry(dispatchId: string, telemetry: OrchDispatchTelemetry): void {
    this.db
      .prepare('UPDATE dispatches SET telemetry_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(telemetry), Date.now(), dispatchId);
  }

  getTaskVerifyConfig(taskId: string): { commands: string[]; maxRetries?: number } | null {
    const row = this.db
      .prepare('SELECT verify_commands_json, max_verify_retries FROM tasks WHERE id = ?')
      .get(taskId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const commands = parseJsonStringArray(row.verify_commands_json);
    if (commands.length === 0) return null;
    const maxRetries = asOptNum(row.max_verify_retries);
    return {
      commands,
      ...(maxRetries !== null ? { maxRetries } : {}),
    };
  }

  countSteerMessages(dispatchId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM messages WHERE dispatch_id = ? AND kind = 'steer'")
      .get(dispatchId) as Record<string, unknown> | undefined;
    return asNum(row?.cnt);
  }

  recordCheckpoint(params: {
    id?: string;
    runId: string;
    taskId: string;
    dispatchId: string;
    turnIndex: number;
    label: string;
    worktreePath: string;
    refName: string;
    commitSha: string;
    headSha: string;
    fileCount: number;
  }): OrchCheckpoint {
    const now = Date.now();
    const id = params.id ?? `ckpt_${randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        'INSERT INTO checkpoints (id, run_id, task_id, dispatch_id, turn_index, label, worktree_path, ref_name, commit_sha, head_sha, file_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        params.runId,
        params.taskId,
        params.dispatchId,
        params.turnIndex,
        params.label.slice(0, 180),
        params.worktreePath,
        params.refName,
        params.commitSha,
        params.headSha,
        params.fileCount,
        now,
      );
    const row = this.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    return mapCheckpoint(row);
  }

  getCheckpoint(checkpointId: string): OrchCheckpoint | null {
    const row = this.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(checkpointId) as
      Record<string, unknown> | undefined;
    return row ? mapCheckpoint(row) : null;
  }

  markCheckpointRestored(checkpointId: string): OrchCheckpoint | null {
    const now = Date.now();
    this.db.prepare('UPDATE checkpoints SET restored_at = ? WHERE id = ?').run(now, checkpointId);
    return this.getCheckpoint(checkpointId);
  }

  updateTaskPermission(runId: string, taskId: string, permissionMode: OrchPermissionMode): boolean {
    const res = this.db
      .prepare('UPDATE tasks SET permission_mode = ?, updated_at = ? WHERE id = ? AND run_id = ?')
      .run(permissionMode, Date.now(), taskId, runId);
    return Number(res.changes) > 0;
  }

  updateTaskMode(dispatchId: string, mode: OrchWorkerMode, model?: string): boolean {
    const dispatch = this.getDispatch(dispatchId);
    if (!dispatch) return false;
    const permissionMode =
      mode === 'plan' || mode === 'architect' || mode === 'review'
        ? 'read-only'
        : 'workspace-write';
    const res = this.db
      .prepare(
        'UPDATE tasks SET mode = ?, permission_mode = ?, model = COALESCE(?, model), updated_at = ? WHERE id = ?',
      )
      .run(mode, permissionMode, model?.trim() || null, Date.now(), dispatch.taskId);
    return Number(res.changes) > 0;
  }

  queuePrompt(dispatchId: string, text: string): OrchQueuedPrompt {
    const dispatch = this.getDispatch(dispatchId);
    if (!dispatch) throw new Error('Dispatch not found.');
    const prompt: OrchQueuedPrompt = {
      id: `prompt_${randomUUID().slice(0, 12)}`,
      dispatchId,
      text: text.trim().slice(0, 32_000),
      createdAt: Date.now(),
    };
    if (!prompt.text) throw new Error('Queued prompt cannot be empty.');
    const sequenceRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence FROM queued_prompts WHERE dispatch_id = ?',
      )
      .get(dispatchId) as Record<string, unknown> | undefined;
    this.db
      .prepare(
        'INSERT INTO queued_prompts (id, run_id, dispatch_id, text, status, created_at, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        prompt.id,
        dispatch.runId,
        dispatchId,
        prompt.text,
        'queued',
        prompt.createdAt,
        asNum(sequenceRow?.next_sequence),
      );
    return prompt;
  }

  cancelQueuedPrompt(promptId: string): string | null {
    const row = this.db
      .prepare("SELECT run_id FROM queued_prompts WHERE id = ? AND status = 'queued'")
      .get(promptId) as Record<string, unknown> | undefined;
    if (!row) return null;
    this.db
      .prepare("UPDATE queued_prompts SET status = 'cancelled' WHERE id = ? AND status = 'queued'")
      .run(promptId);
    return asStr(row.run_id);
  }

  takeNextQueuedPrompt(dispatchId: string): OrchQueuedPrompt | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(
          "SELECT * FROM queued_prompts WHERE dispatch_id = ? AND status = 'queued' ORDER BY sequence ASC LIMIT 1",
        )
        .get(dispatchId) as Record<string, unknown> | undefined;
      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }
      this.db
        .prepare("UPDATE queued_prompts SET status = 'dispatched', dispatched_at = ? WHERE id = ?")
        .run(Date.now(), asStr(row.id));
      this.db.exec('COMMIT');
      return {
        id: asStr(row.id),
        dispatchId: asStr(row.dispatch_id),
        text: asStr(row.text),
        createdAt: asNum(row.created_at),
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  rotateDispatchToken(dispatchId: string, rawToken: string): void {
    this.db
      .prepare('UPDATE dispatches SET token_hash = ?, updated_at = ? WHERE id = ?')
      .run(hashDispatchToken(rawToken), Date.now(), dispatchId);
  }

  reopenDispatchForSteer(dispatchId: string): void {
    const now = Date.now();
    const dispatch = this.getDispatch(dispatchId);
    if (!dispatch) return;
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          "UPDATE dispatches SET status = 'running', updated_at = ? WHERE id = ? AND status IN ('settled','failed','stopped')",
        )
        .run(now, dispatchId);
      this.db
        .prepare(
          "UPDATE tasks SET status = 'dispatched', updated_at = ? WHERE id = ? AND status IN ('completed','failed')",
        )
        .run(now, dispatch.taskId);
      this.db
        .prepare(
          "UPDATE runs SET status = 'active', updated_at = ? WHERE id = ? AND status IN ('completed','failed')",
        )
        .run(now, dispatch.runId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  settleDispatch(params: {
    dispatchId: string;
    outcome: 'succeeded' | 'failed';
    summary: string;
    evidence: string;
  }): { runId: string; taskId: string; newlyReady: OrchTask[]; convergence: OrchDagConvergence } {
    const now = Date.now();
    this.db.exec('BEGIN');
    let runId: string;
    let taskId: string;
    try {
      const dispatch = this.getDispatch(params.dispatchId);
      if (!dispatch) throw new Error('dispatch_not_found: unknown dispatch.');
      if (dispatch.status === 'settled' || dispatch.status === 'stopped') {
        throw new Error('consumer_fenced: dispatch is already closed.');
      }
      runId = dispatch.runId;
      taskId = dispatch.taskId;
      const nextTaskStatus: OrchTaskStatus =
        params.outcome === 'succeeded' ? 'completed' : 'failed';
      const cleanSummary = params.summary.trim().slice(0, MAX_SUMMARY_CHARS);
      const cleanEvidence = params.evidence.trim().slice(0, MAX_EVIDENCE_CHARS);
      const messageBody =
        cleanEvidence &&
        !cleanEvidence.startsWith('diff --git') &&
        !cleanSummary.includes(cleanEvidence.slice(0, 80)) &&
        cleanSummary.length < 400
          ? `${cleanSummary}\n\n${cleanEvidence}`.trim().slice(0, MAX_MESSAGE_BODY_CHARS)
          : (cleanSummary || cleanEvidence).slice(0, MAX_MESSAGE_BODY_CHARS);
      this.db
        .prepare("UPDATE dispatches SET status = 'settled', updated_at = ? WHERE id = ?")
        .run(now, dispatch.id);
      this.db
        .prepare(
          'UPDATE tasks SET status = ?, outcome = ?, summary = ?, evidence = ?, updated_at = ? WHERE id = ?',
        )
        .run(nextTaskStatus, params.outcome, cleanSummary, cleanEvidence, now, taskId);
      this.db
        .prepare(
          'INSERT INTO messages (id, run_id, dispatch_id, from_handle, to_handle, kind, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          `msg_${randomUUID().slice(0, 12)}`,
          runId,
          dispatch.id,
          dispatch.id,
          'coordinator',
          'worker_done',
          `Task ${taskId} ${params.outcome}`,
          messageBody,
          now,
        );
      this.promoteReadyTasksLocked(runId, now);
      this.refreshRunStatusLocked(runId, now);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return {
      runId,
      taskId,
      newlyReady: this.listReadyTasks(runId),
      convergence: this.evaluateDagConvergence(runId),
    };
  }

  openDecisionGate(params: {
    dispatchId: string;
    question: string;
    options?: string[];
  }): OrchDecisionGate {
    const now = Date.now();
    const id = `gate_${randomUUID().slice(0, 12)}`;
    const options =
      params.options && params.options.length > 0 ? params.options : ['Approve', 'Reject'];
    this.db.exec('BEGIN');
    try {
      const dispatch = this.getDispatch(params.dispatchId);
      if (!dispatch) throw new Error('dispatch_not_found: unknown dispatch.');
      if (dispatch.status === 'settled' || dispatch.status === 'stopped') {
        throw new Error('consumer_fenced: dispatch is already closed.');
      }
      this.db
        .prepare("UPDATE dispatches SET status = 'waiting_gate', updated_at = ? WHERE id = ?")
        .run(now, dispatch.id);
      this.db
        .prepare("UPDATE tasks SET status = 'blocked', updated_at = ? WHERE id = ?")
        .run(now, dispatch.taskId);
      this.db
        .prepare(
          'INSERT INTO decision_gates (id, run_id, task_id, dispatch_id, question, options_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          id,
          dispatch.runId,
          dispatch.taskId,
          dispatch.id,
          params.question.slice(0, 1_000),
          JSON.stringify(options),
          'pending',
          now,
        );
      this.db
        .prepare(
          'INSERT INTO messages (id, run_id, dispatch_id, from_handle, to_handle, kind, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          `msg_${randomUUID().slice(0, 12)}`,
          dispatch.runId,
          dispatch.id,
          dispatch.id,
          'coordinator',
          'decision_gate',
          'Approval requested',
          params.question.slice(0, 1_000),
          now,
        );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const row = this.db.prepare('SELECT * FROM decision_gates WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    return mapGate(row);
  }

  resolveDecisionGate(
    gateId: string,
    approve: boolean,
    decision?: string,
  ): OrchDecisionGate | null {
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      const row = this.db.prepare('SELECT * FROM decision_gates WHERE id = ?').get(gateId) as
        Record<string, unknown> | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const gate = mapGate(row);
      if (gate.status !== 'pending') {
        this.db.exec('ROLLBACK');
        return gate;
      }
      const nextStatus: OrchDecisionGate['status'] = approve ? 'approved' : 'rejected';
      const note = decision?.trim() || (approve ? 'Approved by owner.' : 'Rejected by owner.');
      this.db
        .prepare('UPDATE decision_gates SET status = ?, decision = ?, decided_at = ? WHERE id = ?')
        .run(nextStatus, note, now, gateId);
      this.db
        .prepare(
          "UPDATE dispatches SET status = 'running', updated_at = ? WHERE id = ? AND status = 'waiting_gate'",
        )
        .run(now, gate.dispatchId);
      this.db
        .prepare(
          "UPDATE tasks SET status = 'dispatched', updated_at = ? WHERE id = ? AND status = 'blocked'",
        )
        .run(now, gate.taskId);
      this.db
        .prepare(
          'INSERT INTO messages (id, run_id, dispatch_id, from_handle, to_handle, kind, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          `msg_${randomUUID().slice(0, 12)}`,
          gate.runId,
          gate.dispatchId,
          'coordinator',
          gate.dispatchId,
          'answer',
          `Gate ${nextStatus}`,
          note,
          now,
        );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const updated = this.db.prepare('SELECT * FROM decision_gates WHERE id = ?').get(gateId) as
      Record<string, unknown> | undefined;
    return updated ? mapGate(updated) : null;
  }

  recordMessage(params: {
    runId: string;
    dispatchId: string | null;
    fromHandle: string;
    toHandle: string;
    kind: OrchMessageKind;
    subject: string;
    body: string;
  }): OrchMessage {
    const now = Date.now();
    const id = `msg_${randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        'INSERT INTO messages (id, run_id, dispatch_id, from_handle, to_handle, kind, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        params.runId,
        params.dispatchId,
        params.fromHandle,
        params.toHandle,
        params.kind,
        params.subject.slice(0, 200),
        params.body.slice(0, MAX_MESSAGE_BODY_CHARS),
        now,
      );
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    return mapMessage(row);
  }

  consumeUnreadMessages(toHandle: string): OrchMessage[] {
    this.db.exec('BEGIN');
    try {
      const rows = this.db
        .prepare('SELECT * FROM messages WHERE to_handle = ? AND read = 0 ORDER BY created_at ASC')
        .all(toHandle) as Record<string, unknown>[];
      const messages = rows.map(mapMessage);
      if (messages.length > 0) {
        this.db
          .prepare('UPDATE messages SET read = 1 WHERE to_handle = ? AND read = 0')
          .run(toHandle);
      }
      this.db.exec('COMMIT');
      return messages;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recordEscalation(dispatchId: string, reason: string): { runId: string; taskId: string } | null {
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      const dispatch = this.getDispatch(dispatchId);
      if (!dispatch || dispatch.status === 'settled' || dispatch.status === 'stopped') {
        this.db.exec('ROLLBACK');
        return null;
      }
      this.db
        .prepare("UPDATE dispatches SET status = 'failed', updated_at = ? WHERE id = ?")
        .run(now, dispatch.id);
      this.db
        .prepare(
          "UPDATE tasks SET status = 'failed', outcome = 'failed', summary = ?, updated_at = ? WHERE id = ?",
        )
        .run(reason.slice(0, 4_000), now, dispatch.taskId);
      this.db
        .prepare(
          'INSERT INTO messages (id, run_id, dispatch_id, from_handle, to_handle, kind, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          `msg_${randomUUID().slice(0, 12)}`,
          dispatch.runId,
          dispatch.id,
          dispatch.id,
          'coordinator',
          'escalation',
          `Worker exited unexpectedly (${dispatch.taskId})`,
          reason.slice(0, 4_000),
          now,
        );
      this.refreshRunStatusLocked(dispatch.runId, now);
      this.db.exec('COMMIT');
      return { runId: dispatch.runId, taskId: dispatch.taskId };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  cancelRun(runId: string): void {
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          "UPDATE runs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'active'",
        )
        .run(now, runId);
      this.db
        .prepare(
          "UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE run_id = ? AND status IN ('pending','ready','dispatched','blocked')",
        )
        .run(now, runId);
      this.db
        .prepare(
          "UPDATE dispatches SET status = 'stopped', updated_at = ? WHERE run_id = ? AND status IN ('starting','running','waiting_gate')",
        )
        .run(now, runId);
      this.db
        .prepare(
          "UPDATE queued_prompts SET status = 'cancelled' WHERE run_id = ? AND status = 'queued'",
        )
        .run(runId);
      this.db
        .prepare(
          "UPDATE decision_gates SET status = 'rejected', decision = 'Run cancelled', decided_at = ? WHERE run_id = ? AND status = 'pending'",
        )
        .run(now, runId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  deleteRun(runId: string): boolean {
    const res = this.db.prepare('DELETE FROM runs WHERE id = ?').run(runId);
    return Number(res.changes) > 0;
  }

  evaluateDagConvergence(runId: string): OrchDagConvergence {
    const rows = this.db.prepare('SELECT status FROM tasks WHERE run_id = ?').all(runId) as Record<
      string,
      unknown
    >[];
    if (rows.length === 0) return 'empty';
    const statuses = rows.map((r) => asStr(r.status) as OrchTaskStatus);
    return computeDagConvergence(statuses);
  }

  private costFilter(filter: CostAnalyticsFilter): {
    where: string;
    params: Array<string | number>;
  } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.runId) {
      clauses.push('run_id = ?');
      params.push(filter.runId);
    }
    if (filter.workspacePath) {
      clauses.push('workspace_path = ?');
      params.push(filter.workspacePath);
    }
    if (filter.since !== undefined) {
      clauses.push('occurred_at >= ?');
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      clauses.push('occurred_at < ?');
      params.push(filter.until);
    }
    return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  private queryCostTotals(filter: CostAnalyticsFilter): CostTotals {
    const { where, params } = this.costFilter(filter);
    const row = this.db
      .prepare(
        `
      SELECT
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd,
        SUM(CASE WHEN estimated_cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced_dispatches
      FROM dispatch_usage ${where}
    `,
      )
      .get(...params) as Record<string, unknown> | undefined;
    return mapCostTotals(row);
  }

  private queryCostBreakdown(
    keyExpression: string,
    filter: CostAnalyticsFilter,
    orderBy: string,
    limit?: number,
  ): CostBreakdown[] {
    const { where, params } = this.costFilter(filter);
    const rows = this.db
      .prepare(
        `
      SELECT ${keyExpression} AS group_key,
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd,
        SUM(CASE WHEN estimated_cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced_dispatches
      FROM dispatch_usage ${where}
      GROUP BY ${keyExpression}
      ORDER BY ${orderBy}
      ${limit === undefined ? '' : 'LIMIT ?'}
    `,
      )
      .all(...(limit === undefined ? params : [...params, limit])) as Record<string, unknown>[];
    return rows.map((row) => ({ key: asStr(row.group_key), ...mapCostTotals(row) }));
  }

  private promoteReadyTasksLocked(runId: string, now: number): void {
    const rows = this.db
      .prepare('SELECT id, deps_json, status FROM tasks WHERE run_id = ?')
      .all(runId) as Record<string, unknown>[];
    const completed = new Set(
      rows.filter((r) => asStr(r.status) === 'completed').map((r) => asStr(r.id)),
    );
    const promote = this.db.prepare(
      "UPDATE tasks SET status = 'ready', updated_at = ? WHERE id = ?",
    );
    for (const row of rows) {
      if (asStr(row.status) !== 'pending') continue;
      const deps = parseJsonStringArray(row.deps_json);
      if (deps.every((dep) => completed.has(dep))) {
        promote.run(now, asStr(row.id));
      }
    }
  }

  private refreshRunStatusLocked(runId: string, now: number): void {
    const rows = this.db.prepare('SELECT status FROM tasks WHERE run_id = ?').all(runId) as Record<
      string,
      unknown
    >[];
    if (rows.length === 0) return;
    const statuses = rows.map((r) => asStr(r.status) as OrchTaskStatus);
    if (statuses.every((s) => s === 'completed' || s === 'failed' || s === 'cancelled')) {
      const next: OrchRunStatus = statuses.some((s) => s === 'failed') ? 'failed' : 'completed';
      this.db
        .prepare("UPDATE runs SET status = ?, updated_at = ? WHERE id = ? AND status = 'active'")
        .run(next, now, runId);
    }
  }
}
