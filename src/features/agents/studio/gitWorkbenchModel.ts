import type { CliAgentId } from '@shared/ipc/cli';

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

export interface GitBranchInfo {
  name: string;
  current: boolean;
  commitSha: string;
  upstream: string | null;
  subject: string;
}

export interface GitCommitResult {
  commitSha: string;
  branch: string | null;
  summary: string;
}

export interface GitBackupCheckpoint {
  worktreePath: string;
  refName: string;
  commitSha: string;
  headSha: string;
  fileCount: number;
}

export interface GitDiscardResult {
  discarded: true;
  path: string;
  wasUntracked: boolean;
  backupCheckpoint: GitBackupCheckpoint;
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

export type BugBotSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface BugBotFinding {
  file: string;
  line: number;
  severity: BugBotSeverity;
  title: string;
  explanation: string;
  suggestedFix: string;
}

export interface RunBugBotReviewInput {
  workspacePath: string;
  authorAgentId?: CliAgentId;
  reviewerAgentId?: CliAgentId;
  reviewerModel?: string;
  contextNotes?: string;
}

export interface BugBotReviewResult {
  reviewerAgentId: CliAgentId;
  reviewerModel: string | null;
  findings: BugBotFinding[];
  diffChars: number;
  diffTruncated: boolean;
}

export interface GitWorkbenchApi {
  gitStatusDetailed: (workspacePath: string) => Promise<GitStatusDetailed>;
  stageFiles: (workspacePath: string, relPaths: readonly string[]) => Promise<GitStatusDetailed>;
  unstageFiles: (workspacePath: string, relPaths: readonly string[]) => Promise<GitStatusDetailed>;
  discardFile: (workspacePath: string, relPath: string) => Promise<GitDiscardResult>;
  commitChanges: (workspacePath: string, message: string) => Promise<GitCommitResult>;
  listBranches: (workspacePath: string) => Promise<GitBranchInfo[]>;
  checkoutBranch: (workspacePath: string, branchName: string) => Promise<{ branch: string }>;
  createBranch: (
    workspacePath: string,
    branchName: string,
    startPoint?: string,
  ) => Promise<{ branch: string }>;
  stashPush: (
    workspacePath: string,
    options?: { message?: string; includeUntracked?: boolean },
  ) => Promise<GitStashResult>;
  stashPop: (workspacePath: string, stashRef?: string) => Promise<GitStashResult>;
  checkGhAuth: (workspacePath: string, options?: { force?: boolean }) => Promise<GhAuthStatus>;
  getPrStatus: (workspacePath: string) => Promise<GitPrStatus | null>;
  createPr: (workspacePath: string, input: CreatePrInput) => Promise<CreatePrResult>;
  fetchFailedCheckLogs: (workspacePath: string, runId: string) => Promise<FailedCheckLogsResult>;
  getUnresolvedPrReviewThreads: (workspacePath: string) => Promise<GitPrReviewThread[]>;
  runBugBotReview: (input: RunBugBotReviewInput) => Promise<BugBotReviewResult>;
}

export function formatBugBotFindingPrompt(finding: BugBotFinding): string {
  return [
    `Address this independent BugBot ${finding.severity}-severity finding at \`${finding.file}:${String(finding.line)}\`:`,
    '',
    `**${finding.title}**`,
    finding.explanation,
    ...(finding.suggestedFix.trim() ? ['', `Suggested fix: ${finding.suggestedFix}`] : []),
    '',
    'Make the smallest correct change and run the relevant verification checks.',
  ].join('\n');
}

export function formatFailedCheckPrompt(checkName: string, runId: string, logs: string): string {
  return [
    `Fix the failing GitHub CI check "${checkName}" (Actions run ${runId}).`,
    'Inspect the repository, reproduce the failure where practical, make the smallest correct fix, and rerun relevant checks.',
    '',
    'Failed-check log tail:',
    '```text',
    logs.trim(),
    '```',
  ].join('\n');
}

export function formatPrReviewThreadPrompt(thread: GitPrReviewThread): string {
  const location = `${thread.path}${thread.line ? `:${String(thread.line)}` : ''}`;
  return [
    `Resolve the following unresolved GitHub review thread at \`${location}\` (thread ${thread.id}).`,
    'Address the reviewers\' concerns with focused changes and verification; do not merely mark the thread resolved.',
    '',
    ...thread.comments.flatMap((comment) => [
      `@${comment.author}:`,
      comment.body.trim(),
      '',
    ]),
  ].join('\n').trim();
}
