import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { AcpStreamEvent, AcpWorkerRequest } from '../ai/cli/acp.js';
import { terminatePid } from '../ai/cli/process.js';
import { runCliWorker } from '../ai/cli/registry.js';
import { isSeatbeltAvailable } from '../ai/cli/sandbox.js';
import type {
  CliEffortLevel,
  CliPermissionMode,
  CliWorkerResult,
  CliWorkerUsage,
} from '../../../shared/ipc/cli.js';
import {
  captureGitCheckpoint,
  deleteRunCheckpointRefs,
  restoreGitCheckpoint,
} from './checkpoints.js';
import {
  crossedBudgetThreshold,
  estimateCostUsd,
  evaluateBudget,
  loadPricingOverrides,
} from './costPricing.js';
import { OrchestrationDb, type BudgetedCreateRunInput } from './db.js';
import { runLifecycleHooks } from './hooks.js';
import { buildWorkerPreamble, isReadOnlyWorkerMode } from './preamble.js';
import { gitStatusDetailed } from './gitOps.js';
import {
  extractReferencedPaths,
  listWorkspaceRulesAndSkills,
  matchWorkspaceRules,
  resolveSlashSkill,
} from './rulesAndSkills.js';
import { applyWorkspaceRecipe, loadWorkspaceRecipe } from './recipes.js';
import { syncCompletedSpecTasks } from './specs.js';
import { OrchSocketServer } from './socketServer.js';
import {
  buildCompactedHandoffBrief,
  detectWorkspaceInstructionFiles,
  estimateContextLimitTokens,
} from './telemetry.js';
import {
  buildVerificationRetryPrompt,
  buildVerifyConfigFromCommands,
  formatVerificationSummary,
  hasWorkspaceChanges,
  loadWorkspaceVerifyConfig,
  runVerificationSuite,
} from './verifier.js';
import type {
  OrchActivityEvent,
  OrchActivityEventInput,
  OrchAdoptBranchResult,
  OrchCheckpoint,
  OrchCheckpointRestoreResult,
  OrchDispatch,
  OrchDispatchTelemetry,
  OrchEvent,
  OrchFileDiagnostic,
  OrchForkInput,
  OrchHandoffInput,
  OrchHookTrace,
  OrchPermissionMode,
  OrchRun,
  OrchRunDetail,
  OrchTask,
  OrchVerificationState,
} from '../../../shared/ipc/orchestration.js';
import {
  createTaskWorktree,
  isGitRepo,
  readWorktreeDiff,
  removeTaskWorktree,
  summarizeWorktreeDiff,
} from './worktree.js';

const runFile = promisify(execFile);
const MAX_CONCURRENT_WORKERS = 4;
const MAX_LIVE_OUTPUT_TAIL = 120_000;
const BUDGET_GATE_PREFIX = 'Run budget exhausted:';

function resolveWorktreeParentRepo(worktreePath: string): string | null {
  try {
    const dotGit = join(worktreePath, '.git');
    if (!statSync(dotGit).isFile()) return null;
    const raw = readFileSync(dotGit, 'utf8');
    const match = /^gitdir:\s*(.+)$/m.exec(raw);
    if (!match?.[1]) return null;
    const gitDir = resolve(worktreePath, match[1].trim());
    const worktreesDir = dirname(gitDir);
    if (basename(worktreesDir) === 'worktrees') {
      const dotGitDir = dirname(worktreesDir);
      if (basename(dotGitDir) === '.git') {
        return dirname(dotGitDir);
      }
    }
  } catch {
    /* Not a linked git worktree or unreadable. */
  }
  return null;
}

function trimLiveTail(raw: string): string {
  if (raw.length <= MAX_LIVE_OUTPUT_TAIL) return raw;
  const sliced = raw.slice(-MAX_LIVE_OUTPUT_TAIL);
  const firstNl = sliced.indexOf('\n');
  return firstNl !== -1 && firstNl < sliced.length - 1 ? sliced.slice(firstNl + 1) : sliced;
}

class TailCoalescer {
  private outputTail = '';
  private pendingChunks: string[] = [];
  private dirtyIpc = false;
  private dirtyDb = false;
  private ipcTimer: ReturnType<typeof setTimeout> | null = null;
  private dbTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly emit: (tail: string) => void;
  private readonly writeDb: (tail: string) => void;

  constructor(emit: (tail: string) => void, writeDb: (tail: string) => void) {
    this.emit = emit;
    this.writeDb = writeDb;
  }

  get tail(): string {
    return trimLiveTail(`${this.outputTail}${this.pendingChunks.join('')}`);
  }

  append(chunk: string): void {
    if (!chunk) return;
    this.pendingChunks.push(chunk);
    this.dirtyIpc = true;
    this.dirtyDb = true;
    this.ipcTimer ??= setTimeout(() => {
      this.ipcTimer = null;
      const tail = this.fold();
      if (this.dirtyIpc) {
        this.dirtyIpc = false;
        this.emit(tail);
      }
    }, 65);
    this.ipcTimer.unref();
    this.dbTimer ??= setTimeout(() => {
      this.dbTimer = null;
      const tail = this.fold();
      if (this.dirtyDb) {
        this.dirtyDb = false;
        this.writeDb(tail);
      }
    }, 1_500);
    this.dbTimer.unref();
  }

  flushNow(): void {
    if (this.ipcTimer) clearTimeout(this.ipcTimer);
    if (this.dbTimer) clearTimeout(this.dbTimer);
    this.ipcTimer = null;
    this.dbTimer = null;
    const tail = this.fold();
    if (this.dirtyIpc) {
      this.dirtyIpc = false;
      this.emit(tail);
    }
    if (this.dirtyDb) {
      this.dirtyDb = false;
      this.writeDb(tail);
    }
  }

  private fold(): string {
    if (this.pendingChunks.length > 0) {
      this.outputTail = trimLiveTail(`${this.outputTail}${this.pendingChunks.join('')}`);
      this.pendingChunks = [];
    }
    return this.outputTail;
  }
}

export interface CoordinatorConfig {
  dbPath: string;
  worktreesRoot: string;
  cliScriptPath: string;
  shimDir: string;
  visualsRoot?: string;
  pricingPath?: string;
  runWorker?: (request: AcpWorkerRequest) => Promise<CliWorkerResult>;
  onEvent?: (event: OrchEvent) => void;
  resolveCliAccountEnv?: (
    agentId: 'claude' | 'gemini' | 'codex' | 'antigravity',
  ) => Promise<{ accountId: string | null; env: Record<string, string>; unsetEnv?: string[] }>;
  onCliAccountTurn?: (params: {
    accountId: string;
    agentId: 'claude' | 'gemini' | 'codex';
    model: string;
    usage?: CliWorkerUsage;
    rateLimitedMessage?: string;
  }) => void;
  onBrowserCommand?: (op: 'screenshot' | 'eval', expr?: string) => Promise<Record<string, unknown>>;
  diagnoseModifiedTsFiles?: (
    workspacePath: string,
    relPaths: readonly string[],
  ) => Promise<OrchFileDiagnostic[]>;
  closeWorkspaceDiagnostics?: (workspacePath: string) => void;
}

interface ActiveWorker {
  runId: string;
  dispatchId: string;
  abort: AbortController;
  token: string;
  cwd: string;
  recordOutcomeUnknown?: () => void;
}

export class OrchestrationCoordinator {
  readonly db: OrchestrationDb;
  readonly socketServer: OrchSocketServer;
  private readonly config: CoordinatorConfig;
  private readonly runWorkerFn: (request: AcpWorkerRequest) => Promise<CliWorkerResult>;
  private readonly active = new Map<string, ActiveWorker>();
  private readonly startingTasks = new Set<string>();
  private readonly tokensByDispatch = new Map<string, string>();
  private readonly cwdsByDispatch = new Map<string, string>();
  private readonly recipeByDispatch = new Map<string, string>();
  private readonly initialSessionByTask = new Map<string, string>();
  private readonly transportByRunId = new Map<string, 'cli' | 'acp'>();
  private started = false;
  private closed = false;
  private shimBinDir = '';

  constructor(config: CoordinatorConfig) {
    this.config = config;
    this.runWorkerFn = config.runWorker ?? runCliWorker;
    this.db = new OrchestrationDb(config.dbPath);
    this.socketServer = new OrchSocketServer(this.db, {
      ...(config.onBrowserCommand ? { onBrowserCommand: config.onBrowserCommand } : {}),
      onWorkerDone: (runId, dispatchId) => {
        this.recordDispatchStatus(dispatchId);
        this.syncSpecCompletion(runId);
        this.emit({ kind: 'run-updated', runId });
        void this.pumpReadyTasks(runId);
      },
      onWorkerQuestion: (runId) => {
        this.emit({ kind: 'run-updated', runId });
      },
      onDecisionGate: (runId, gateId) => {
        const detail = this.db.getRunDetail(runId);
        const gate = detail?.gates.find((g) => g.id === gateId);
        if (gate) this.recordDispatchStatus(gate.dispatchId);
        this.emit({ kind: 'gate-opened', runId, gateId });
        this.emit({ kind: 'run-updated', runId });
        const disp = gate ? detail?.dispatches.find((d) => d.id === gate.dispatchId) : undefined;
        const cwd = disp?.worktreePath ?? detail?.run.repoPath;
        if (cwd && disp) {
          void runLifecycleHooks({
            event: 'OnGateOpened',
            cwd,
            repoRoot: detail?.run.repoPath ?? null,
            env: {
              BRAIN_RUN_ID: runId,
              BRAIN_TASK_ID: disp.taskId,
              BRAIN_DISPATCH_ID: disp.id,
              BRAIN_AGENT_ID: disp.agentId,
              BRAIN_WORKSPACE_PATH: cwd,
            },
          });
        }
      },
    });
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.prepareCliShim();
    await this.socketServer.start();
    this.started = true;
  }

  close(): void {
    this.closed = true;
    for (const worker of this.active.values()) {
      worker.abort.abort();
      worker.recordOutcomeUnknown?.();
    }
    for (const dispatchId of this.db.listActiveDispatchIds()) {
      const pid = this.db.getDispatch(dispatchId)?.pid;
      if (pid) terminatePid(pid);
    }
    this.active.clear();
    this.startingTasks.clear();
    this.tokensByDispatch.clear();
    this.cwdsByDispatch.clear();
    this.recipeByDispatch.clear();
    this.initialSessionByTask.clear();
    this.transportByRunId.clear();
    this.socketServer.close();
    this.db.close();
    this.started = false;
  }

  async createRun(input: BudgetedCreateRunInput): Promise<OrchRunDetail> {
    await this.start();
    const detail = this.db.createRun(input);
    if (input.transport) this.transportByRunId.set(detail.run.id, input.transport);
    input.tasks.forEach((task, index) => {
      const taskId = detail.tasks[index]?.id;
      if (taskId && task.resumeSessionId)
        this.initialSessionByTask.set(taskId, task.resumeSessionId);
    });
    this.emit({ kind: 'run-updated', runId: detail.run.id });
    void this.pumpReadyTasks(detail.run.id);
    return this.db.getRunDetail(detail.run.id) ?? detail;
  }

  listRuns(): OrchRun[] {
    return this.db.listRuns();
  }

  getRun(runId: string): OrchRunDetail | null {
    return this.db.getRunDetail(runId);
  }

  private recordActivity(input: OrchActivityEventInput): OrchActivityEvent {
    const result = this.db.appendActivity(input);
    if (result.inserted) this.emit({ kind: 'activity-event', event: result.event });
    return result.event;
  }

  private recordDispatchStatus(dispatchId: string): void {
    const dispatch = this.db.getDispatch(dispatchId);
    if (!dispatch) return;
    const task = this.db.getTask(dispatch.taskId);
    this.recordActivity({
      id: `status:${dispatch.id}:${dispatch.status}:${String(dispatch.updatedAt)}`,
      dispatchId: dispatch.id,
      kind: 'status',
      payload: {
        status: dispatch.status,
        outcome: task?.outcome ?? null,
        detail: task?.summary ?? null,
      },
    });
  }

  private createDispatch(params: Parameters<OrchestrationDb['createDispatch']>[0]): OrchDispatch {
    const dispatch = this.db.createDispatch(params);
    this.recordDispatchStatus(dispatch.id);
    return dispatch;
  }

  private settleDispatch(
    params: Parameters<OrchestrationDb['settleDispatch']>[0],
  ): ReturnType<OrchestrationDb['settleDispatch']> {
    const result = this.db.settleDispatch(params);
    this.recordDispatchStatus(params.dispatchId);
    return result;
  }

  private escalateDispatch(dispatchId: string, reason: string): void {
    this.recordActivity({
      id: `error:${dispatchId}:${String(Date.now())}:${randomUUID().slice(0, 8)}`,
      dispatchId,
      kind: 'error',
      payload: { message: reason, turnId: null },
    });
    if (this.db.recordEscalation(dispatchId, reason)) this.recordDispatchStatus(dispatchId);
  }

  private openDecisionGate(
    params: Parameters<OrchestrationDb['openDecisionGate']>[0],
  ): ReturnType<OrchestrationDb['openDecisionGate']> {
    const gate = this.db.openDecisionGate(params);
    this.recordDispatchStatus(gate.dispatchId);
    return gate;
  }

  private recordVerification(dispatchId: string, state: OrchVerificationState | null): void {
    this.db.updateDispatchVerification(dispatchId, state);
    if (state) {
      this.recordActivity({
        id: `verification:${dispatchId}:${String(state.attempt)}:${state.status}:${String(state.updatedAt)}`,
        dispatchId,
        kind: 'verification',
        payload: { state },
      });
    }
  }

  private recordCheckpoint(
    params: Parameters<OrchestrationDb['recordCheckpoint']>[0],
  ): OrchCheckpoint {
    const checkpoint = this.db.recordCheckpoint(params);
    this.recordActivity({
      id: `checkpoint:${checkpoint.id}:created`,
      dispatchId: checkpoint.dispatchId,
      kind: 'checkpoint',
      payload: {
        checkpointId: checkpoint.id,
        action: 'created',
        turnIndex: checkpoint.turnIndex,
        label: checkpoint.label,
        commitSha: checkpoint.commitSha,
      },
    });
    return checkpoint;
  }

  resolveGate(gateId: string, approve: boolean, decision?: string): OrchRunDetail | null {
    const gate = this.db.resolveDecisionGate(gateId, approve, decision);
    if (!gate) return null;
    this.recordActivity({
      id: `permission:${gate.id}:${gate.status}`,
      dispatchId: gate.dispatchId,
      kind: 'permission',
      payload: {
        toolCallId: gate.id,
        title: gate.question,
        toolKind: 'decision_gate',
        outcome: gate.status === 'approved' ? 'approved' : 'rejected',
        optionId: gate.decision,
        turnId: `gate:${gate.id}`,
      },
    });
    if (gate.question.startsWith(BUDGET_GATE_PREFIX)) {
      if (!approve) {
        this.cancelRun(gate.runId);
        return this.db.getRunDetail(gate.runId);
      }
      const run = this.db.getRun(gate.runId);
      if (!run) return null;
      const spentUsd = this.db.getRunCostTotals(run.id).estimatedCostUsd;
      const requestedBudget = decision?.trim() ? Number(decision) : Number.NaN;
      const currentBudget = run.budgetUsd ?? spentUsd;
      const nextBudget =
        Number.isFinite(requestedBudget) && requestedBudget > spentUsd
          ? requestedBudget
          : Math.max(currentBudget * 2, spentUsd + Math.max(currentBudget * 0.25, 0.01));
      this.db.setRunBudget(run.id, nextBudget);
    }
    this.recordDispatchStatus(gate.dispatchId);
    this.emit({ kind: 'run-updated', runId: gate.runId });
    const dispatch = this.db.getDispatch(gate.dispatchId);
    if (dispatch && !this.active.has(dispatch.id)) {
      const task = this.db.getRunDetail(gate.runId)?.tasks.find((t) => t.id === dispatch.taskId);
      const prompt = [
        `Decision gate ${gate.id} was ${gate.status.toUpperCase()} by the owner.`,
        `Owner decision: ${gate.decision ?? (approve ? 'Approved' : 'Rejected')}`,
        approve
          ? 'Continue your task and call `brain-orch done` when finished.'
          : 'Do not perform the rejected action. Adjust or report blocked via `brain-orch done`.',
      ].join('\n');
      void this.ensureStartedAndLaunch(
        dispatch,
        prompt,
        task?.model ?? undefined,
        task?.effort,
        task?.permissionMode,
      );
    }
    return this.db.getRunDetail(gate.runId);
  }

  updateTaskPermission(
    runId: string,
    taskId: string,
    permissionMode: OrchPermissionMode,
  ): OrchRunDetail | null {
    const task = this.db.getTask(taskId);
    if (!task || task.runId !== runId) return null;
    const effectivePermission = isReadOnlyWorkerMode(task.mode) ? 'read-only' : permissionMode;
    const updated = this.db.updateTaskPermission(runId, taskId, effectivePermission);
    if (updated) this.emit({ kind: 'run-updated', runId });
    return this.db.getRunDetail(runId);
  }

  steerDispatch(dispatchId: string, message: string): OrchRunDetail | null {
    const dispatch = this.db.getDispatch(dispatchId);
    if (!dispatch) return null;
    const trimmed = message.trim();
    if (!trimmed) throw new Error('Steering message cannot be empty.');
    this.db.recordMessage({
      runId: dispatch.runId,
      dispatchId: dispatch.id,
      fromHandle: 'coordinator',
      toHandle: dispatch.id,
      kind: 'steer',
      subject: 'Coordinator follow-up',
      body: trimmed,
    });
    const isSettled =
      dispatch.status === 'settled' ||
      dispatch.status === 'failed' ||
      dispatch.status === 'stopped';
    if (isSettled) {
      if (this.active.has(dispatch.id)) {
        this.active.get(dispatch.id)?.abort.abort();
        this.active.delete(dispatch.id);
      }
      this.db.reopenDispatchForSteer(dispatch.id);
      this.recordDispatchStatus(dispatch.id);
      const fresh = this.db.getDispatch(dispatch.id) ?? dispatch;
      const runDetail = this.db.getRunDetail(dispatch.runId);
      const task = runDetail?.tasks.find((t) => t.id === dispatch.taskId);
      const isMultiTask = (runDetail?.tasks.length ?? 1) > 1;
      const steerPrompt = isMultiTask
        ? `Follow-up from coordinator:\n${trimmed}\n\nReport via \`brain-orch done\` when complete.`
        : trimmed;
      const turnIndex = this.db.countSteerMessages(dispatch.id);
      void this.ensureStartedAndLaunch(
        fresh,
        steerPrompt,
        task?.model ?? undefined,
        task?.effort,
        task?.permissionMode,
        { turnIndex, checkpointLabel: trimmed.slice(0, 120) },
      );
    }
    this.emit({ kind: 'run-updated', runId: dispatch.runId });
    return this.db.getRunDetail(dispatch.runId);
  }

  queueDispatchPrompt(dispatchId: string, message: string): OrchRunDetail | null {
    this.db.queuePrompt(dispatchId, message);
    const dispatch = this.db.getDispatch(dispatchId);
    if (!dispatch) return null;
    const runId = dispatch.runId;
    const settled =
      dispatch.status === 'settled' ||
      dispatch.status === 'failed' ||
      dispatch.status === 'stopped';
    if (settled && !this.active.has(dispatchId)) {
      const next = this.db.takeNextQueuedPrompt(dispatchId);
      if (next) this.steerDispatch(dispatchId, next.text);
    }
    this.emit({ kind: 'run-updated', runId });
    return this.db.getRunDetail(runId);
  }

  cancelQueuedPrompt(promptId: string): OrchRunDetail | null {
    const runId = this.db.cancelQueuedPrompt(promptId);
    if (!runId) return null;
    this.emit({ kind: 'run-updated', runId });
    return this.db.getRunDetail(runId);
  }

  approveTaskPlan(dispatchId: string, model?: string): OrchRunDetail | null {
    const dispatch = this.db.getDispatch(dispatchId);
    const task = dispatch ? this.db.getTask(dispatch.taskId) : null;
    if (!dispatch || !task || task.mode !== 'plan')
      throw new Error('Only a settled plan task can be approved.');
    if (dispatch.status !== 'settled' || task.outcome !== 'succeeded') {
      throw new Error('The plan must finish successfully before it can be executed.');
    }
    this.db.updateTaskMode(dispatchId, 'code', model);
    return this.steerDispatch(
      dispatchId,
      'The owner approved this plan. Execute it now in coder mode using workspace-write permissions. Follow the approved plan above, make the required changes, and run the planned verification checks.',
    );
  }

  private drainNextQueuedPrompt(dispatchId: string): boolean {
    const next = this.db.takeNextQueuedPrompt(dispatchId);
    if (!next) return false;
    this.steerDispatch(dispatchId, next.text);
    return true;
  }

  async handoffDispatch(input: OrchHandoffInput): Promise<OrchRunDetail> {
    await this.start();
    const dispatch = this.db.getDispatch(input.dispatchId);
    if (!dispatch) throw new Error('Dispatch not found.');
    const sourceRun = this.db.getRunDetail(dispatch.runId);
    if (!sourceRun) throw new Error('Source run not found.');
    const sourceTask = sourceRun.tasks.find((t) => t.id === dispatch.taskId);
    if (!sourceTask) throw new Error('Source task not found.');

    const workspace = dispatch.worktreePath ?? sourceRun.run.repoPath;
    const diffSummary = workspace ? await summarizeWorktreeDiff(workspace) : '';
    const brief = buildCompactedHandoffBrief({
      objective: sourceRun.run.objective,
      originalSpec: sourceTask.spec,
      sourceAgent: dispatch.agentId,
      messages: sourceRun.messages.filter((m) => m.dispatchId === dispatch.id),
      lastSummary: sourceTask.summary,
      diffSummary,
      verification: dispatch.verification,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    });

    const isSameAgent = input.targetAgentId === dispatch.agentId;
    const objectivePrefix = isSameAgent ? '[Compacted] ' : `[Handoff → ${input.targetAgentId}] `;
    const objective = `${objectivePrefix}${sourceRun.run.objective}`.slice(0, 180);

    return this.createRun({
      objective,
      ...(workspace ? { repoPath: workspace } : {}),
      tasks: [
        {
          title: sourceTask.title,
          spec: brief,
          agentId: input.targetAgentId,
          ...(input.targetModel?.trim() ? { model: input.targetModel.trim() } : {}),
          effort: sourceTask.effort,
          permissionMode: sourceTask.permissionMode,
          worktreeMode: workspace ? 'current' : 'none',
        },
      ],
    });
  }

  /**
   * Forks an existing session (optionally from a specific checkpoint) into a fresh sibling branch/worktree
   * so you can explore an alternative implementation without mutating the original conversation or branch.
   */
  async forkDispatch(input: OrchForkInput): Promise<OrchRunDetail> {
    await this.start();
    const dispatch = this.db.getDispatch(input.dispatchId);
    if (!dispatch) throw new Error('Dispatch not found.');
    const sourceRun = this.db.getRunDetail(dispatch.runId);
    if (!sourceRun) throw new Error('Source run not found.');
    const sourceTask = sourceRun.tasks.find((t) => t.id === dispatch.taskId);
    if (!sourceTask) throw new Error('Source task not found.');

    const sourceWorkspace = dispatch.worktreePath ?? sourceRun.run.repoPath;
    const baseRepo = sourceRun.run.repoPath ?? dispatch.worktreePath;
    const targetAgent = input.targetAgentId ?? dispatch.agentId;

    let forkWorkspace = sourceWorkspace;
    if (input.newWorktree !== false && baseRepo && (await isGitRepo(baseRepo))) {
      // Determine exact snapshot commit to transplant into the forked worktree.
      let snapshotSha: string | null = null;
      if (input.checkpointId) {
        const cp = this.db.getCheckpoint(input.checkpointId);
        if (!cp) throw new Error('Fork checkpoint not found.');
        snapshotSha = cp.commitSha;
      } else if (sourceWorkspace && (await isGitRepo(sourceWorkspace))) {
        const captured = await captureGitCheckpoint({
          cwd: sourceWorkspace,
          runId: sourceRun.run.id,
          checkpointId: `forksrc_${randomUUID().slice(0, 8)}`,
          label: 'Fork source snapshot',
        });
        snapshotSha = captured?.commitSha ?? null;
      }

      const forkRunTag = `fork_${randomUUID().slice(0, 8)}`;
      const wt = await createTaskWorktree({
        repoPath: baseRepo,
        worktreesRoot: this.config.worktreesRoot,
        runId: forkRunTag,
        taskId: 'fork',
        title: `${sourceTask.title}-fork`,
      });
      await applyWorkspaceRecipe({ repoRoot: baseRepo, worktreePath: wt.worktreePath });
      if (snapshotSha) {
        await restoreGitCheckpoint({ cwd: wt.worktreePath, commitSha: snapshotSha });
      }
      forkWorkspace = wt.worktreePath;
    }

    const diffSummary = forkWorkspace ? await summarizeWorktreeDiff(forkWorkspace) : '';
    const brief = buildCompactedHandoffBrief({
      objective: sourceRun.run.objective,
      originalSpec: sourceTask.spec,
      sourceAgent: dispatch.agentId,
      messages: sourceRun.messages.filter((m) => m.dispatchId === dispatch.id),
      lastSummary: sourceTask.summary,
      diffSummary,
      verification: dispatch.verification,
      note:
        input.note?.trim() ||
        'This is an isolated forked branch exploring an alternative direction from the parent session.',
    });

    return this.createRun({
      objective: `[Fork] ${sourceRun.run.objective}`.slice(0, 180),
      ...(forkWorkspace ? { repoPath: forkWorkspace } : {}),
      tasks: [
        {
          title: `${sourceTask.title} (fork)`,
          spec: brief,
          agentId: targetAgent,
          ...(sourceTask.model ? { model: sourceTask.model } : {}),
          effort: sourceTask.effort,
          permissionMode: sourceTask.permissionMode,
          worktreeMode: forkWorkspace ? 'current' : 'none',
        },
      ],
    });
  }

  /**
   * Adopts a winning race candidate's isolated worktree changes safely onto the main repository,
   * automatically recording a reversible pre-adopt safety backup checkpoint first.
   */
  async adoptWorktreeBranch(dispatchId: string): Promise<OrchAdoptBranchResult> {
    const dispatch = this.db.getDispatch(dispatchId);
    if (!dispatch) throw new Error('Winning dispatch not found.');
    const detail = this.db.getRunDetail(dispatch.runId);
    if (!detail?.run.repoPath) throw new Error('Run has no target repository to adopt into.');
    if (!dispatch.worktreePath) {
      throw new Error(
        'This candidate ran directly in the shared folder — changes are already in the workspace.',
      );
    }

    const sourceWt = resolve(dispatch.worktreePath);
    const targetRepo = resolve(detail.run.repoPath);
    if (sourceWt === targetRepo) {
      throw new Error('Candidate worktree is already the target repository.');
    }
    if (!(await isGitRepo(sourceWt)) || !(await isGitRepo(targetRepo))) {
      throw new Error('Adopting a race winner requires a Git repository.');
    }

    // 1. Capture a pre-adopt safety backup checkpoint on targetRepo so adoption is 100% undoable.
    const backupId = `ckpt_${randomUUID().slice(0, 12)}`;
    const capturedBackup = await captureGitCheckpoint({
      cwd: targetRepo,
      runId: dispatch.runId,
      checkpointId: backupId,
      label: `Before adopting winner ${dispatch.agentId} (${dispatch.branchName ?? dispatch.id})`,
    });
    let backupCheckpoint: OrchCheckpoint | null = null;
    if (capturedBackup) {
      backupCheckpoint = this.recordCheckpoint({
        id: backupId,
        runId: dispatch.runId,
        taskId: dispatch.taskId,
        dispatchId: dispatch.id,
        turnIndex: -1,
        label: `Pre-adopt backup (${dispatch.agentId})`,
        ...capturedBackup,
      });
    }

    // 2. Capture exact tree of the winning worktree (shares .git/objects with targetRepo!) and apply to targetRepo.
    const winnerSnap = await captureGitCheckpoint({
      cwd: sourceWt,
      runId: dispatch.runId,
      checkpointId: `adopt_${randomUUID().slice(0, 8)}`,
      label: `Adopted winner ${dispatch.agentId}`,
    });
    if (!winnerSnap) throw new Error('Could not snapshot winning worktree.');

    const { removedUntracked } = await restoreGitCheckpoint({
      cwd: targetRepo,
      commitSha: winnerSnap.commitSha,
    });

    this.emit({ kind: 'workspace-changed', workspacePath: targetRepo });
    this.emit({ kind: 'run-updated', runId: dispatch.runId });

    return {
      sourceDispatchId: dispatch.id,
      targetRepoPath: targetRepo,
      backupCheckpoint,
      removedUntracked,
    };
  }

  async restoreCheckpoint(checkpointId: string): Promise<OrchCheckpointRestoreResult> {
    const checkpoint = this.db.getCheckpoint(checkpointId);
    if (!checkpoint) throw new Error('Checkpoint not found.');

    const targetDir = resolve(checkpoint.worktreePath);
    for (const [activeDispatchId, worker] of this.active) {
      if (activeDispatchId === checkpoint.dispatchId || resolve(worker.cwd) === targetDir) {
        worker.abort.abort();
        worker.recordOutcomeUnknown?.();
        const row = this.db.getDispatch(activeDispatchId);
        if (row?.pid) terminatePid(row.pid);
        this.active.delete(activeDispatchId);
      }
    }

    // Capture a pre-restore safety backup snapshot so even a restore is reversible.
    const backupId = `ckpt_${randomUUID().slice(0, 12)}`;
    const capturedBackup = await captureGitCheckpoint({
      cwd: targetDir,
      runId: checkpoint.runId,
      checkpointId: backupId,
      label: `Before restoring "${checkpoint.label || `turn ${String(checkpoint.turnIndex + 1)}`}"`,
    });
    let backupCheckpoint: OrchCheckpoint | null = null;
    if (capturedBackup) {
      backupCheckpoint = this.recordCheckpoint({
        id: backupId,
        runId: checkpoint.runId,
        taskId: checkpoint.taskId,
        dispatchId: checkpoint.dispatchId,
        turnIndex: -1,
        label: `Safety backup before restoring turn ${String(checkpoint.turnIndex + 1)}`,
        ...capturedBackup,
      });
    }

    const { removedUntracked } = await restoreGitCheckpoint({
      cwd: targetDir,
      commitSha: checkpoint.commitSha,
    });
    const updatedCheckpoint = this.db.markCheckpointRestored(checkpoint.id) ?? checkpoint;
    this.recordActivity({
      id: `checkpoint:${checkpoint.id}:restored:${String(updatedCheckpoint.restoredAt ?? Date.now())}`,
      dispatchId: checkpoint.dispatchId,
      kind: 'checkpoint',
      payload: {
        checkpointId: checkpoint.id,
        action: 'restored',
        turnIndex: checkpoint.turnIndex,
        label: checkpoint.label,
        commitSha: checkpoint.commitSha,
      },
    });
    const detail = this.db.getRunDetail(checkpoint.runId);
    if (!detail) throw new Error('Run no longer exists.');
    this.emit({ kind: 'workspace-changed', workspacePath: targetDir });
    this.emit({ kind: 'run-updated', runId: checkpoint.runId });
    return {
      checkpoint: updatedCheckpoint,
      backupCheckpoint,
      removedUntracked,
      detail,
    };
  }

  private async ensureStartedAndLaunch(
    dispatch: OrchDispatch,
    prompt: string,
    model?: string,
    effort?: CliEffortLevel,
    permissionMode?: CliPermissionMode,
    options?: {
      skipCheckpoint?: boolean;
      turnIndex?: number;
      checkpointLabel?: string;
      verifyAttempt?: number;
      matchedInstructionFiles?: readonly string[];
    },
  ): Promise<void> {
    await this.start();
    if (this.isClosed()) return;
    this.launchDispatchTurn(dispatch, prompt, model, effort, permissionMode, options);
  }

  cancelRun(runId: string): OrchRunDetail | null {
    const previous = this.db.getRunDetail(runId);
    const recordedInterruptions = new Set<string>();
    for (const [dispatchId, worker] of this.active) {
      if (worker.runId !== runId) continue;
      if (worker.recordOutcomeUnknown) recordedInterruptions.add(dispatchId);
      worker.abort.abort();
      worker.recordOutcomeUnknown?.();
      const row = this.db.getDispatch(dispatchId);
      if (row?.pid) terminatePid(row.pid);
      this.active.delete(dispatchId);
    }
    this.db.cancelRun(runId);
    for (const dispatch of previous?.dispatches ?? []) {
      if (
        dispatch.status !== 'starting' &&
        dispatch.status !== 'running' &&
        dispatch.status !== 'waiting_gate'
      ) {
        continue;
      }
      if (!recordedInterruptions.has(dispatch.id)) {
        this.recordActivity({
          id: `outcome:${dispatch.id}:run_cancelled`,
          dispatchId: dispatch.id,
          kind: 'outcome_unknown',
          payload: {
            reason: 'run_cancelled',
            detail: 'The run was cancelled before the dispatch outcome was proven.',
            toolCallId: null,
            turnId: null,
          },
        });
      }
      this.recordDispatchStatus(dispatch.id);
    }
    this.emit({ kind: 'run-updated', runId });
    return this.db.getRunDetail(runId);
  }

  deleteRun(runId: string): boolean {
    const detail = this.db.getRunDetail(runId);
    for (const [dispatchId, worker] of this.active) {
      if (worker.runId !== runId) continue;
      worker.abort.abort();
      const row = this.db.getDispatch(dispatchId);
      if (row?.pid) terminatePid(row.pid);
      this.active.delete(dispatchId);
      this.tokensByDispatch.delete(dispatchId);
      this.cwdsByDispatch.delete(dispatchId);
    }
    if (detail) {
      if (detail.run.repoPath) {
        void deleteRunCheckpointRefs(detail.run.repoPath, runId);
      }
      const root = resolve(this.config.worktreesRoot);
      const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
      const visualsBase = this.config.visualsRoot ? resolve(this.config.visualsRoot) : null;
      const visualsPrefix = visualsBase
        ? visualsBase.endsWith(sep)
          ? visualsBase
          : `${visualsBase}${sep}`
        : null;
      for (const disp of detail.dispatches) {
        this.tokensByDispatch.delete(disp.id);
        this.cwdsByDispatch.delete(disp.id);
        this.recipeByDispatch.delete(disp.id);
        if (visualsBase && visualsPrefix) {
          const visDir = resolve(visualsBase, disp.id);
          if (visDir.startsWith(visualsPrefix)) {
            try {
              rmSync(visDir, { recursive: true, force: true });
            } catch {
              /* ignore */
            }
          }
        }
        if (disp.worktreePath) {
          const wt = resolve(disp.worktreePath);
          this.config.closeWorkspaceDiagnostics?.(wt);
          if (wt.startsWith(rootPrefix)) {
            const parentRepo = detail.run.repoPath ?? resolveWorktreeParentRepo(wt);
            if (parentRepo) {
              void removeTaskWorktree(parentRepo, wt)
                .then(() => runFile('git', ['-C', parentRepo, 'worktree', 'prune']))
                .then(() => {
                  rmdirSync(wt);
                })
                .catch(() => undefined);
            } else {
              try {
                rmSync(wt, { recursive: true, force: true });
              } catch {
                // Best-effort cleanup of managed worktree folder.
              }
            }
          }
        }
      }
    }
    const deleted = this.db.deleteRun(runId);
    if (deleted) {
      this.transportByRunId.delete(runId);
      this.emit({ kind: 'run-deleted', runId });
    }
    return deleted;
  }

  private isClosed(): boolean {
    return this.closed;
  }

  private persistTurnUsage(
    dispatch: OrchDispatch,
    model: string | null,
    usage: CliWorkerUsage,
    turnIndex: number,
  ): void {
    const run = this.db.getRun(dispatch.runId);
    if (!run) return;
    const previousSpent = this.db.getRunCostTotals(run.id).estimatedCostUsd;
    const estimated = estimateCostUsd({
      agentId: dispatch.agentId,
      model,
      usage,
      overrides: loadPricingOverrides(this.config.pricingPath),
    });
    const inserted = this.db.recordDispatchUsage({
      dispatchId: dispatch.id,
      turnIndex,
      model,
      agentId: dispatch.agentId,
      inputTokens: usage.inputTokens,
      cachedTokens: usage.cachedTokens,
      outputTokens: usage.outputTokens,
      estimatedCostUsd: estimated?.estimatedCostUsd ?? null,
    });
    if (!inserted) return;
    const currentSpent = this.db.getRunCostTotals(run.id).estimatedCostUsd;
    const threshold = crossedBudgetThreshold(previousSpent, currentSpent, run.budgetUsd);
    if (threshold) {
      this.db.recordMessage({
        runId: run.id,
        dispatchId: dispatch.id,
        fromHandle: 'coordinator',
        toHandle: dispatch.id,
        kind: 'verification',
        subject: threshold === 'gate' ? 'Run budget exhausted' : 'Run budget warning',
        body:
          threshold === 'gate'
            ? `Estimated spend reached $${currentSpent.toFixed(4)} of the $${(run.budgetUsd ?? 0).toFixed(4)} run budget. The next turn requires owner approval.`
            : `Estimated spend crossed 80% of the $${(run.budgetUsd ?? 0).toFixed(4)} run budget ($${currentSpent.toFixed(4)}).`,
      });
    }
    this.emit({ kind: 'run-updated', runId: run.id });
  }

  private syncSpecCompletion(runId: string): void {
    const detail = this.db.getRunDetail(runId);
    if (!detail) return;
    try {
      const synced = syncCompletedSpecTasks(detail);
      if (synced.some((result) => result.updated) && detail.run.repoPath) {
        this.emit({ kind: 'workspace-changed', workspacePath: detail.run.repoPath });
      }
    } catch {
      // A missing or externally removed spec must not change the task outcome.
    }
  }

  private gateDispatchForExhaustedBudget(dispatch: OrchDispatch): boolean {
    const run = this.db.getRun(dispatch.runId);
    if (!run || dispatch.status === 'waiting_gate') return false;
    const budget = evaluateBudget(this.db.getRunCostTotals(run.id).estimatedCostUsd, run.budgetUsd);
    if (!budget.shouldGateNextTurn) return false;
    const gate = this.openDecisionGate({
      dispatchId: dispatch.id,
      question: `${BUDGET_GATE_PREFIX} $${budget.spentUsd.toFixed(4)} spent of $${(budget.budgetUsd ?? 0).toFixed(4)}. Extend the run budget before the next turn, or stop the run cleanly?`,
      options: ['Extend budget', 'Stop run'],
    });
    this.emit({ kind: 'gate-opened', runId: run.id, gateId: gate.id });
    this.emit({ kind: 'run-updated', runId: run.id });
    return true;
  }

  private async pumpReadyTasks(runId: string): Promise<void> {
    if (this.isClosed()) return;
    const detail = this.db.getRunDetail(runId);
    if (!detail || detail.run.status !== 'active') return;
    const activeForRun = [...this.active.values()].filter((w) => w.runId === runId).length;
    const capacity = Math.max(0, MAX_CONCURRENT_WORKERS - activeForRun);
    if (capacity === 0) return;

    const ready = this.db.listReadyTasks(runId).slice(0, capacity);
    const isMultiTask = detail.tasks.length > 1;
    for (const task of ready) {
      await this.startTask(detail.run, task, isMultiTask);
    }
  }

  private async startTask(run: OrchRun, task: OrchTask, isMultiTask: boolean): Promise<void> {
    if (this.startingTasks.has(task.id)) return;
    this.startingTasks.add(task.id);
    try {
      await this.startTaskInner(run, task, isMultiTask);
    } finally {
      this.startingTasks.delete(task.id);
    }
  }

  private async startTaskInner(run: OrchRun, task: OrchTask, isMultiTask: boolean): Promise<void> {
    let cwd = run.repoPath ? resolve(run.repoPath) : process.cwd();
    let worktreePath: string | null = null;
    let branchName: string | null = null;
    let recipeApplied: string | null = null;

    if (task.worktreeMode === 'new-branch') {
      if (!run.repoPath) {
        const token = randomUUID();
        const disp = this.createDispatch({
          taskId: task.id,
          runId: run.id,
          agentId: task.agentId,
          token,
          worktreePath: null,
          branchName: null,
        });
        this.escalateDispatch(disp.id, 'worktreeMode=new-branch requires run.repoPath.');
        this.emit({ kind: 'run-updated', runId: run.id });
        return;
      }
      // Gracefully run directly in the selected folder when it is not a git repository
      // instead of failing the session with a git-worktree error.
      if (await isGitRepo(run.repoPath)) {
        try {
          const wt = await createTaskWorktree({
            repoPath: run.repoPath,
            worktreesRoot: this.config.worktreesRoot,
            runId: run.id,
            taskId: task.id,
            title: task.title,
          });
          cwd = wt.worktreePath;
          worktreePath = wt.worktreePath;
          branchName = wt.branchName;
          const recipeRes = await applyWorkspaceRecipe({
            repoRoot: run.repoPath,
            worktreePath: wt.worktreePath,
          });
          if (recipeRes) recipeApplied = recipeRes.source;
        } catch (error) {
          const token = randomUUID();
          const disp = this.createDispatch({
            taskId: task.id,
            runId: run.id,
            agentId: task.agentId,
            token,
            worktreePath: null,
            branchName: null,
          });
          this.escalateDispatch(disp.id, error instanceof Error ? error.message : String(error));
          this.emit({ kind: 'run-updated', runId: run.id });
          return;
        }
      }
    }

    const token = randomUUID();
    const initialSessionId = this.initialSessionByTask.get(task.id);
    this.initialSessionByTask.delete(task.id);
    const dispatch = this.createDispatch({
      taskId: task.id,
      runId: run.id,
      agentId: task.agentId,
      token,
      worktreePath,
      branchName,
      ...(initialSessionId ? { sessionId: initialSessionId } : {}),
    });
    this.tokensByDispatch.set(dispatch.id, token);
    this.cwdsByDispatch.set(dispatch.id, cwd);
    if (recipeApplied) this.recipeByDispatch.set(dispatch.id, recipeApplied);
    this.emit({ kind: 'run-updated', runId: run.id });

    const { rules, skills } = listWorkspaceRulesAndSkills(cwd);
    const modified = await gitStatusDetailed(cwd).catch(() => null);
    const targetPaths = [
      ...extractReferencedPaths(task.spec),
      ...(modified
        ? [...modified.staged, ...modified.unstaged, ...modified.untracked].map(
            (entry) => entry.path,
          )
        : []),
    ];
    const matchedRules = matchWorkspaceRules(rules, targetPaths);
    const activeSkill = resolveSlashSkill(task.spec, skills);
    const effectivePermission = isReadOnlyWorkerMode(task.mode) ? 'read-only' : task.permissionMode;
    const prompt = buildWorkerPreamble({
      runId: run.id,
      taskId: task.id,
      dispatchId: dispatch.id,
      title: task.title,
      spec: activeSkill?.cleanedPrompt ?? task.spec,
      cliBin: 'brain-orch',
      branchName,
      permissionMode: effectivePermission,
      isMultiTask,
      mode: task.mode,
      visualScratchEnabled: Boolean(this.config.visualsRoot),
      matchedRules,
      ...(activeSkill ? { skill: activeSkill.skill } : {}),
    });
    this.launchDispatchTurn(
      dispatch,
      prompt,
      task.model ?? undefined,
      task.effort,
      effectivePermission,
      {
        turnIndex: 0,
        checkpointLabel: task.title || task.spec.slice(0, 120),
        matchedInstructionFiles: matchedRules.map((rule) => rule.relPath),
      },
    );
  }

  private launchDispatchTurn(
    dispatch: OrchDispatch,
    prompt: string,
    model?: string,
    effort?: CliEffortLevel,
    permissionMode?: CliPermissionMode,
    options?: {
      skipCheckpoint?: boolean;
      turnIndex?: number;
      checkpointLabel?: string;
      verifyAttempt?: number;
      matchedInstructionFiles?: readonly string[];
    },
  ): void {
    const turnId = `turn_${randomUUID()}`;
    this.recordActivity({
      id: `${turnId}:user`,
      dispatchId: dispatch.id,
      kind: 'user_delta',
      payload: { delta: prompt, turnId },
    });
    if (this.gateDispatchForExhaustedBudget(dispatch)) return;
    let token = this.tokensByDispatch.get(dispatch.id);
    if (!token) {
      token = randomUUID();
      this.db.rotateDispatchToken(dispatch.id, token);
      this.tokensByDispatch.set(dispatch.id, token);
    }
    const runRepo = this.db.getRunDetail(dispatch.runId)?.run.repoPath;
    const cwd =
      this.cwdsByDispatch.get(dispatch.id) ??
      dispatch.worktreePath ??
      (runRepo ? resolve(runRepo) : process.cwd());

    const abort = new AbortController();
    this.active.set(dispatch.id, {
      runId: dispatch.runId,
      dispatchId: dispatch.id,
      abort,
      token,
      cwd,
    });
    let acpEventSequence = 0;
    let sawAcpActivity = false;
    let interruptionRecorded = false;
    const openToolCalls = new Set<string>();
    const nextAcpEventId = (): string => {
      acpEventSequence += 1;
      return `${turnId}:acp:${String(acpEventSequence)}`;
    };
    const recordOutcomeUnknown = (reason: string, detail: string): void => {
      if (interruptionRecorded) return;
      interruptionRecorded = true;
      const toolCallIds = openToolCalls.size > 0 ? [...openToolCalls] : [null];
      openToolCalls.clear();
      for (const toolCallId of toolCallIds) {
        this.recordActivity({
          id: `${turnId}:outcome_unknown:${reason}:${toolCallId ?? 'turn'}`,
          dispatchId: dispatch.id,
          kind: 'outcome_unknown',
          payload: { reason, detail, toolCallId, turnId },
        });
      }
    };
    const activeWorker = this.active.get(dispatch.id);
    if (activeWorker) {
      activeWorker.recordOutcomeUnknown = () => {
        recordOutcomeUnknown(
          'interrupted',
          'The dispatch was interrupted before its outcome was proven.',
        );
      };
    }
    const onAcpEvent = (event: AcpStreamEvent): void => {
      const id = nextAcpEventId();
      if (event.type === 'text') {
        sawAcpActivity = true;
        this.recordActivity({
          id,
          dispatchId: dispatch.id,
          kind: 'assistant_delta',
          payload: { delta: event.delta, turnId },
        });
        return;
      }
      if (event.type === 'tool') {
        sawAcpActivity = true;
        const tool = event.event;
        if (tool.phase === 'finish') openToolCalls.delete(tool.toolCallId);
        else openToolCalls.add(tool.toolCallId);
        this.recordActivity({
          id,
          dispatchId: dispatch.id,
          kind:
            tool.phase === 'start'
              ? 'tool_start'
              : tool.phase === 'finish'
                ? 'tool_finish'
                : 'tool_update',
          payload: {
            toolCallId: tool.toolCallId,
            title: tool.title,
            toolKind: tool.kind,
            status: tool.status,
            input: tool.input ?? null,
            output: tool.output ?? null,
            turnId,
          },
        });
        return;
      }
      if (event.type === 'permission') {
        sawAcpActivity = true;
        this.recordActivity({
          id,
          dispatchId: dispatch.id,
          kind: 'permission',
          payload: {
            toolCallId: event.event.toolCallId,
            title: event.event.title,
            toolKind: event.event.kind,
            outcome: event.event.outcome,
            optionId: event.event.optionId,
            turnId,
          },
        });
        return;
      }
      this.recordActivity({
        id,
        dispatchId: dispatch.id,
        kind: 'error',
        payload: { message: event.message, turnId },
      });
      if (sawAcpActivity) {
        recordOutcomeUnknown('acp_interrupted', event.message);
      }
    };

    const currentPath = process.env.PATH ?? '';
    let visualScratchDir: string | undefined;
    if (this.config.visualsRoot) {
      visualScratchDir = join(resolve(this.config.visualsRoot), dispatch.id);
      try {
        mkdirSync(visualScratchDir, { recursive: true });
      } catch {
        visualScratchDir = undefined;
      }
    }
    const baseEnv: Record<string, string> = {
      BRAIN_ORCH_SOCKET: this.socketServer.socketPath,
      BRAIN_ORCH_TOKEN: token,
      BRAIN_TASK_ID: dispatch.taskId,
      BRAIN_DISPATCH_ID: dispatch.id,
      PATH: this.shimBinDir ? `${this.shimBinDir}:${currentPath}` : currentPath,
      ...(visualScratchDir ? { BRAIN_CHAT_SCRATCH_DIR: visualScratchDir } : {}),
    };

    const accountEnvAgent =
      dispatch.agentId === 'claude' ||
      dispatch.agentId === 'gemini' ||
      dispatch.agentId === 'codex' ||
      dispatch.agentId === 'antigravity'
        ? dispatch.agentId
        : null;
    const accountAgent =
      dispatch.agentId === 'claude' || dispatch.agentId === 'gemini' || dispatch.agentId === 'codex'
        ? dispatch.agentId
        : null;

    const resolveAccount: Promise<{
      accountId: string | null;
      env: Record<string, string>;
      unsetEnv?: string[];
    }> =
      accountEnvAgent && this.config.resolveCliAccountEnv
        ? this.config
            .resolveCliAccountEnv(accountEnvAgent)
            .catch(() => ({ accountId: null, env: {}, unsetEnv: [] }))
        : Promise.resolve({ accountId: null, env: {}, unsetEnv: [] });

    // Reset per-turn live stream buffer so follow-up turns render cleanly underneath their prompt
    // while prior turn replies remain permanently saved in `messages`.
    this.db.updateDispatchOutputTail(dispatch.id, '');
    if ((options?.verifyAttempt ?? 0) === 0) {
      this.db.updateDispatchVerification(dispatch.id, null);
    }
    this.emit({
      kind: 'dispatch-output',
      runId: dispatch.runId,
      dispatchId: dispatch.id,
      tail: '',
    });
    const coalescer = new TailCoalescer(
      (tail) => {
        if (!this.isClosed()) {
          this.emit({
            kind: 'dispatch-output',
            runId: dispatch.runId,
            dispatchId: dispatch.id,
            tail,
          });
        }
      },
      (tail) => {
        if (!this.isClosed()) this.db.updateDispatchOutputTail(dispatch.id, tail);
      },
    );
    const appendTail = (chunk: string): void => {
      if (this.isClosed() || !chunk) return;
      coalescer.append(chunk);
    };
    void resolveAccount
      .then(async ({ accountId, env: accountEnv, unsetEnv }) => {
        const isAborted = (): boolean => abort.signal.aborted;
        if (this.isClosed() || isAborted()) return;

        const taskMode = this.db.getTask(dispatch.taskId)?.mode;
        const effectivePerm: CliPermissionMode = isReadOnlyWorkerMode(taskMode)
          ? 'read-only'
          : (permissionMode ?? 'workspace-write');
        const existingTelemetry = this.db.getDispatch(dispatch.id)?.telemetry ?? null;
        const telemetry: OrchDispatchTelemetry = {
          sandboxed: effectivePerm !== 'full-access' && isSeatbeltAvailable(),
          permissionMode: effectivePerm,
          model: model ?? existingTelemetry?.model ?? null,
          effort: effort ?? existingTelemetry?.effort ?? 'default',
          cwd,
          instructionFiles: [
            ...new Set([
              ...detectWorkspaceInstructionFiles(cwd, runRepo),
              ...(options?.matchedInstructionFiles ?? []),
            ]),
          ],
          preamblePreview: existingTelemetry?.preamblePreview || prompt.slice(0, 4_000),
          contextLimitTokens: estimateContextLimitTokens(
            dispatch.agentId,
            model ?? existingTelemetry?.model,
          ),
          inputTokens: existingTelemetry?.inputTokens ?? 0,
          outputTokens: existingTelemetry?.outputTokens ?? 0,
          cachedTokens: existingTelemetry?.cachedTokens ?? 0,
          turnsCount: (existingTelemetry?.turnsCount ?? 0) + 1,
          lastTurnDurationMs: existingTelemetry?.lastTurnDurationMs ?? null,
          accountId: accountId ?? existingTelemetry?.accountId ?? null,
          recipeApplied:
            this.recipeByDispatch.get(dispatch.id) ?? existingTelemetry?.recipeApplied ?? null,
          hooks: existingTelemetry?.hooks ? [...existingTelemetry.hooks] : [],
          updatedAt: Date.now(),
        };
        const saveTelemetry = (extraHooks?: readonly OrchHookTrace[]): void => {
          if (extraHooks && extraHooks.length > 0) {
            telemetry.hooks = [...telemetry.hooks, ...extraHooks].slice(-40);
          }
          telemetry.updatedAt = Date.now();
          this.db.updateDispatchTelemetry(dispatch.id, telemetry);
        };
        const hookEnv: Record<string, string> = {
          BRAIN_RUN_ID: dispatch.runId,
          BRAIN_TASK_ID: dispatch.taskId,
          BRAIN_DISPATCH_ID: dispatch.id,
          BRAIN_AGENT_ID: dispatch.agentId,
          BRAIN_WORKSPACE_PATH: cwd,
          BRAIN_PERMISSION_MODE: effectivePerm,
        };
        saveTelemetry();

        // Run declarative `.brain/hooks.json` PreDispatch hooks (can inject context, deny, or open approval gate).
        let effectivePrompt = prompt;
        const preHook = await runLifecycleHooks({
          event: 'PreDispatch',
          cwd,
          repoRoot: runRepo ?? null,
          env: hookEnv,
          signal: abort.signal,
        });
        if (this.isClosed() || isAborted()) return;
        if (preHook.traces.length > 0) saveTelemetry(preHook.traces);
        if (preHook.blocked) {
          this.active.delete(dispatch.id);
          const reason = preHook.blockReason ?? 'Blocked by PreDispatch lifecycle hook.';
          if (preHook.blockAction === 'gate') {
            const gate = this.openDecisionGate({ dispatchId: dispatch.id, question: reason });
            this.emit({ kind: 'gate-opened', runId: dispatch.runId, gateId: gate.id });
            this.emit({ kind: 'run-updated', runId: dispatch.runId });
          } else {
            this.escalateDispatch(dispatch.id, reason);
            this.emit({ kind: 'run-updated', runId: dispatch.runId });
          }
          return;
        }
        if (preHook.injectedContext.length > 0) {
          effectivePrompt = `${preHook.injectedContext.join('\n\n')}\n\n${prompt}`;
        }

        // Capture an immutable git snapshot before human-initiated turns so any bad turn is 1-click reversible.
        if (!options?.skipCheckpoint) {
          const checkpointId = `ckpt_${randomUUID().slice(0, 12)}`;
          const captured = await captureGitCheckpoint({
            cwd,
            runId: dispatch.runId,
            checkpointId,
            label: options?.checkpointLabel ?? `Turn ${String((options?.turnIndex ?? 0) + 1)}`,
          });
          if (this.isClosed() || isAborted()) return;
          if (captured) {
            this.recordCheckpoint({
              id: checkpointId,
              runId: dispatch.runId,
              taskId: dispatch.taskId,
              dispatchId: dispatch.id,
              turnIndex: options?.turnIndex ?? 0,
              label: options?.checkpointLabel ?? `Turn ${String((options?.turnIndex ?? 0) + 1)}`,
              ...captured,
            });
            this.emit({ kind: 'run-updated', runId: dispatch.runId });
          }
        }

        const turnStartedAt = Date.now();
        const env: Record<string, string> = { ...baseEnv, ...accountEnv };
        const transport = this.transportByRunId.get(dispatch.runId);
        return this.runWorkerFn({
          agent: dispatch.agentId,
          prompt: effectivePrompt,
          cwd,
          ...(model ? { model } : {}),
          ...(effort && effort !== 'default' ? { effort } : {}),
          permissionMode: effectivePerm,
          sandbox: true,
          ...(transport ? { transport } : {}),
          ...(dispatch.sessionId ? { sessionId: dispatch.sessionId } : {}),
          env,
          ...(unsetEnv && unsetEnv.length > 0 ? { unsetEnv } : {}),
          signal: abort.signal,
          onPid: (pid) => {
            if (this.isClosed()) return;
            this.db.markDispatchRunning(dispatch.id, pid);
            this.recordDispatchStatus(dispatch.id);
            this.emit({ kind: 'run-updated', runId: dispatch.runId });
          },
          onOutput: appendTail,
          onAcpEvent,
          onStderr: (chunk) => {
            const text = chunk.trim();
            if (!text) return;
            const currentTail = coalescer.tail;
            const prefix = currentTail && !currentTail.endsWith('\n') ? '\n' : '';
            appendTail(`${prefix}[stderr] ${text}\n`);
          },
        }).then(
          async (result) => {
            this.active.delete(dispatch.id);
            if (this.isClosed()) return;
            if (openToolCalls.size > 0) {
              const unfinished = [...openToolCalls].join(', ');
              recordOutcomeUnknown(
                'unfinished_tool',
                `The ACP turn ended with unfinished tool calls: ${unfinished}.`,
              );
              this.escalateDispatch(
                dispatch.id,
                `ACP turn ended before tool completion was proven: ${unfinished}.`,
              );
              this.emit({ kind: 'run-updated', runId: dispatch.runId });
              return;
            }
            telemetry.lastTurnDurationMs = Math.max(0, Date.now() - turnStartedAt);
            if (result.usage) {
              telemetry.inputTokens += result.usage.inputTokens;
              telemetry.outputTokens += result.usage.outputTokens;
              telemetry.cachedTokens += result.usage.cachedTokens;
            }
            saveTelemetry();
            if (result.usage) {
              this.persistTurnUsage(dispatch, model ?? null, result.usage, telemetry.turnsCount);
            }
            if (accountId && accountAgent) {
              this.config.onCliAccountTurn?.({
                accountId,
                agentId: accountAgent,
                model: model ?? `${accountAgent}-cli`,
                ...(result.usage !== undefined ? { usage: result.usage } : {}),
              });
            }
            if (result.sessionId) this.db.updateDispatchSession(dispatch.id, result.sessionId);
            const latest = this.db.getDispatch(dispatch.id);
            if (
              !latest ||
              latest.status === 'settled' ||
              latest.status === 'stopped' ||
              latest.status === 'waiting_gate'
            ) {
              this.emit({ kind: 'run-updated', runId: dispatch.runId });
              if (
                latest?.status === 'settled' &&
                this.db.getTask(latest.taskId)?.outcome === 'succeeded'
              ) {
                if (!this.drainNextQueuedPrompt(dispatch.id))
                  void this.pumpReadyTasks(dispatch.runId);
              }
              return;
            }

            // Run PostTurn lifecycle hooks (e.g. auto-formatters, telemetry notifications).
            const postHook = await runLifecycleHooks({
              event: 'PostTurn',
              cwd,
              repoRoot: runRepo ?? null,
              env: hookEnv,
            });
            if (this.isClosed()) return;
            if (postHook.traces.length > 0) saveTelemetry(postHook.traces);

            // Fast TypeScript LSP micro-sensor on modified `.ts`/`.tsx` files (~200ms).
            if (this.config.diagnoseModifiedTsFiles) {
              try {
                const diffSnap = await readWorktreeDiff(cwd);
                const changedTs = diffSnap.status
                  .split('\n')
                  .map((l) => l.slice(3).trim().replace(/^"|"$/g, ''))
                  .filter((p) => /\.(?:[cm]?tsx?)$/i.test(p));
                if (changedTs.length > 0) {
                  const lspStart = Date.now();
                  const diags = await this.config.diagnoseModifiedTsFiles(cwd, changedTs);
                  const errors = diags.filter((d) => d.severity === 'error');
                  saveTelemetry([
                    {
                      event: 'PostTurn',
                      name: 'tsserver-lsp',
                      command: `tsserver (${String(changedTs.length)} files)`,
                      passed: errors.length === 0,
                      exitCode: errors.length === 0 ? 0 : 1,
                      durationMs: Date.now() - lspStart,
                      outputTail:
                        errors.length === 0
                          ? '0 TypeScript errors'
                          : errors
                              .slice(0, 4)
                              .map(
                                (e) =>
                                  `${e.file}:${String(e.line)} TS${String(e.code)} ${e.message}`,
                              )
                              .join(' | '),
                      action: 'warn',
                      ranAt: Date.now(),
                    },
                  ]);
                }
              } catch {
                // Non-fatal LSP sensor check.
              }
            }

            const fullReply =
              result.text.trim() ||
              (result.stderr.trim()
                ? `Process exited cleanly with stderr output:\n\n\`\`\`\n${result.stderr.trim().slice(0, 4_000)}\n\`\`\``
                : '') ||
              'Worker completed turn.';

            // Deterministic verification sensor loop (task override -> `.brain/verify.json` -> `brain.yaml` verify).
            let verificationNote = '';
            const taskVerify = this.db.getTaskVerifyConfig(dispatch.taskId);
            const recipeVerify = loadWorkspaceRecipe(runRepo ?? cwd)?.verify ?? [];
            const verifyConfig = taskVerify
              ? buildVerifyConfigFromCommands({
                  commands: taskVerify.commands,
                  ...(taskVerify.maxRetries !== undefined
                    ? { maxRetries: taskVerify.maxRetries }
                    : {}),
                })
              : (loadWorkspaceVerifyConfig(cwd, runRepo) ??
                (recipeVerify.length > 0
                  ? buildVerifyConfigFromCommands({ commands: recipeVerify, onlyWhenDirty: true })
                  : null));

            if (verifyConfig && verifyConfig.enabled) {
              const shouldRun = !verifyConfig.onlyWhenDirty || (await hasWorkspaceChanges(cwd));
              if (shouldRun && !this.isClosed()) {
                const attempt = (options?.verifyAttempt ?? 0) + 1;
                const maxAttempts = verifyConfig.maxRetries + 1;
                const verifyAbort = new AbortController();
                this.active.set(dispatch.id, {
                  runId: dispatch.runId,
                  dispatchId: dispatch.id,
                  abort: verifyAbort,
                  token,
                  cwd,
                });
                const runningState: OrchVerificationState = {
                  status: 'running',
                  attempt,
                  maxAttempts,
                  checks: [],
                  updatedAt: Date.now(),
                };
                this.recordVerification(dispatch.id, runningState);
                this.emit({ kind: 'run-updated', runId: dispatch.runId });

                const suite = await runVerificationSuite({
                  cwd,
                  commands: verifyConfig.commands,
                  signal: verifyAbort.signal,
                });
                this.active.delete(dispatch.id);
                if (this.isClosed() || verifyAbort.signal.aborted) return;

                const finalVerifyState: OrchVerificationState = {
                  status: suite.passed ? 'passed' : 'failed',
                  attempt,
                  maxAttempts,
                  checks: suite.checks,
                  updatedAt: Date.now(),
                };
                this.recordVerification(dispatch.id, finalVerifyState);
                verificationNote = formatVerificationSummary(finalVerifyState);

                if (!suite.passed) {
                  this.db.recordMessage({
                    runId: dispatch.runId,
                    dispatchId: dispatch.id,
                    fromHandle: 'verifier',
                    toHandle: dispatch.id,
                    kind: 'verification',
                    subject: `Verification failed (attempt ${String(attempt)}/${String(maxAttempts)})`,
                    body: verificationNote,
                  });
                  if (attempt < maxAttempts) {
                    this.emit({ kind: 'run-updated', runId: dispatch.runId });
                    const fresh = this.db.getDispatch(dispatch.id) ?? latest;
                    const retryPrompt = buildVerificationRetryPrompt({
                      attempt,
                      maxRetries: verifyConfig.maxRetries,
                      checks: suite.checks,
                    });
                    this.launchDispatchTurn(fresh, retryPrompt, model, effort, permissionMode, {
                      skipCheckpoint: true,
                      verifyAttempt: attempt,
                    });
                    return;
                  }
                  const diffOnFail = latest.worktreePath
                    ? await summarizeWorktreeDiff(latest.worktreePath)
                    : '';
                  if (this.isClosed()) return;
                  this.settleDispatch({
                    dispatchId: dispatch.id,
                    outcome: 'failed',
                    summary: fullReply,
                    evidence: [verificationNote, diffOnFail].filter(Boolean).join('\n\n'),
                  });
                  this.emit({ kind: 'run-updated', runId: dispatch.runId });
                  void this.pumpReadyTasks(dispatch.runId);
                  return;
                }
              }
            }

            // Run PreComplete guardrail hooks right before settling succeeded.
            const preCompleteHook = await runLifecycleHooks({
              event: 'PreComplete',
              cwd,
              repoRoot: runRepo ?? null,
              env: hookEnv,
            });
            if (this.isClosed()) return;
            if (preCompleteHook.traces.length > 0) saveTelemetry(preCompleteHook.traces);
            if (preCompleteHook.blocked) {
              const reason =
                preCompleteHook.blockReason ?? 'Blocked by PreComplete lifecycle hook.';
              if (preCompleteHook.blockAction === 'gate') {
                const gate = this.openDecisionGate({ dispatchId: dispatch.id, question: reason });
                this.emit({ kind: 'gate-opened', runId: dispatch.runId, gateId: gate.id });
                this.emit({ kind: 'run-updated', runId: dispatch.runId });
                return;
              }
              this.settleDispatch({
                dispatchId: dispatch.id,
                outcome: 'failed',
                summary: fullReply,
                evidence: [reason, verificationNote].filter(Boolean).join('\n\n'),
              });
              this.emit({ kind: 'run-updated', runId: dispatch.runId });
              void this.pumpReadyTasks(dispatch.runId);
              return;
            }

            // Worker finished cleanly (and passed verification + PreComplete hooks):
            // persist the FULL readable Markdown reply plus verification & worktree diff as evidence.
            const diff = latest.worktreePath
              ? await summarizeWorktreeDiff(latest.worktreePath)
              : '';
            if (this.isClosed()) return;
            this.settleDispatch({
              dispatchId: dispatch.id,
              outcome: 'succeeded',
              summary: fullReply,
              evidence: [verificationNote, diff].filter(Boolean).join('\n\n'),
            });
            this.syncSpecCompletion(dispatch.runId);
            this.emit({ kind: 'run-updated', runId: dispatch.runId });
            if (!this.drainNextQueuedPrompt(dispatch.id)) {
              void this.pumpReadyTasks(dispatch.runId);
            }
          },
          async (error: unknown) => {
            this.active.delete(dispatch.id);
            if (this.isClosed()) return;
            telemetry.lastTurnDurationMs = Math.max(0, Date.now() - turnStartedAt);
            saveTelemetry();
            const reason = error instanceof Error ? error.message : String(error);
            if (sawAcpActivity) recordOutcomeUnknown('acp_interrupted', reason);
            if (/\b429\b|rate[ -]?limit|quota|resource_exhausted|usage limit/i.test(reason)) {
              if (accountId && accountAgent) {
                this.config.onCliAccountTurn?.({
                  accountId,
                  agentId: accountAgent,
                  model: model ?? `${accountAgent}-cli`,
                  rateLimitedMessage: reason,
                });
              }
              const rlHook = await runLifecycleHooks({
                event: 'OnRateLimit',
                cwd,
                repoRoot: runRepo ?? null,
                env: { ...hookEnv, BRAIN_RATE_LIMIT_REASON: reason.slice(0, 500) },
              });
              if (!this.isClosed() && rlHook.traces.length > 0) saveTelemetry(rlHook.traces);
            }
            const latest = this.db.getDispatch(dispatch.id);
            if (
              !latest ||
              latest.status === 'settled' ||
              latest.status === 'stopped' ||
              latest.status === 'waiting_gate'
            ) {
              this.emit({ kind: 'run-updated', runId: dispatch.runId });
              return;
            }
            this.escalateDispatch(dispatch.id, reason);
            this.emit({ kind: 'run-updated', runId: dispatch.runId });
          },
        );
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        if (sawAcpActivity && !this.isClosed()) recordOutcomeUnknown('acp_interrupted', reason);
        if (
          this.isClosed() ||
          /consumer_fenced|dispatch_not_found|(?:database|db|sqlite).*(?:closed|close)/i.test(
            reason,
          )
        ) {
          return;
        }
        const latest = this.db.getDispatch(dispatch.id);
        if (latest && latest.status !== 'settled' && latest.status !== 'stopped') {
          this.escalateDispatch(dispatch.id, reason);
          this.emit({ kind: 'run-updated', runId: dispatch.runId });
        }
      })
      .finally(() => {
        coalescer.flushNow();
        const current = this.active.get(dispatch.id);
        if (!current || current.abort === abort) {
          if (current) this.active.delete(dispatch.id);
          this.tokensByDispatch.delete(dispatch.id);
          this.cwdsByDispatch.delete(dispatch.id);
          this.recipeByDispatch.delete(dispatch.id);
        }
      });
  }

  private prepareCliShim(): void {
    const quoteSh = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
    this.shimBinDir = resolve(this.config.shimDir);
    mkdirSync(this.shimBinDir, { recursive: true });
    try {
      chmodSync(this.shimBinDir, 0o700);
    } catch {
      /* ignore */
    }
    const shimPath = join(this.shimBinDir, 'brain-orch');
    const execQuoted = quoteSh(process.execPath);
    const scriptQuoted = quoteSh(resolve(this.config.cliScriptPath));
    const script = `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ${execQuoted} ${scriptQuoted} "$@"\n`;
    writeFileSync(shimPath, script, { mode: 0o755 });
    chmodSync(shimPath, 0o755);
  }

  private emit(event: OrchEvent): void {
    this.config.onEvent?.(event);
  }
}
