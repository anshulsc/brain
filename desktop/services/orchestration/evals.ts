import { execFile } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { array, literal, number, object, string, union } from 'zod';
import type {
  CliAgentId,
  CliEffortLevel,
  CliPermissionMode,
  CliWorkerRequest,
  CliWorkerResult,
  CliWorkerUsage,
} from '../../../shared/ipc/cli.js';
import type { OrchVerificationCheck } from '../../../shared/ipc/orchestration.js';
import {
  buildVerificationRetryPrompt,
  buildVerifyConfigFromCommands,
  runVerificationSuite,
  type VerificationCommandSpec,
} from './verifier.js';
import {
  createTaskWorktree,
  isGitRepo,
  readWorktreeDiff,
  removeTaskWorktree,
} from './worktree.js';

const runFile = promisify(execFile);

const cliAgentIdSchema = union([
  literal('kimi'),
  literal('claude'),
  literal('antigravity'),
  literal('codex'),
  literal('gemini'),
  literal('opencode'),
]);

const cliEffortSchema = union([
  literal('default'),
  literal('low'),
  literal('medium'),
  literal('high'),
]);

const cliPermissionSchema = union([
  literal('read-only'),
  literal('ask'),
  literal('workspace-write'),
  literal('full-access'),
]);

const evalTaskSchema = object({
  id: string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  title: string().trim().min(1).max(160).optional(),
  prompt: string().trim().min(1).max(20_000),
  verifyCommands: array(string().trim().min(1).max(500)).min(1).max(10),
  timeoutMs: number().int().min(1_000).max(600_000).optional(),
  maxAttempts: number().int().min(1).max(5).optional(),
  permissionMode: cliPermissionSchema.optional(),
});

const evalContenderSchema = object({
  id: string().trim().min(1).max(80).optional(),
  label: string().trim().min(1).max(100).optional(),
  agentId: cliAgentIdSchema,
  model: string().trim().min(1).max(120).optional(),
  effort: cliEffortSchema.optional(),
});

const evalSuiteSchema = object({
  name: string().trim().min(1).max(120),
  description: string().trim().max(500).optional(),
  tasks: array(evalTaskSchema).min(1).max(50),
  contenders: array(evalContenderSchema).min(1).max(12),
});

export interface EvalTaskSpec {
  id: string;
  title: string;
  prompt: string;
  verifyCommands: string[];
  timeoutMs: number;
  maxAttempts: number;
  permissionMode: CliPermissionMode;
}

export interface EvalContenderSpec {
  id: string;
  label: string;
  agentId: CliAgentId;
  model?: string;
  effort: CliEffortLevel;
}

export interface EvalSuite {
  name: string;
  description: string;
  sourcePath?: string;
  tasks: EvalTaskSpec[];
  contenders: EvalContenderSpec[];
}

export interface EvalSuiteSummary {
  fileName: string;
  name: string;
  description: string;
  taskCount: number;
  contenderCount: number;
  sourcePath: string;
}

export interface EvalCellResult {
  contenderId: string;
  agentId: CliAgentId;
  model: string | null;
  effort: CliEffortLevel;
  taskId: string;
  pass: boolean;
  attempts: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  diffLines: number;
  checks: OrchVerificationCheck[];
  error?: string;
}

export interface EvalContenderSummary {
  rank: number;
  contenderId: string;
  label: string;
  agentId: CliAgentId;
  model: string | null;
  effort: CliEffortLevel;
  passed: number;
  total: number;
  passRate: number;
  avgAttempts: number;
  totalDurationMs: number;
  totalTokens: number;
  totalEstimatedCostUsd: number;
  totalDiffLines: number;
}

export interface EvalRunReport {
  suiteName: string;
  startedAt: number;
  finishedAt: number;
  totalDurationMs: number;
  results: EvalCellResult[];
  leaderboard: EvalContenderSummary[];
}

export interface EvalProgressEvent {
  contenderId: string;
  taskId: string;
  phase: 'starting' | 'finished';
  result?: EvalCellResult;
}

export interface RunEvalSuiteParams {
  workspacePath: string;
  suite: EvalSuite;
  worktreesRoot?: string;
  useWorktrees?: boolean;
  runWorker: (request: CliWorkerRequest) => Promise<CliWorkerResult>;
  runVerify?: (params: {
    cwd: string;
    commands: readonly VerificationCommandSpec[];
    signal?: AbortSignal;
  }) => Promise<{ passed: boolean; checks: OrchVerificationCheck[] }>;
  signal?: AbortSignal;
  onProgress?: (event: EvalProgressEvent) => void;
}

interface ModelRate {
  inputPerM: number;
  cachedPerM: number;
  outputPerM: number;
}

const DEFAULT_MODEL_RATES: ReadonlyArray<{ match: RegExp; rate: ModelRate }> = [
  { match: /opus/i, rate: { inputPerM: 15, cachedPerM: 1.5, outputPerM: 75 } },
  { match: /sonnet/i, rate: { inputPerM: 3, cachedPerM: 0.3, outputPerM: 15 } },
  { match: /haiku/i, rate: { inputPerM: 0.8, cachedPerM: 0.08, outputPerM: 4 } },
  { match: /gpt-5|codex|o3/i, rate: { inputPerM: 2.5, cachedPerM: 0.25, outputPerM: 10 } },
  { match: /gemini.*pro/i, rate: { inputPerM: 1.25, cachedPerM: 0.31, outputPerM: 10 } },
  { match: /gemini.*flash/i, rate: { inputPerM: 0.15, cachedPerM: 0.04, outputPerM: 0.6 } },
  { match: /kimi/i, rate: { inputPerM: 0.6, cachedPerM: 0.15, outputPerM: 2.5 } },
];

const AGENT_FALLBACK_RATES: Record<CliAgentId, ModelRate> = {
  claude: { inputPerM: 3, cachedPerM: 0.3, outputPerM: 15 },
  codex: { inputPerM: 2.5, cachedPerM: 0.25, outputPerM: 10 },
  gemini: { inputPerM: 1.25, cachedPerM: 0.31, outputPerM: 10 },
  antigravity: { inputPerM: 1.25, cachedPerM: 0.31, outputPerM: 10 },
  kimi: { inputPerM: 0.6, cachedPerM: 0.15, outputPerM: 2.5 },
  opencode: { inputPerM: 1.5, cachedPerM: 0.2, outputPerM: 6 },
};

/** Estimates USD cost from token usage and agent/model identifier. */
export function estimateEvalCostUsd(
  agentId: CliAgentId,
  model: string | undefined,
  usage: CliWorkerUsage | undefined,
): number {
  if (!usage) return 0;
  const matched = model ? DEFAULT_MODEL_RATES.find((entry) => entry.match.test(model)) : undefined;
  const rate = matched?.rate ?? AGENT_FALLBACK_RATES[agentId];
  const usd =
    (usage.inputTokens * rate.inputPerM +
      usage.cachedTokens * rate.cachedPerM +
      usage.outputTokens * rate.outputPerM) /
    1_000_000;
  return Math.round(usd * 100_000) / 100_000;
}

/** Validates and normalizes raw `.brain/evals/*.json` text via Zod. */
export function parseEvalSuiteJson(raw: string, sourcePath?: string): EvalSuite {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid eval suite JSON: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }

  const parsed = evalSuiteSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid eval suite schema: ${issue ? `${issue.path.join('.')}: ${issue.message}` : 'validation failed'}`,
    );
  }

  const seenTaskIds = new Set<string>();
  const tasks: EvalTaskSpec[] = parsed.data.tasks.map((t) => {
    if (seenTaskIds.has(t.id)) {
      throw new Error(`Duplicate eval task id "${t.id}".`);
    }
    seenTaskIds.add(t.id);
    return {
      id: t.id,
      title: t.title ?? t.id,
      prompt: t.prompt,
      verifyCommands: t.verifyCommands,
      timeoutMs: t.timeoutMs ?? 120_000,
      maxAttempts: t.maxAttempts ?? 1,
      permissionMode: t.permissionMode ?? 'workspace-write',
    };
  });

  const seenContenderIds = new Set<string>();
  const contenders: EvalContenderSpec[] = parsed.data.contenders.map((c, idx) => {
    const effort: CliEffortLevel = c.effort ?? 'default';
    const derivedId =
      c.id ??
      [c.agentId, c.model ?? '', effort !== 'default' ? effort : '']
        .filter(Boolean)
        .join(':');
    const uniqueId = seenContenderIds.has(derivedId)
      ? `${derivedId}#${String(idx + 1)}`
      : derivedId;
    seenContenderIds.add(uniqueId);
    const label = c.label ?? (c.model ? `${c.agentId} (${c.model})` : c.agentId);
    return {
      id: uniqueId,
      label,
      agentId: c.agentId,
      ...(c.model !== undefined ? { model: c.model } : {}),
      effort,
    };
  });

  return {
    name: parsed.data.name,
    description: parsed.data.description ?? '',
    ...(sourcePath !== undefined ? { sourcePath } : {}),
    tasks,
    contenders,
  };
}

function resolveEvalsDir(workspacePath: string): string | null {
  const wsResolved = resolve(workspacePath);
  if (!existsSync(wsResolved) || !statSync(wsResolved).isDirectory()) return null;
  const wsReal = realpathSync(wsResolved);
  const evalsDir = join(wsReal, '.brain', 'evals');
  if (!existsSync(evalsDir)) return null;
  const evalsReal = realpathSync(evalsDir);
  if (!evalsReal.startsWith(`${wsReal}${sep}`)) return null;
  return evalsReal;
}

/** Lists valid `.brain/evals/*.json` suites in a workspace, skipping malformed files safely. */
export function listEvalSuites(workspacePath: string): EvalSuiteSummary[] {
  const evalsDir = resolveEvalsDir(workspacePath);
  if (!evalsDir) return [];

  let entries: string[];
  try {
    entries = readdirSync(evalsDir).sort();
  } catch {
    return [];
  }

  const out: EvalSuiteSummary[] = [];
  for (const fileName of entries) {
    if (fileName.startsWith('.') || extname(fileName).toLowerCase() !== '.json') continue;
    const fullPath = join(evalsDir, fileName);
    try {
      if (lstatSync(fullPath).isSymbolicLink()) continue;
      const realFile = realpathSync(fullPath);
      if (!realFile.startsWith(`${evalsDir}${sep}`) || !statSync(realFile).isFile()) continue;
      const suite = parseEvalSuiteJson(readFileSync(realFile, 'utf8'), realFile);
      out.push({
        fileName,
        name: suite.name,
        description: suite.description,
        taskCount: suite.tasks.length,
        contenderCount: suite.contenders.length,
        sourcePath: realFile,
      });
    } catch {
      continue;
    }
  }
  return out;
}

/** Loads a single eval suite by filename or stem from `<workspace>/.brain/evals/`. */
export function loadEvalSuite(workspacePath: string, suiteNameOrFile: string): EvalSuite {
  const cleaned = suiteNameOrFile.trim();
  if (!cleaned || cleaned.includes('/') || cleaned.includes('\\') || cleaned.includes('..') || cleaned.includes('\0')) {
    throw new Error(`Invalid eval suite name "${suiteNameOrFile}".`);
  }
  const evalsDir = resolveEvalsDir(workspacePath);
  if (!evalsDir) {
    throw new Error('Workspace does not contain a .brain/evals directory.');
  }
  const fileName = cleaned.endsWith('.json') ? cleaned : `${cleaned}.json`;
  const target = resolve(evalsDir, fileName);
  if (!target.startsWith(`${evalsDir}${sep}`) || !existsSync(target)) {
    throw new Error(`Eval suite "${fileName}" not found.`);
  }
  const realTarget = realpathSync(target);
  if (!realTarget.startsWith(`${evalsDir}${sep}`)) {
    throw new Error('Refusing eval suite access outside workspace jail.');
  }
  return parseEvalSuiteJson(readFileSync(realTarget, 'utf8'), realTarget);
}

async function countWorktreeDiffLines(cwd: string): Promise<number> {
  try {
    const snap = await readWorktreeDiff(cwd);
    let count = 0;
    if (snap.diff) {
      for (const line of snap.diff.split('\n')) {
        if ((line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---'))) {
          count += 1;
        }
      }
    }
    return count;
  } catch {
    return 0;
  }
}

async function cleanupBranchBestEffort(repoPath: string, branchName: string): Promise<void> {
  try {
    await runFile('git', ['-C', resolve(repoPath), 'branch', '-D', branchName], { timeout: 10_000 });
  } catch {
    // Best-effort cleanup.
  }
}

function buildLeaderboard(
  contenders: readonly EvalContenderSpec[],
  results: readonly EvalCellResult[],
): EvalContenderSummary[] {
  const summaries: EvalContenderSummary[] = contenders.map((c) => {
    const mine = results.filter((r) => r.contenderId === c.id);
    const total = mine.length;
    const passed = mine.filter((r) => r.pass).length;
    const totalAttempts = mine.reduce((acc, r) => acc + r.attempts, 0);
    const totalDurationMs = mine.reduce((acc, r) => acc + r.durationMs, 0);
    const totalTokens = mine.reduce((acc, r) => acc + r.totalTokens, 0);
    const totalEstimatedCostUsd =
      Math.round(mine.reduce((acc, r) => acc + r.estimatedCostUsd, 0) * 100_000) / 100_000;
    const totalDiffLines = mine.reduce((acc, r) => acc + r.diffLines, 0);
    return {
      rank: 0,
      contenderId: c.id,
      label: c.label,
      agentId: c.agentId,
      model: c.model ?? null,
      effort: c.effort,
      passed,
      total,
      passRate: total > 0 ? passed / total : 0,
      avgAttempts: total > 0 ? Math.round((totalAttempts / total) * 100) / 100 : 0,
      totalDurationMs,
      totalTokens,
      totalEstimatedCostUsd,
      totalDiffLines,
    };
  });

  summaries.sort((a, b) => {
    if (b.passRate !== a.passRate) return b.passRate - a.passRate;
    if (a.totalEstimatedCostUsd !== b.totalEstimatedCostUsd) {
      return a.totalEstimatedCostUsd - b.totalEstimatedCostUsd;
    }
    if (a.totalDurationMs !== b.totalDurationMs) return a.totalDurationMs - b.totalDurationMs;
    if (a.totalTokens !== b.totalTokens) return a.totalTokens - b.totalTokens;
    return a.contenderId.localeCompare(b.contenderId);
  });

  return summaries.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}

/**
 * Executes a deterministic multi-contender benchmark suite across isolated git worktrees
 * (when available) and produces per-cell metrics + ranked leaderboard.
 */
export async function runEvalSuite(params: RunEvalSuiteParams): Promise<EvalRunReport> {
  const startedAt = Date.now();
  const repoRoot = resolve(params.workspacePath);
  const canUseWorktree = params.useWorktrees !== false && (await isGitRepo(repoRoot));
  const worktreesRoot =
    params.worktreesRoot ?? join(repoRoot, '.brain', 'tmp', 'eval-worktrees');
  const verifier = params.runVerify ?? runVerificationSuite;
  const runStamp = `eval-${String(startedAt)}`;
  const results: EvalCellResult[] = [];

  for (let cIdx = 0; cIdx < params.suite.contenders.length; cIdx += 1) {
    const contender = params.suite.contenders[cIdx];
    if (!contender) continue;

    for (let tIdx = 0; tIdx < params.suite.tasks.length; tIdx += 1) {
      const task = params.suite.tasks[tIdx];
      if (!task) continue;

      if (params.signal?.aborted) {
        break;
      }

      params.onProgress?.({
        contenderId: contender.id,
        taskId: task.id,
        phase: 'starting',
      });

      const cellStart = Date.now();
      let worktreePath: string | null = null;
      let branchName: string | null = null;
      let execCwd = repoRoot;
      let pass = false;
      let attempts = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let cachedTokens = 0;
      let lastChecks: OrchVerificationCheck[] = [];
      let errorMsg: string | undefined;

      try {
        if (canUseWorktree) {
          const wt = await createTaskWorktree({
            repoPath: repoRoot,
            worktreesRoot,
            runId: runStamp,
            taskId: `c${String(cIdx)}t${String(tIdx)}`,
            title: `${contender.agentId}-${task.id}`,
          });
          worktreePath = wt.worktreePath;
          branchName = wt.branchName;
          execCwd = wt.worktreePath;
        }

        const verifyCfg = buildVerifyConfigFromCommands({
          commands: task.verifyCommands,
          maxRetries: Math.max(0, task.maxAttempts - 1),
          timeoutMs: task.timeoutMs,
          onlyWhenDirty: false,
        });

        let currentPrompt = task.prompt;
        let sessionId: string | undefined;

        for (let attempt = 1; attempt <= task.maxAttempts; attempt += 1) {
          if (params.signal?.aborted) {
            errorMsg = 'Evaluation aborted.';
            break;
          }
          attempts = attempt;

          const workerResult = await params.runWorker({
            agent: contender.agentId,
            prompt: currentPrompt,
            cwd: execCwd,
            ...(contender.model !== undefined ? { model: contender.model } : {}),
            effort: contender.effort,
            permissionMode: task.permissionMode,
            ...(sessionId !== undefined ? { sessionId } : {}),
            timeoutMs: task.timeoutMs,
            ...(params.signal !== undefined ? { signal: params.signal } : {}),
          });

          if (workerResult.sessionId) {
            sessionId = workerResult.sessionId;
          }
          if (workerResult.usage) {
            inputTokens += workerResult.usage.inputTokens;
            outputTokens += workerResult.usage.outputTokens;
            cachedTokens += workerResult.usage.cachedTokens;
          }

          if (workerResult.exitCode !== 0) {
            errorMsg = workerResult.stderr.trim() || `Worker exited with code ${String(workerResult.exitCode)}.`;
          }

          if (verifyCfg) {
            const verifyRes = await verifier({
              cwd: execCwd,
              commands: verifyCfg.commands,
              ...(params.signal !== undefined ? { signal: params.signal } : {}),
            });
            lastChecks = verifyRes.checks;
            if (verifyRes.passed) {
              pass = true;
              errorMsg = undefined;
              break;
            }
            if (attempt < task.maxAttempts) {
              currentPrompt = buildVerificationRetryPrompt({
                attempt,
                maxRetries: task.maxAttempts - 1,
                checks: verifyRes.checks,
              });
            }
          } else if (workerResult.exitCode === 0) {
            pass = true;
            break;
          }
        }
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
      }

      const diffLines = await countWorktreeDiffLines(execCwd);

      if (worktreePath) {
        await removeTaskWorktree(repoRoot, worktreePath);
      }
      if (branchName) {
        await cleanupBranchBestEffort(repoRoot, branchName);
      }

      const totalTokens = inputTokens + outputTokens + cachedTokens;
      const estimatedCostUsd = estimateEvalCostUsd(contender.agentId, contender.model, {
        inputTokens,
        outputTokens,
        cachedTokens,
      });

      const cell: EvalCellResult = {
        contenderId: contender.id,
        agentId: contender.agentId,
        model: contender.model ?? null,
        effort: contender.effort,
        taskId: task.id,
        pass,
        attempts,
        durationMs: Math.max(0, Date.now() - cellStart),
        inputTokens,
        outputTokens,
        cachedTokens,
        totalTokens,
        estimatedCostUsd,
        diffLines,
        checks: lastChecks,
        ...(errorMsg !== undefined ? { error: errorMsg } : {}),
      };
      results.push(cell);

      params.onProgress?.({
        contenderId: contender.id,
        taskId: task.id,
        phase: 'finished',
        result: cell,
      });
    }
  }

  const finishedAt = Date.now();
  return {
    suiteName: params.suite.name,
    startedAt,
    finishedAt,
    totalDurationMs: Math.max(0, finishedAt - startedAt),
    results,
    leaderboard: buildLeaderboard(params.suite.contenders, results),
  };
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatDurationShort(ms: number): string {
  if (ms < 1_000) return `${String(ms)}ms`;
  return `${(ms / 1_000).toFixed(1)}s`;
}

/** Formats an `EvalRunReport` as a clean GitHub-Flavored Markdown leaderboard + task matrix. */
export function formatEvalLeaderboardMarkdown(report: EvalRunReport): string {
  const lines: string[] = [
    `# Eval Leaderboard — ${report.suiteName}`,
    '',
    '| Rank | Contender | Agent / Model | Pass Rate | Avg Attempts | Duration | Tokens | Est. Cost | Diff Lines |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const row of report.leaderboard) {
    const pct = `${String(Math.round(row.passRate * 100))}% (${String(row.passed)}/${String(row.total)})`;
    const agentCol = row.model ? `${row.agentId} / ${row.model}` : row.agentId;
    lines.push(
      `| #${String(row.rank)} | ${escapeMarkdownCell(row.label)} | ${escapeMarkdownCell(agentCol)} | ${pct} | ${row.avgAttempts.toFixed(2)} | ${formatDurationShort(row.totalDurationMs)} | ${String(row.totalTokens)} | $${row.totalEstimatedCostUsd.toFixed(4)} | ${String(row.totalDiffLines)} |`,
    );
  }

  const taskIds = Array.from(new Set(report.results.map((r) => r.taskId)));
  if (taskIds.length > 0 && report.leaderboard.length > 0) {
    lines.push(
      '',
      '## Per-Task Matrix',
      '',
      `| Contender | ${taskIds.map(escapeMarkdownCell).join(' | ')} |`,
      `| --- | ${taskIds.map(() => '---').join(' | ')} |`,
    );
    for (const row of report.leaderboard) {
      const cells = taskIds.map((taskId) => {
        const res = report.results.find(
          (r) => r.contenderId === row.contenderId && r.taskId === taskId,
        );
        if (!res) return '—';
        return res.pass
          ? `PASS (${String(res.attempts)})`
          : `FAIL (${String(res.attempts)})`;
      });
      lines.push(`| ${escapeMarkdownCell(row.label)} | ${cells.join(' | ')} |`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Formats an `EvalRunReport` leaderboard as RFC-4180 CSV. */
export function formatEvalLeaderboardCsv(report: EvalRunReport): string {
  const headers = [
    'rank',
    'contender_id',
    'label',
    'agent_id',
    'model',
    'effort',
    'passed',
    'total',
    'pass_rate',
    'avg_attempts',
    'total_duration_ms',
    'total_tokens',
    'estimated_cost_usd',
    'total_diff_lines',
  ];
  const rows: string[] = [headers.join(',')];
  for (const row of report.leaderboard) {
    rows.push(
      [
        String(row.rank),
        row.contenderId,
        row.label,
        row.agentId,
        row.model ?? '',
        row.effort,
        String(row.passed),
        String(row.total),
        row.passRate.toFixed(4),
        row.avgAttempts.toFixed(2),
        String(row.totalDurationMs),
        String(row.totalTokens),
        row.totalEstimatedCostUsd.toFixed(5),
        String(row.totalDiffLines),
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return `${rows.join('\n')}\n`;
}
