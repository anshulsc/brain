import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { array, boolean, literal, number, object, string, union } from 'zod';
import type { CliAgentId, CliWorkerRequest, CliWorkerResult } from '../../../shared/ipc/cli.js';
import { runCliWorker } from '../ai/cli/registry.js';
import { captureGitCheckpoint, type CapturedGitCheckpoint } from './checkpoints.js';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 15_000;
const GH_TIMEOUT_MS = 20_000;
const MAX_FAILED_CHECK_LOG_BYTES = 32_768;
const MAX_BUGBOT_DIFF_CHARS = 80_000;
const MAX_BUGBOT_FINDINGS = 50;

export interface CommandExecOptions {
  cwd: string;
  timeout?: number;
  maxBuffer?: number;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: CommandExecOptions,
) => Promise<{ stdout: string; stderr: string }>;

const defaultRunner: CommandRunner = async (command, args, options) => {
  const res = await execFileAsync(command, [...args], {
    cwd: options.cwd,
    timeout: options.timeout ?? GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? 4_000_000,
    encoding: 'utf8',
  });
  return { stdout: res.stdout, stderr: res.stderr };
};

export interface GitFileStatusEntry {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export interface GitStatusDetailed {
  workspacePath: string;
  isGitRepo: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: GitFileStatusEntry[];
  unstaged: GitFileStatusEntry[];
  untracked: GitFileStatusEntry[];
  conflicted: GitFileStatusEntry[];
  clean: boolean;
}

export interface GitCommitResult {
  commitSha: string;
  branch: string | null;
  summary: string;
}

export interface GitDiscardResult {
  discarded: true;
  path: string;
  wasUntracked: boolean;
  backupCheckpoint: CapturedGitCheckpoint;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  commitSha: string;
  upstream: string | null;
  subject: string;
}

export interface GitStashResult {
  changed: boolean;
  summary: string;
}

export interface GhAuthStatus {
  available: boolean;
  authenticated: boolean;
  summary: string;
}

export interface GitPrCheckItem {
  name: string;
  status: string;
  conclusion: string;
  detailsUrl: string;
  runId: string | null;
}

export interface GitPrReviewComment {
  author: string;
  body: string;
  path: string;
  line: number | null;
}

export interface GitPrReviewThread {
  id: string;
  isResolved: boolean;
  path: string;
  line: number | null;
  comments: GitPrReviewComment[];
}

export interface GitPrStatus {
  number: number;
  title: string;
  state: string;
  url: string;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  checks: GitPrCheckItem[];
  reviewThreads: GitPrReviewThread[];
}

export interface CreatePrInput {
  title: string;
  body: string;
  draft?: boolean;
  base?: string;
}

export interface CreatePrResult {
  url: string;
  number: number | null;
  title: string;
}

export interface FailedCheckLogsResult {
  runId: string;
  logs: string;
  truncated: boolean;
}

export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  state: string;
  url: string;
  labels: string[];
  author: string;
  updatedAt: string;
  commentCount: number;
}

export type BugBotSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface BugBotFinding {
  file: string;
  line: number;
  severity: BugBotSeverity;
  title: string;
  explanation: string;
  suggestedFix: string;
}

export interface BugBotParseResult {
  ok: boolean;
  findings: BugBotFinding[];
  error?: string;
}

export interface RunBugBotReviewInput {
  workspacePath: string;
  authorAgentId?: CliAgentId;
  reviewerAgentId?: CliAgentId;
  reviewerModel?: string;
  contextNotes?: string;
}

export type BugBotWorkerRunner = (request: CliWorkerRequest) => Promise<CliWorkerResult>;

export interface RunBugBotReviewOptions extends Omit<RunBugBotReviewInput, 'workspacePath'> {
  commandRunner?: CommandRunner;
  workerRunner?: BugBotWorkerRunner;
  signal?: AbortSignal;
}

export interface BugBotReviewResult {
  reviewerAgentId: CliAgentId;
  reviewerModel: string | null;
  findings: BugBotFinding[];
  diffChars: number;
  diffTruncated: boolean;
}

// ── Validation helpers ───────────────────────────────────────────────────────

function assertValidWorkspace(workspacePath: string): string {
  const root = resolve(workspacePath);
  if (!existsSync(root)) {
    throw new Error(`Workspace path does not exist: ${root}`);
  }
  return root;
}

function normalizeJailedRelPath(workspaceRoot: string, relPath: string): string {
  const trimmed = relPath.trim();
  const cleaned = trimmed.replace(/\/+$/, '');
  if (!cleaned || cleaned === '.' || cleaned.includes('\0') || cleaned.startsWith('-') || isAbsolute(trimmed)) {
    throw new Error(`Invalid relative path: ${relPath}`);
  }
  const full = resolve(workspaceRoot, cleaned);
  if (!full.startsWith(`${workspaceRoot}${sep}`)) {
    throw new Error('Path escapes workspace root.');
  }

  const realRoot = realpathSync(workspaceRoot);
  let existingAncestor = full;
  while (!existsSync(existingAncestor) && existingAncestor !== workspaceRoot) {
    existingAncestor = dirname(existingAncestor);
  }
  const realAncestor = realpathSync(existingAncestor);
  if (realAncestor !== realRoot && !realAncestor.startsWith(`${realRoot}${sep}`)) {
    throw new Error('Symlink escapes workspace root.');
  }
  if (existsSync(full) && lstatSync(full).isSymbolicLink()) {
    const target = realpathSync(full);
    if (target !== realRoot && !target.startsWith(`${realRoot}${sep}`)) {
      throw new Error('Symlink escapes workspace root.');
    }
  }
  return cleaned;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function assertSafeBranchName(name: string): string {
  const trimmed = name.trim();
  if (
    !trimmed ||
    trimmed.length > 120 ||
    trimmed.startsWith('-') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('.lock') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    trimmed.includes('//') ||
    /[\s~^:?*[\\]/.test(trimmed) ||
    hasControlCharacters(trimmed)
  ) {
    throw new Error(`Invalid git branch name: ${name}`);
  }
  return trimmed;
}

function assertSafeRef(ref: string): string {
  const trimmed = ref.trim();
  if (
    !trimmed ||
    trimmed.length > 120 ||
    trimmed.startsWith('-') ||
    hasControlCharacters(trimmed)
  ) {
    throw new Error(`Invalid git ref: ${ref}`);
  }
  return trimmed;
}

async function runGit(
  root: string,
  args: readonly string[],
  runner: CommandRunner = defaultRunner,
  timeout = GIT_TIMEOUT_MS,
): Promise<string> {
  const { stdout } = await runner('git', ['-C', root, ...args], {
    cwd: root,
    timeout,
    maxBuffer: 4_000_000,
  });
  return stdout;
}

// ── Git Workbench Operations ─────────────────────────────────────────────────

function parseBranchHeader(header: string): {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
} {
  const raw = header.replace(/^##\s*/, '').trim();
  if (!raw || raw.startsWith('HEAD (no branch)')) {
    return { branch: null, upstream: null, ahead: 0, behind: 0 };
  }
  if (raw.startsWith('No commits yet on ')) {
    return {
      branch: raw.slice('No commits yet on '.length).trim() || null,
      upstream: null,
      ahead: 0,
      behind: 0,
    };
  }

  let branchPart = raw;
  let ahead = 0;
  let behind = 0;
  const bracketMatch = /\s+\[([^\]]+)\]$/.exec(raw);
  if (bracketMatch?.[1]) {
    branchPart = raw.slice(0, bracketMatch.index).trim();
    const aheadMatch = /ahead\s+(\d+)/.exec(bracketMatch[1]);
    const behindMatch = /behind\s+(\d+)/.exec(bracketMatch[1]);
    if (aheadMatch?.[1]) ahead = Number.parseInt(aheadMatch[1], 10);
    if (behindMatch?.[1]) behind = Number.parseInt(behindMatch[1], 10);
  }

  const dots = branchPart.indexOf('...');
  if (dots !== -1) {
    return {
      branch: branchPart.slice(0, dots).trim() || null,
      upstream: branchPart.slice(dots + 3).trim() || null,
      ahead,
      behind,
    };
  }
  return { branch: branchPart || null, upstream: null, ahead, behind };
}

export async function gitStatusDetailed(
  workspacePath: string,
  runner: CommandRunner = defaultRunner,
): Promise<GitStatusDetailed> {
  const root = assertValidWorkspace(workspacePath);
  try {
    const inside = (await runGit(root, ['rev-parse', '--is-inside-work-tree'], runner, 5_000)).trim();
    if (inside !== 'true') {
      return {
        workspacePath: root,
        isGitRepo: false,
        branch: null,
        upstream: null,
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        untracked: [],
        conflicted: [],
        clean: true,
      };
    }
  } catch {
    return {
      workspacePath: root,
      isGitRepo: false,
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicted: [],
      clean: true,
    };
  }

  const raw = await runGit(root, ['status', '--porcelain=v1', '-b', '-uall', '-z'], runner);
  const tokens = raw.split('\0');
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;

  const staged: GitFileStatusEntry[] = [];
  const unstaged: GitFileStatusEntry[] = [];
  const untracked: GitFileStatusEntry[] = [];
  const conflicted: GitFileStatusEntry[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    if (token.startsWith('## ')) {
      const parsed = parseBranchHeader(token);
      branch = parsed.branch;
      upstream = parsed.upstream;
      ahead = parsed.ahead;
      behind = parsed.behind;
      continue;
    }
    if (token.length < 4) continue;
    const x = token[0] ?? ' ';
    const y = token[1] ?? ' ';
    const path = token.slice(3);
    let originalPath: string | undefined;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const orig = tokens[i + 1];
      if (orig) {
        originalPath = orig;
        i += 1;
      }
    }

    const isUntracked = x === '?' && y === '?';
    const isIgnored = x === '!' && y === '!';
    if (isIgnored) continue;

    const isConflicted =
      x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
    const isStaged = !isUntracked && !isConflicted && x !== ' ';
    const isUnstaged = !isUntracked && !isConflicted && y !== ' ';

    const entry: GitFileStatusEntry = {
      path,
      ...(originalPath !== undefined ? { originalPath } : {}),
      indexStatus: x,
      worktreeStatus: y,
      staged: isStaged,
      unstaged: isUnstaged,
      untracked: isUntracked,
      conflicted: isConflicted,
    };

    if (isConflicted) conflicted.push(entry);
    else if (isUntracked) untracked.push(entry);
    else {
      if (isStaged) staged.push(entry);
      if (isUnstaged) unstaged.push(entry);
    }
  }

  return {
    workspacePath: root,
    isGitRepo: true,
    branch,
    upstream,
    ahead,
    behind,
    staged,
    unstaged,
    untracked,
    conflicted,
    clean:
      staged.length === 0 &&
      unstaged.length === 0 &&
      untracked.length === 0 &&
      conflicted.length === 0,
  };
}

export async function stageFiles(
  workspacePath: string,
  relPaths: readonly string[],
  runner: CommandRunner = defaultRunner,
): Promise<GitStatusDetailed> {
  const root = assertValidWorkspace(workspacePath);
  const paths = relPaths.map((p) => normalizeJailedRelPath(root, p));
  if (paths.length > 0) {
    await runGit(root, ['add', '--', ...paths], runner);
  }
  return gitStatusDetailed(root, runner);
}

export async function unstageFiles(
  workspacePath: string,
  relPaths: readonly string[],
  runner: CommandRunner = defaultRunner,
): Promise<GitStatusDetailed> {
  const root = assertValidWorkspace(workspacePath);
  const paths = relPaths.map((p) => normalizeJailedRelPath(root, p));
  if (paths.length > 0) {
    try {
      await runGit(root, ['reset', 'HEAD', '--', ...paths], runner);
    } catch {
      // Unborn HEAD (first commit not yet made) falls back to `git rm --cached`.
      await runGit(root, ['rm', '--cached', '--quiet', '--', ...paths], runner);
    }
  }
  return gitStatusDetailed(root, runner);
}

/**
 * Safely discards working-tree edits or removes an untracked file inside the workspace,
 * capturing a hidden safety backup checkpoint beforehand whenever HEAD exists.
 */
export async function discardFile(
  workspacePath: string,
  relPath: string,
  runner: CommandRunner = defaultRunner,
): Promise<GitDiscardResult> {
  const root = assertValidWorkspace(workspacePath);
  const cleaned = normalizeJailedRelPath(root, relPath);

  const backupCheckpoint = await captureGitCheckpoint({
    cwd: root,
    runId: 'git-workbench',
    checkpointId: `pre-discard-${randomUUID().slice(0, 8)}`,
    label: `Backup before discarding ${cleaned}`,
  });
  if (!backupCheckpoint) {
    throw new Error('Could not create a safety backup checkpoint; no files were discarded.');
  }

  const statusLine = (await runGit(root, ['status', '--porcelain=v1', '--', cleaned], runner)).trim();
  const isUntracked = statusLine.startsWith('?? ');
  if (isUntracked) {
    const full = resolve(root, cleaned);
    if (full !== root && full.startsWith(`${root}${sep}`) && existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
    }
    return {
      discarded: true,
      path: cleaned,
      wasUntracked: true,
      backupCheckpoint,
    };
  }

  await runGit(root, ['checkout', '--', cleaned], runner);
  return {
    discarded: true,
    path: cleaned,
    wasUntracked: false,
    backupCheckpoint,
  };
}

export async function commitChanges(
  workspacePath: string,
  message: string,
  runner: CommandRunner = defaultRunner,
): Promise<GitCommitResult> {
  const root = assertValidWorkspace(workspacePath);
  const trimmed = message.trim();
  if (!trimmed) {
    throw new Error('Commit message must not be empty.');
  }
  if (trimmed.length > 10_000) {
    throw new Error('Commit message exceeds 10,000 characters.');
  }
  const out = await runGit(root, ['commit', '-m', trimmed], runner);
  const [shaRaw, branchRaw] = await Promise.all([
    runGit(root, ['rev-parse', 'HEAD'], runner),
    runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'], runner).catch(() => ''),
  ]);
  return {
    commitSha: shaRaw.trim(),
    branch: branchRaw.trim() || null,
    summary: out.trim().split('\n')[0] ?? 'Committed changes.',
  };
}

export async function listBranches(
  workspacePath: string,
  runner: CommandRunner = defaultRunner,
): Promise<GitBranchInfo[]> {
  const root = assertValidWorkspace(workspacePath);
  const out = await runGit(
    root,
    [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(HEAD)\t%(refname:short)\t%(objectname:short)\t%(upstream:short)\t%(contents:subject)',
      'refs/heads',
    ],
    runner,
  );
  const branches: GitBranchInfo[] = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [headMark, name, commitSha, upstream, ...rest] = line.split('\t');
    if (!name) continue;
    branches.push({
      name: name.trim(),
      current: headMark?.trim() === '*',
      commitSha: commitSha?.trim() ?? '',
      upstream: upstream?.trim() || null,
      subject: rest.join('\t').trim(),
    });
  }
  return branches;
}

export async function checkoutBranch(
  workspacePath: string,
  branchName: string,
  runner: CommandRunner = defaultRunner,
): Promise<{ branch: string }> {
  const root = assertValidWorkspace(workspacePath);
  const safeName = assertSafeBranchName(branchName);
  await runGit(root, ['checkout', safeName], runner);
  return { branch: safeName };
}

export async function createBranch(
  workspacePath: string,
  branchName: string,
  startPoint?: string,
  runner: CommandRunner = defaultRunner,
): Promise<{ branch: string }> {
  const root = assertValidWorkspace(workspacePath);
  const safeName = assertSafeBranchName(branchName);
  const args = ['checkout', '-b', safeName];
  if (startPoint !== undefined && startPoint.trim()) {
    args.push(assertSafeRef(startPoint));
  }
  await runGit(root, args, runner);
  return { branch: safeName };
}

export async function stashPush(
  workspacePath: string,
  options?: { message?: string; includeUntracked?: boolean },
  runner: CommandRunner = defaultRunner,
): Promise<GitStashResult> {
  const root = assertValidWorkspace(workspacePath);
  const args = ['stash', 'push'];
  if (options?.includeUntracked) args.push('-u');
  const msg = options?.message?.trim();
  if (msg) args.push('-m', msg.slice(0, 200));
  const out = (await runGit(root, args, runner)).trim();
  const changed = !out.includes('No local changes to save');
  return { changed, summary: out || (changed ? 'Saved working tree to stash.' : 'No local changes to stash.') };
}

export async function stashPop(
  workspacePath: string,
  stashRef?: string,
  runner: CommandRunner = defaultRunner,
): Promise<GitStashResult> {
  const root = assertValidWorkspace(workspacePath);
  const args = ['stash', 'pop'];
  if (stashRef !== undefined && stashRef.trim()) {
    const trimmed = stashRef.trim();
    if (!/^stash@\{\d+\}$/.test(trimmed)) {
      throw new Error(`Invalid stash reference: ${stashRef}`);
    }
    args.push(trimmed);
  }
  const out = (await runGit(root, args, runner)).trim();
  return { changed: true, summary: out.split('\n')[0] ?? 'Applied and dropped stash.' };
}

// ── GitHub CLI (`gh`) PR, CI & Issues Operations ─────────────────────────────

let cachedGhAuth: GhAuthStatus | null = null;

export function resetGhAuthCache(): void {
  cachedGhAuth = null;
}

export async function checkGhAuth(
  workspacePath: string,
  options?: { force?: boolean; runner?: CommandRunner },
): Promise<GhAuthStatus> {
  const runner = options?.runner ?? defaultRunner;
  if (!options?.force && runner === defaultRunner && cachedGhAuth) {
    return cachedGhAuth;
  }
  const root = assertValidWorkspace(workspacePath);
  try {
    const { stdout, stderr } = await runner('gh', ['auth', 'status'], {
      cwd: root,
      timeout: 8_000,
    });
    const status: GhAuthStatus = {
      available: true,
      authenticated: true,
      summary: (stdout || stderr).trim().split('\n')[0] ?? 'Authenticated with GitHub CLI.',
    };
    if (runner === defaultRunner) cachedGhAuth = status;
    return status;
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? (err as { code?: string | number }).code
        : undefined;
    const missing = code === 'ENOENT';
    const status: GhAuthStatus = {
      available: !missing,
      authenticated: false,
      summary: missing
        ? 'GitHub CLI (`gh`) is not installed.'
        : 'GitHub CLI is installed but not authenticated. Run `gh auth login`.',
    };
    if (runner === defaultRunner) cachedGhAuth = status;
    return status;
  }
}

const ghCheckSchema = object({
  name: string().optional(),
  context: string().optional(),
  status: string().optional(),
  state: string().optional(),
  conclusion: string().nullable().optional(),
  detailsUrl: string().optional(),
  targetUrl: string().optional(),
});

const ghReviewCommentSchema = object({
  body: string().optional(),
  path: string().optional(),
  line: number().nullable().optional(),
  author: object({ login: string().optional() }).nullable().optional(),
});

const ghReviewThreadSchema = object({
  id: string().optional(),
  isResolved: boolean().optional(),
  path: string().optional(),
  line: number().nullable().optional(),
  comments: union([
    array(ghReviewCommentSchema),
    object({ nodes: array(ghReviewCommentSchema).optional() }),
  ]).optional(),
});

const ghPrViewSchema = object({
  number: number().int().positive(),
  title: string(),
  state: string(),
  url: string(),
  isDraft: boolean().optional(),
  headRefName: string().optional(),
  baseRefName: string().optional(),
  statusCheckRollup: array(ghCheckSchema).optional(),
  reviewThreads: union([
    array(ghReviewThreadSchema),
    object({ nodes: array(ghReviewThreadSchema).optional() }),
  ]).optional(),
});

function extractRunIdFromUrl(url: string): string | null {
  const match = /\/actions\/runs\/(\d+)/.exec(url);
  return match?.[1] ?? null;
}

export async function getPrStatus(
  workspacePath: string,
  runner: CommandRunner = defaultRunner,
): Promise<GitPrStatus | null> {
  const root = assertValidWorkspace(workspacePath);
  let stdout: string;
  try {
    const res = await runner(
      'gh',
      [
        'pr',
        'view',
        '--json',
        'number,title,state,url,isDraft,headRefName,baseRefName,statusCheckRollup,reviewThreads',
      ],
      { cwd: root, timeout: GH_TIMEOUT_MS, maxBuffer: 2_000_000 },
    );
    stdout = res.stdout;
  } catch {
    return null;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stdout);
  } catch {
    return null;
  }

  const validated = ghPrViewSchema.safeParse(parsedJson);
  if (!validated.success) return null;
  const data = validated.data;

  const checks: GitPrCheckItem[] = (data.statusCheckRollup ?? []).map((item) => {
    const detailsUrl = item.detailsUrl ?? item.targetUrl ?? '';
    return {
      name: item.name ?? item.context ?? 'Check',
      status: item.status ?? item.state ?? 'UNKNOWN',
      conclusion: item.conclusion ?? '',
      detailsUrl,
      runId: extractRunIdFromUrl(detailsUrl),
    };
  });

  const rawThreads = Array.isArray(data.reviewThreads)
    ? data.reviewThreads
    : (data.reviewThreads?.nodes ?? []);

  const reviewThreads: GitPrReviewThread[] = rawThreads.map((thread, index) => {
    const rawComments = Array.isArray(thread.comments)
      ? thread.comments
      : (thread.comments?.nodes ?? []);
    const comments: GitPrReviewComment[] = rawComments.map((c) => ({
      author: c.author?.login ?? 'reviewer',
      body: c.body ?? '',
      path: c.path ?? thread.path ?? '',
      line: c.line ?? thread.line ?? null,
    }));
    return {
      id: thread.id ?? `thread_${String(index)}`,
      isResolved: thread.isResolved === true,
      path: thread.path ?? comments[0]?.path ?? '',
      line: thread.line ?? comments[0]?.line ?? null,
      comments,
    };
  });

  return {
    number: data.number,
    title: data.title,
    state: data.state,
    url: data.url,
    isDraft: data.isDraft === true,
    headRefName: data.headRefName ?? '',
    baseRefName: data.baseRefName ?? '',
    checks,
    reviewThreads,
  };
}

export async function getUnresolvedPrReviewThreads(
  workspacePath: string,
  runner: CommandRunner = defaultRunner,
): Promise<GitPrReviewThread[]> {
  const pullRequest = await getPrStatus(workspacePath, runner);
  return pullRequest?.reviewThreads.filter((thread) => !thread.isResolved) ?? [];
}

export async function createPr(
  workspacePath: string,
  input: CreatePrInput,
  runner: CommandRunner = defaultRunner,
): Promise<CreatePrResult> {
  const root = assertValidWorkspace(workspacePath);
  const title = input.title.trim();
  if (!title) throw new Error('PR title must not be empty.');

  const args = ['pr', 'create', '--title', title, '--body', input.body.trim()];
  if (input.draft) args.push('--draft');
  if (input.base?.trim()) args.push('--base', assertSafeBranchName(input.base));

  const { stdout } = await runner('gh', args, { cwd: root, timeout: GH_TIMEOUT_MS });
  const url =
    stdout
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.startsWith('https://')) ?? stdout.trim();
  const numMatch = /\/pull\/(\d+)/.exec(url);
  return {
    url,
    number: numMatch?.[1] ? Number.parseInt(numMatch[1], 10) : null,
    title,
  };
}

/** Fetches failing GitHub Actions logs for a workflow `runId`, strictly capped at 32 KiB. */
export async function fetchFailedCheckLogs(
  workspacePath: string,
  runId: string,
  runner: CommandRunner = defaultRunner,
): Promise<FailedCheckLogsResult> {
  const root = assertValidWorkspace(workspacePath);
  const cleanId = runId.trim();
  if (!/^\d{1,20}$/.test(cleanId)) {
    throw new Error(`Invalid GitHub Actions run ID: ${runId}`);
  }
  const { stdout, stderr } = await runner('gh', ['run', 'view', cleanId, '--log-failed'], {
    cwd: root,
    timeout: GH_TIMEOUT_MS,
    maxBuffer: 4_000_000,
  });
  const combined = (stdout || stderr).trim();
  const byteLen = Buffer.byteLength(combined, 'utf8');
  if (byteLen <= MAX_FAILED_CHECK_LOG_BYTES) {
    return { runId: cleanId, logs: combined, truncated: false };
  }
  // Keep the tail (where assertion failures and stack traces live), aligned to UTF-8 safely.
  const buf = Buffer.from(combined, 'utf8');
  const sliced = buf.subarray(buf.length - MAX_FAILED_CHECK_LOG_BYTES).toString('utf8');
  const firstNl = sliced.indexOf('\n');
  const cleanTail = firstNl !== -1 && firstNl < sliced.length - 1 ? sliced.slice(firstNl + 1) : sliced;
  return {
    runId: cleanId,
    logs: cleanTail,
    truncated: true,
  };
}

const ghIssueSchema = object({
  number: number().int().positive(),
  title: string(),
  body: string().optional(),
  state: string().optional(),
  url: string(),
  labels: array(object({ name: string() })).optional(),
  author: object({ login: string().optional() }).nullable().optional(),
  updatedAt: string().optional(),
  comments: union([array(object({ body: string().optional() })), number()]).optional(),
});

const ghIssueListSchema = array(ghIssueSchema);

export interface ListGitHubIssuesOptions {
  state?: 'open' | 'closed' | 'all';
  limit?: number;
  labels?: readonly string[];
}

export async function listGitHubIssues(
  workspacePath: string,
  options?: ListGitHubIssuesOptions,
  runner: CommandRunner = defaultRunner,
): Promise<GitHubIssue[]> {
  const root = assertValidWorkspace(workspacePath);
  const state = options?.state ?? 'open';
  const limit = Math.max(1, Math.min(100, Math.floor(options?.limit ?? 50)));
  const args = [
    'issue',
    'list',
    '--state',
    state,
    '--limit',
    String(limit),
    '--json',
    'number,title,body,state,url,labels,author,updatedAt,comments',
  ];
  for (const label of options?.labels ?? []) {
    const trimmed = label.trim();
    if (trimmed && !trimmed.startsWith('-')) args.push('--label', trimmed);
  }

  const { stdout } = await runner('gh', args, {
    cwd: root,
    timeout: GH_TIMEOUT_MS,
    maxBuffer: 4_000_000,
  });

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stdout);
  } catch {
    throw new Error('Failed to parse JSON output from `gh issue list`.');
  }

  const validated = ghIssueListSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new Error('Invalid GitHub issues response shape from `gh`.');
  }

  return validated.data.map((issue) => ({
    number: issue.number,
    title: issue.title,
    body: issue.body ?? '',
    state: issue.state ?? state.toUpperCase(),
    url: issue.url,
    labels: (issue.labels ?? []).map((l) => l.name),
    author: issue.author?.login ?? 'unknown',
    updatedAt: issue.updatedAt ?? '',
    commentCount:
      typeof issue.comments === 'number'
        ? issue.comments
        : Array.isArray(issue.comments)
          ? issue.comments.length
          : 0,
  }));
}

// ── Local BugBot Independent Diff Reviewer & AI Commit Prompt ────────────────

export const bugBotSeveritySchema = union([
  literal('critical'),
  literal('high'),
  literal('medium'),
  literal('low'),
  literal('info'),
]);

export const bugBotFindingSchema = object({
  file: string()
    .trim()
    .min(1)
    .max(300)
    .refine(
      (file) =>
        !isAbsolute(file) &&
        !/^[a-zA-Z]:[\\/]/.test(file) &&
        !file.includes('\\') &&
        !file.includes('\0') &&
        file.split('/').every((part) => part !== '..' && part !== ''),
      'Finding file must be a normalized workspace-relative path.',
    ),
  line: number().int().min(1).max(1_000_000),
  severity: bugBotSeveritySchema,
  title: string().trim().min(1).max(200),
  explanation: string().trim().min(1).max(4_000),
  suggestedFix: string().trim().max(4_000),
}).strict();

export const bugBotResponseSchema = object({
  findings: array(bugBotFindingSchema).max(MAX_BUGBOT_FINDINGS),
}).strict();

export function buildBugBotReviewPrompt(params: {
  diff: string;
  workspacePath?: string;
  contextNotes?: string;
  maxDiffChars?: number;
}): string {
  const limit = Math.max(1_000, params.maxDiffChars ?? MAX_BUGBOT_DIFF_CHARS);
  const diffBody =
    params.diff.length > limit
      ? `${params.diff.slice(0, limit)}\n\n[diff truncated at ${String(limit)} chars]`
      : params.diff;

  const lines = [
    'You are BugBot, an independent read-only code reviewer inspecting a unified git diff.',
    'Identify real bugs, security vulnerabilities, race conditions, resource leaks, broken edge cases, or type/runtime regressions.',
    'Ignore trivial style preferences. If no real issues exist, return {"findings":[]}.',
    '',
    'Respond ONLY with a single valid JSON object matching this exact schema (no prose outside JSON):',
    '```json',
    '{',
    '  "findings": [',
    '    {',
    '      "file": "relative/path/to/file.ts",',
    '      "line": 42,',
    '      "severity": "critical" | "high" | "medium" | "low" | "info",',
    '      "title": "Concise issue summary",',
    '      "explanation": "Why this is a bug and when it triggers.",',
    '      "suggestedFix": "Concrete minimal fix."',
    '    }',
    '  ]',
    '}',
    '```',
  ];

  if (params.workspacePath) {
    lines.push('', `Workspace: ${params.workspacePath}`);
  }
  if (params.contextNotes?.trim()) {
    lines.push('', 'Additional context:', params.contextNotes.trim().slice(0, 2_000));
  }
  lines.push('', 'Unified diff to review:', '```diff', diffBody, '```');
  return lines.join('\n');
}

function extractJsonCandidates(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const candidates: string[] = [trimmed];

  const fenceRegex = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  let match = fenceRegex.exec(trimmed);
  while (match) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
    match = fenceRegex.exec(trimmed);
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  return candidates;
}

/**
 * Strictly parses and Zod-validates BugBot JSON output into typed findings.
 * Accepts raw JSON, fenced ```json blocks, or JSON embedded inside commentary.
 */
export function parseBugBotResponse(rawOutput: string): BugBotParseResult {
  const candidates = extractJsonCandidates(rawOutput);
  if (candidates.length === 0) {
    return { ok: false, findings: [], error: 'BugBot returned empty output.' };
  }

  let lastValidationError = 'No valid JSON object found in BugBot output.';
  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    const result = bugBotResponseSchema.safeParse(parsed);
    if (result.success) {
      return { ok: true, findings: result.data.findings };
    }
    const issue = result.error.issues[0];
    lastValidationError = issue
      ? `BugBot schema mismatch at "${issue.path.join('.')}": ${issue.message}`
      : 'BugBot output failed schema validation.';
  }

  return { ok: false, findings: [], error: lastValidationError };
}

const BUGBOT_REVIEWER_PRIORITY: readonly CliAgentId[] = [
  'claude',
  'codex',
  'kimi',
  'gemini',
  'opencode',
  'antigravity',
];

export function selectBugBotReviewer(
  authorAgentId?: CliAgentId,
  requestedAgentId?: CliAgentId,
): CliAgentId {
  if (requestedAgentId && requestedAgentId !== authorAgentId) return requestedAgentId;
  const independent = BUGBOT_REVIEWER_PRIORITY.find((agentId) => agentId !== authorAgentId);
  if (!independent) throw new Error('No independent BugBot reviewer is available.');
  return independent;
}

function appendUntrackedDiffs(root: string, status: GitStatusDetailed): string[] {
  const sections: string[] = [];
  for (const entry of status.untracked) {
    const full = resolve(root, entry.path);
    try {
      if (!full.startsWith(`${root}${sep}`) || !statSync(full).isFile()) continue;
      if (statSync(full).size > 100_000) {
        sections.push(`diff --git a/${entry.path} b/${entry.path}\n[untracked file exceeds 100,000 bytes and was omitted]`);
        continue;
      }
      const contents = readFileSync(full);
      if (contents.subarray(0, 4_096).includes(0)) {
        sections.push(`diff --git a/${entry.path} b/${entry.path}\n[binary untracked file omitted]`);
        continue;
      }
      const lines = contents.toString('utf8').split('\n');
      sections.push([
        `diff --git a/${entry.path} b/${entry.path}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${entry.path}`,
        `@@ -0,0 +1,${String(lines.length)} @@`,
        ...lines.map((line) => `+${line}`),
      ].join('\n'));
    } catch {
      sections.push(`diff --git a/${entry.path} b/${entry.path}\n[untracked file could not be read]`);
    }
  }
  return sections;
}

async function collectBugBotDiff(root: string, runner: CommandRunner): Promise<string> {
  const status = await gitStatusDetailed(root, runner);
  if (!status.isGitRepo) throw new Error('BugBot review requires a git workspace.');
  const sections: string[] = [];
  try {
    await runGit(root, ['rev-parse', '--verify', 'HEAD'], runner);
    sections.push(await runGit(root, ['diff', '--no-color', 'HEAD', '--'], runner));
  } catch {
    sections.push(
      await runGit(root, ['diff', '--no-color', '--cached', '--'], runner),
      await runGit(root, ['diff', '--no-color', '--'], runner),
    );
  }
  sections.push(...appendUntrackedDiffs(root, status));
  return sections.filter((section) => section.trim()).join('\n');
}

export async function runBugBotReview(
  workspacePath: string,
  options: RunBugBotReviewOptions = {},
): Promise<BugBotReviewResult> {
  const root = assertValidWorkspace(workspacePath);
  const reviewerAgentId = selectBugBotReviewer(options.authorAgentId, options.reviewerAgentId);
  const reviewerModel = options.reviewerModel?.trim() || null;
  if (reviewerModel && reviewerModel.length > 200) throw new Error('BugBot model ID is too long.');
  const diff = await collectBugBotDiff(root, options.commandRunner ?? defaultRunner);
  const baseResult = {
    reviewerAgentId,
    reviewerModel,
    diffChars: diff.length,
    diffTruncated: diff.length > MAX_BUGBOT_DIFF_CHARS,
  };
  if (!diff.trim()) return { ...baseResult, findings: [] };

  const prompt = buildBugBotReviewPrompt({
    diff,
    workspacePath: root,
    ...(options.contextNotes !== undefined ? { contextNotes: options.contextNotes } : {}),
  });
  const output = await (options.workerRunner ?? runCliWorker)({
    agent: reviewerAgentId,
    prompt,
    cwd: root,
    permissionMode: 'read-only',
    sandbox: true,
    transport: 'cli',
    timeoutMs: 8 * 60_000,
    ...(reviewerModel ? { model: reviewerModel } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const parsed = parseBugBotResponse(output.text);
  if (!parsed.ok) throw new Error(parsed.error ?? 'BugBot returned invalid findings.');
  return { ...baseResult, findings: parsed.findings };
}

/** Builds a concise prompt for generating a conventional commit message from staged changes. */
export function buildAiCommitMessagePrompt(stagedDiff: string, maxChars = 16_000): string {
  const clipped =
    stagedDiff.length > maxChars
      ? `${stagedDiff.slice(0, maxChars)}\n\n[truncated]`
      : stagedDiff;
  return [
    'Write a concise conventional commit message (imperative subject ≤ 72 chars, optional short bullet body) for the staged diff below.',
    'Return ONLY the commit message text with no surrounding quotes or markdown fences.',
    '',
    clipped,
  ].join('\n');
}
