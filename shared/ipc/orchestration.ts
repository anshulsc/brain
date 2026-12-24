import type { CliAgentId, CliEffortLevel, CliPermissionMode } from './cli.js';

export type OrchPermissionMode = CliPermissionMode;
export type OrchRunStatus = 'active' | 'completed' | 'failed' | 'cancelled';
export type OrchTaskStatus =
  'pending' | 'ready' | 'dispatched' | 'blocked' | 'completed' | 'failed' | 'cancelled';
export type OrchDispatchStatus =
  'starting' | 'running' | 'waiting_gate' | 'settled' | 'failed' | 'stopped';
export type OrchWorktreeMode = 'none' | 'current' | 'new-branch';
export type OrchMessageKind =
  'worker_done' | 'question' | 'answer' | 'steer' | 'decision_gate' | 'escalation' | 'verification';
export type OrchGateStatus = 'pending' | 'approved' | 'rejected';
export type OrchDagConvergence = 'empty' | 'all-done' | 'stuck' | 'active';
export type OrchVerificationStatus = 'idle' | 'running' | 'passed' | 'failed';
export type OrchHookEvent =
  'PreDispatch' | 'PostTurn' | 'PreComplete' | 'OnGateOpened' | 'OnRateLimit';
export type OrchHookAction = 'deny' | 'gate' | 'warn';

export interface OrchHookTrace {
  event: OrchHookEvent;
  name: string;
  command: string;
  passed: boolean;
  exitCode: number;
  durationMs: number;
  outputTail: string;
  action: OrchHookAction;
  ranAt: number;
}

export interface OrchDispatchTelemetry {
  sandboxed: boolean;
  permissionMode: OrchPermissionMode;
  model: string | null;
  effort: CliEffortLevel;
  cwd: string;
  instructionFiles: string[];
  preamblePreview: string;
  contextLimitTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  turnsCount: number;
  lastTurnDurationMs: number | null;
  accountId: string | null;
  recipeApplied: string | null;
  hooks: OrchHookTrace[];
  updatedAt: number;
}

export interface OrchWorkspacePort {
  port: number;
  pid: number;
  processName: string;
  url: string;
  scope: 'workspace' | 'other';
  cwd?: string;
}

export interface OrchHandoffInput {
  dispatchId: string;
  targetAgentId: CliAgentId;
  targetModel?: string;
  note?: string;
}

export interface OrchForkInput {
  dispatchId: string;
  checkpointId?: string;
  newWorktree?: boolean;
  targetAgentId?: CliAgentId;
  note?: string;
}

export interface OrchAdoptBranchResult {
  sourceDispatchId: string;
  targetRepoPath: string;
  backupCheckpoint: OrchCheckpoint | null;
  removedUntracked: number;
}

export interface OrchVaultSearchQuery {
  query: string;
  agent?: CliAgentId;
  source?: 'brain' | 'external';
  workspacePath?: string;
  limit?: number;
}

export interface OrchVaultEntry {
  id: string;
  source: 'brain' | 'external';
  agentId: CliAgentId;
  title: string;
  workspacePath: string | null;
  branchName: string | null;
  runId: string | null;
  sessionId: string | null;
  messageCount: number;
  snippet: string;
  updatedAt: number;
}

export interface OrchVaultTurn {
  role: 'user' | 'assistant' | 'system' | 'tool';
  text: string;
}

export interface OrchVaultEntryDetail extends OrchVaultEntry {
  sourcePath: string | null;
  turns: OrchVaultTurn[];
  truncated: boolean;
}

export interface OrchScopedRule {
  id: string;
  slug: string;
  name: string;
  description: string;
  globs: string[];
  alwaysApply: boolean;
  body: string;
  source: 'workspace-brain' | 'workspace-cursor' | 'global';
  filePath: string;
  relPath: string;
  truncated: boolean;
}

export interface OrchWorkspaceSkill {
  id: string;
  name: string;
  description: string;
  body: string;
  source: 'workspace-brain' | 'workspace-claude' | 'global';
  filePath: string;
  relPath: string;
  truncated: boolean;
}

export interface OrchWorkspaceRulesAndSkills {
  rules: OrchScopedRule[];
  skills: OrchWorkspaceSkill[];
}

export interface OrchSaveWorkspaceRuleInput {
  slug: string;
  description?: string;
  globs?: string[];
  body: string;
  append?: boolean;
}

export interface OrchSavedWorkspaceRule {
  slug: string;
  filePath: string;
  relPath: string;
  created: boolean;
}

export interface OrchKnowledgeNodeSnapshot {
  id: string;
  type: string;
  title: string;
  summary?: string;
  body?: string;
  tags: string[];
  areas: string[];
  status?: string;
  updatedAt: number;
}

export interface OrchKnowledgeMemorySnapshot {
  id: string;
  text: string;
  category?: string;
  updatedAt: number;
}

export interface OrchKnowledgeSnapshot {
  updatedAt: number;
  nodes: OrchKnowledgeNodeSnapshot[];
  memories: OrchKnowledgeMemorySnapshot[];
}

export interface OrchMcpInboxDraft {
  id: string;
  title: string;
  type: string;
  tags: string[];
  body: string;
  createdAt: number;
}

export interface OrchMcpToolInfo {
  name: string;
  description: string;
}

export interface OrchMcpServerInfo {
  name: string;
  transport: 'stdio' | 'http';
  source: string;
  commandPreview: string;
  status: 'configured' | 'ready' | 'error';
  tools: OrchMcpToolInfo[];
  error?: string;
}

export interface OrchMcpToolCallResult {
  serverName: string;
  toolName: string;
  text: string;
  isError: boolean;
}

export interface OrchBrainMcpConfigInfo {
  serverScriptPath: string;
  snapshotPath: string;
  mcpJsonSnippet: string;
  nodeCount: number;
  memoryCount: number;
}

export interface OrchPtyCreateInput {
  workspacePath: string;
  /** Optional CLI agent to attach interactively (e.g. Chat -> PTY handoff). */
  agentId?: CliAgentId;
  /** Optional existing CLI session ID to resume interactively inside the PTY. */
  sessionId?: string;
  /** Optional initial command to run inside the interactive shell. */
  initialCommand?: string;
  cols?: number;
  rows?: number;
  title?: string;
}

export interface OrchPtySession {
  id: string;
  title: string;
  workspacePath: string;
  command: string;
  pid: number | null;
  alive: boolean;
  exitCode: number | null;
  agentId?: CliAgentId;
  sessionId?: string;
  createdAt: number;
}

export interface OrchPreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OrchPreviewOpenInput {
  tabId: string;
  url: string;
  bounds: OrchPreviewBounds;
}

export interface OrchPreviewAttachment {
  path: string;
  chip: string;
}

export type OrchPreviewAction =
  | { kind: 'navigate'; url: string }
  | { kind: 'back' }
  | { kind: 'forward' }
  | { kind: 'reload' }
  | { kind: 'design-mode'; enabled: boolean }
  | { kind: 'screenshot' }
  | { kind: 'wake' }
  | { kind: 'close' };

export interface OrchPreviewElementPick {
  url: string;
  tagName: string;
  id: string;
  className: string;
  selector: string;
  textSnippet: string;
  outerHTML: string;
  computedStyles: Record<string, string>;
  rect: { x: number; y: number; width: number; height: number };
  reactComponentHint?: string;
  screenshotDataUrl?: string;
  pickedAt: number;
}

export interface OrchPreviewState {
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  designMode: boolean;
  hibernated: boolean;
  screenshotDataUrl?: string;
  error?: string;
}

export interface OrchAutomation {
  id: string;
  name: string;
  cron: string;
  enabled: boolean;
  workspacePath: string | null;
  agentId: CliAgentId;
  model: string | null;
  permissionMode: OrchPermissionMode;
  prompt: string;
  botSlug: string;
  soulPath: string;
  memoryPath: string;
  lastRunAt: number | null;
  lastRunId: string | null;
  lastStatus: 'idle' | 'running' | 'succeeded' | 'failed';
  reviewedAt: number | null;
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface OrchAutomationInput {
  id?: string;
  name: string;
  cron: string;
  enabled: boolean;
  workspacePath?: string | null;
  agentId: CliAgentId;
  model?: string | null;
  permissionMode?: OrchPermissionMode;
  prompt: string;
  soulMarkdown?: string;
}

export type OrchDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface OrchFileDiagnostic {
  file: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  code: string | number;
  severity: OrchDiagnosticSeverity;
  message: string;
  source: string;
}

export interface OrchFileDiagnosticsResult {
  available: boolean;
  engine: string;
  diagnostics: OrchFileDiagnostic[];
  durationMs: number;
}

export interface OrchDaemonStatus {
  running: boolean;
  pid: number | null;
  socketPath: string;
  startedAt: number | null;
  runsCount: number;
  automationsCount: number;
  uptimeMs: number;
}

export type OrchPluginCapability =
  | 'workspace:read'
  | 'agent:launch'
  | 'graph:read'
  | 'hooks:register'
  | 'mcp:provide'
  | 'ui:command';

export interface OrchPluginCommand {
  id: string;
  title: string;
  description?: string;
}

export interface OrchPluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  source: string;
  dirPath: string;
  entry: string;
  declaredCapabilities: OrchPluginCapability[];
  grantedCapabilities: OrchPluginCapability[];
  enabled: boolean;
  commands: OrchPluginCommand[];
  error?: string;
}

export interface OrchPluginRunInput {
  pluginId: string;
  commandId: string;
  workspacePath: string | null;
  args?: Record<string, unknown>;
}

export interface OrchPluginRunResult {
  pluginId: string;
  commandId: string;
  ok: boolean;
  output: string;
  durationMs: number;
}

export interface OrchVerificationCheck {
  name: string;
  command: string;
  passed: boolean;
  exitCode: number;
  durationMs: number;
  outputTail: string;
}

export interface OrchVerificationState {
  status: OrchVerificationStatus;
  attempt: number;
  maxAttempts: number;
  checks: OrchVerificationCheck[];
  updatedAt: number;
}

export interface OrchCheckpoint {
  id: string;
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
  restoredAt: number | null;
  createdAt: number;
}

export interface OrchCheckpointRestoreResult {
  checkpoint: OrchCheckpoint;
  backupCheckpoint: OrchCheckpoint | null;
  removedUntracked: number;
  detail: OrchRunDetail;
}

export interface OrchRun {
  id: string;
  objective: string;
  repoPath: string | null;
  status: OrchRunStatus;
  budgetUsd?: number | null;
  createdAt: number;
  updatedAt: number;
}

export type OrchWorkerMode = 'plan' | 'architect' | 'code' | 'review' | 'debug';

export interface OrchQueuedPrompt {
  id: string;
  dispatchId: string;
  text: string;
  createdAt: number;
}

export interface OrchTask {
  id: string;
  runId: string;
  title: string;
  spec: string;
  deps: string[];
  agentId: CliAgentId;
  model: string | null;
  effort: CliEffortLevel;
  mode: OrchWorkerMode;
  permissionMode: OrchPermissionMode;
  worktreeMode: OrchWorktreeMode;
  status: OrchTaskStatus;
  outcome: 'succeeded' | 'failed' | null;
  summary: string | null;
  evidence: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface OrchDispatch {
  id: string;
  taskId: string;
  runId: string;
  agentId: CliAgentId;
  pid: number | null;
  sessionId: string | null;
  worktreePath: string | null;
  branchName: string | null;
  status: OrchDispatchStatus;
  lastOutputTail: string;
  verification: OrchVerificationState | null;
  telemetry: OrchDispatchTelemetry | null;
  createdAt: number;
  updatedAt: number;
}

export const ORCH_ACTIVITY_KINDS = [
  'user_delta',
  'assistant_delta',
  'tool_start',
  'tool_update',
  'tool_finish',
  'permission',
  'verification',
  'checkpoint',
  'status',
  'error',
  'outcome_unknown',
] as const;

export type OrchActivityKind = (typeof ORCH_ACTIVITY_KINDS)[number];

export function isOrchActivityKind(value: unknown): value is OrchActivityKind {
  return ORCH_ACTIVITY_KINDS.some((kind) => kind === value);
}

export interface OrchActivityToolPayload {
  toolCallId: string;
  title: string;
  toolKind: string;
  status: string;
  input: string | null;
  output: string | null;
  turnId: string;
}

interface OrchActivityBase {
  id: string;
  runId: string;
  sessionId: string | null;
  dispatchId: string;
  sequence: number;
  createdAt: number;
}

type OrchActivityBody =
  | { kind: 'user_delta' | 'assistant_delta'; payload: { delta: string; turnId: string } }
  | { kind: 'tool_start' | 'tool_update' | 'tool_finish'; payload: OrchActivityToolPayload }
  | {
      kind: 'permission';
      payload: {
        toolCallId: string | null;
        title: string;
        toolKind: string;
        outcome: 'approved' | 'rejected';
        optionId: string | null;
        turnId: string;
      };
    }
  | { kind: 'verification'; payload: { state: OrchVerificationState } }
  | {
      kind: 'checkpoint';
      payload: {
        checkpointId: string;
        action: 'created' | 'restored';
        turnIndex: number;
        label: string;
        commitSha: string;
      };
    }
  | {
      kind: 'status';
      payload: {
        status: OrchDispatchStatus;
        outcome: 'succeeded' | 'failed' | null;
        detail: string | null;
      };
    }
  | { kind: 'error'; payload: { message: string; turnId: string | null } }
  | {
      kind: 'outcome_unknown';
      payload: { reason: string; detail: string; toolCallId: string | null; turnId: string | null };
    };

export type OrchActivityEvent = OrchActivityBase & OrchActivityBody;
export type OrchActivityPayload = OrchActivityEvent['payload'];
export type OrchActivityEventInput = {
  id?: string;
  dispatchId: string;
  sessionId?: string | null;
  createdAt?: number;
} & OrchActivityBody;

export interface OrchMessage {
  id: string;
  runId: string;
  dispatchId: string | null;
  fromHandle: string;
  toHandle: string;
  kind: OrchMessageKind;
  subject: string;
  body: string;
  read: boolean;
  createdAt: number;
}

export interface OrchDecisionGate {
  id: string;
  runId: string;
  taskId: string;
  dispatchId: string;
  question: string;
  options: string[];
  status: OrchGateStatus;
  decision: string | null;
  createdAt: number;
  decidedAt: number | null;
}

export interface OrchRunDetail {
  run: OrchRun;
  tasks: OrchTask[];
  dispatches: OrchDispatch[];
  messages: OrchMessage[];
  gates: OrchDecisionGate[];
  checkpoints: OrchCheckpoint[];
  queuedPrompts: OrchQueuedPrompt[];
  convergence: OrchDagConvergence;
}

export interface OrchTaskSpecInput {
  id?: string;
  title: string;
  spec: string;
  deps?: string[];
  agentId: CliAgentId;
  model?: string;
  effort?: CliEffortLevel;
  mode?: OrchWorkerMode;
  permissionMode?: OrchPermissionMode;
  worktreeMode?: OrchWorktreeMode;
  /** Optional explicit verification commands overriding `.brain/verify.json`. */
  verifyCommands?: string[];
  /** Optional max auto-retry attempts on verification failure (0–5). */
  maxVerifyRetries?: number;
  /** Resume a native CLI session on the first dispatch instead of starting fresh. */
  resumeSessionId?: string;
}

export interface OrchCreateRunInput {
  objective: string;
  repoPath?: string;
  transport?: 'cli' | 'acp';
  budgetUsd?: number | null;
  tasks: OrchTaskSpecInput[];
}

export type OrchEvent =
  | { kind: 'run-updated'; runId: string }
  | { kind: 'run-deleted'; runId: string }
  | { kind: 'gate-opened'; runId: string; gateId: string }
  | { kind: 'dispatch-output'; runId: string; dispatchId: string; tail: string }
  | { kind: 'activity-event'; event: OrchActivityEvent }
  | { kind: 'workspace-changed'; workspacePath: string }
  | { kind: 'pty-output'; ptyId: string; chunk: string }
  | { kind: 'pty-exit'; ptyId: string; exitCode: number }
  | { kind: 'preview-state'; tabId: string; state: OrchPreviewState }
  | { kind: 'preview-element-picked'; tabId: string; element: OrchPreviewElementPick }
  | { kind: 'automations-changed' };

export interface OrchRepoSelection {
  path: string;
  name: string;
  isGitRepo: boolean;
  branch: string | null;
}

export interface OrchDiffSnapshot {
  worktreePath: string;
  branch: string | null;
  status: string;
  diff: string;
  truncated: boolean;
}

export interface OrchFileContent {
  path: string;
  content: string;
  truncated: boolean;
}

export type OrchGitStatusCode = 'M' | 'A' | 'D' | 'R' | 'U' | 'C';

export interface OrchTreeEntry {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  gitStatus?: OrchGitStatusCode;
}

export interface OrchWorkspaceFile {
  path: string;
  content: string;
  mtimeMs: number;
  size: number;
  truncated: boolean;
  binary: boolean;
}

export type OrchWriteFileResult =
  | { saved: true; mtimeMs: number; size: number }
  | { saved: false; conflict: true; diskContent: string; diskMtimeMs: number };

export interface OrchSearchMatch {
  path: string;
  line: number;
  column: number;
  text: string;
}

export interface OrchPdfOutlineItem {
  title: string;
  pageIndex: number;
  level: number;
}

export interface OrchPdfInfo {
  path: string;
  pageCount: number;
  title: string | null;
  author: string | null;
  size: number;
  outline: OrchPdfOutlineItem[];
}

export interface OrchPdfPageRender {
  pageIndex: number;
  pageCount: number;
  width: number;
  height: number;
  mimeType: string;
  imageBase64: string;
  text: string;
}

export type OrchSpecArtifactKind = 'requirements' | 'design' | 'tasks';

export interface OrchSpecParsedTask {
  key: string;
  title: string;
  completed: boolean;
  deps: string[];
  agentId?: CliAgentId;
  model?: string;
  permissionMode?: OrchPermissionMode;
  files: string[];
  details: string;
  lineIndex: number;
}

export interface OrchSpecTaskStats {
  total: number;
  completed: number;
  pending: number;
}

export interface OrchWorkspaceSpecSummary {
  slug: string;
  title: string;
  dirPath: string;
  relDir: string;
  hasRequirements: boolean;
  hasDesign: boolean;
  hasTasks: boolean;
  taskStats: OrchSpecTaskStats;
  updatedAt: number;
}

export interface OrchWorkspaceSpecDetail extends OrchWorkspaceSpecSummary {
  requirements: string;
  design: string;
  tasks: string;
  parsedTasks: OrchSpecParsedTask[];
}

export interface OrchCreateWorkspaceSpecInput {
  slug: string;
  title: string;
  summary?: string;
  sourceNodeTitle?: string;
  sourceNodeBody?: string;
}

export interface OrchWriteSpecArtifactResult {
  path: string;
  updatedAt: number;
}

export interface OrchCompileSpecOptions {
  defaultAgentId?: CliAgentId;
  defaultModel?: string;
  defaultPermissionMode?: OrchPermissionMode;
  defaultWorktreeMode?: OrchWorktreeMode;
  includeCompleted?: boolean;
}

export type OrchRepoLanguage =
  'typescript' | 'javascript' | 'python' | 'go' | 'rust' | 'swift' | 'other';
export type OrchRepoSymbolKind =
  | 'class'
  | 'interface'
  | 'type'
  | 'function'
  | 'method'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'protocol'
  | 'const';

export interface OrchRepoSymbol {
  name: string;
  kind: OrchRepoSymbolKind;
  line: number;
  signature: string;
  exported: boolean;
}

export interface OrchRankedRepoFile {
  path: string;
  score: number;
  symbolCount: number;
  symbols: OrchRepoSymbol[];
}

export interface OrchRepoMapOptions {
  focusFiles?: readonly string[];
  maxTokens?: number;
  refresh?: boolean;
}

export interface OrchRepoMapResult {
  rootHash: string;
  tokenBudget: number;
  estimatedTokens: number;
  totalFiles: number;
  includedFiles: number;
  markdown: string;
  rankedFiles: OrchRankedRepoFile[];
}

export interface OrchLspLocation {
  file: string;
  uri: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
}

export interface OrchLspHoverResult {
  contents: string;
  line?: number;
  col?: number;
  endLine?: number;
  endCol?: number;
}

export interface OrchGitFileStatusEntry {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export interface OrchGitStatusDetailed {
  workspacePath: string;
  isGitRepo: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: OrchGitFileStatusEntry[];
  unstaged: OrchGitFileStatusEntry[];
  untracked: OrchGitFileStatusEntry[];
  conflicted: OrchGitFileStatusEntry[];
  clean: boolean;
}

export interface OrchGitBranchInfo {
  name: string;
  current: boolean;
  commitSha: string;
  upstream: string | null;
  subject: string;
}

export interface OrchGitCommitResult {
  commitSha: string;
  branch: string | null;
  summary: string;
}

export interface OrchGitBackupCheckpoint {
  worktreePath: string;
  refName: string;
  commitSha: string;
  headSha: string;
  fileCount: number;
}

export interface OrchGitDiscardResult {
  discarded: true;
  path: string;
  wasUntracked: boolean;
  backupCheckpoint: OrchGitBackupCheckpoint;
}

export interface OrchGitStashResult {
  changed: boolean;
  summary: string;
}

export interface OrchGitStashPushOptions {
  message?: string;
  includeUntracked?: boolean;
}

export interface OrchGhAuthStatus {
  available: boolean;
  authenticated: boolean;
  summary: string;
}

export interface OrchGhAuthOptions {
  force?: boolean;
}

export interface OrchGitPrCheckItem {
  name: string;
  status: string;
  conclusion: string;
  detailsUrl: string;
  runId: string | null;
}

export interface OrchGitPrReviewComment {
  author: string;
  body: string;
  path: string;
  line: number | null;
}

export interface OrchGitPrReviewThread {
  id: string;
  isResolved: boolean;
  path: string;
  line: number | null;
  comments: OrchGitPrReviewComment[];
}

export interface OrchGitPrStatus {
  number: number;
  title: string;
  state: string;
  url: string;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  checks: OrchGitPrCheckItem[];
  reviewThreads: OrchGitPrReviewThread[];
}

export interface OrchCreatePrInput {
  title: string;
  body: string;
  draft?: boolean;
  base?: string;
}

export interface OrchCreatePrResult {
  url: string;
  number: number | null;
  title: string;
}

export interface OrchFailedCheckLogsResult {
  runId: string;
  logs: string;
  truncated: boolean;
}

export type OrchBugBotSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface OrchBugBotFinding {
  file: string;
  line: number;
  severity: OrchBugBotSeverity;
  title: string;
  explanation: string;
  suggestedFix: string;
}

export interface OrchRunBugBotReviewInput {
  workspacePath: string;
  authorAgentId?: CliAgentId;
  reviewerAgentId?: CliAgentId;
  reviewerModel?: string;
  contextNotes?: string;
}

export interface OrchBugBotReviewResult {
  reviewerAgentId: CliAgentId;
  reviewerModel: string | null;
  findings: OrchBugBotFinding[];
  diffChars: number;
  diffTruncated: boolean;
}

export interface OrchCheckpointDiff {
  repoPath: string;
  fromSha: string;
  toSha: string | null;
  diff: string;
  stat: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  truncated: boolean;
}

export interface OrchTokenUsage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

export interface OrchCostTotals extends OrchTokenUsage {
  estimatedCostUsd: number;
  unpricedDispatches: number;
}

export interface OrchCostAnalyticsFilter {
  runId?: string;
  workspacePath?: string;
  since?: number;
  until?: number;
}

export interface OrchCostBreakdown extends OrchCostTotals {
  key: string;
}

export interface OrchCostAnalytics extends OrchCostTotals {
  budgetUsd: number | null;
  daily: Array<OrchCostBreakdown & { day: string }>;
  models: Array<OrchCostBreakdown & { model: string }>;
  runs: Array<OrchCostBreakdown & { runId: string }>;
  workspaces: Array<OrchCostBreakdown & { workspacePath: string }>;
}

export type OrchHibernatableKind = 'preview' | 'pty' | 'lsp' | 'watcher';

export interface OrchHibernatedResourceStatus {
  id: string;
  kind: OrchHibernatableKind;
  label: string;
  hibernated: boolean;
  hibernatedAt: number | null;
  lastActiveAt: number;
  idleMs: number;
  busy: boolean;
  savedState: Record<string, unknown> | null;
}

export interface OrchHibernationMemoryUsage {
  rssBytes: number;
  rendererRssBytes: number | null;
  heapUsedBytes: number;
  heapTotalBytes: number;
}

export interface OrchHibernationStatusSnapshot {
  windowHidden: boolean;
  hiddenForMs: number;
  activeRunCount: number;
  hibernatedCount: number;
  resources: OrchHibernatedResourceStatus[];
  memoryUsage: OrchHibernationMemoryUsage;
}

export interface OrchBridge {
  pickRepo: () => Promise<OrchRepoSelection | null>;
  pickPdfFile: () => Promise<{ workspacePath: string; relPath: string } | null>;
  listWorkspaces: () => Promise<OrchRepoSelection[]>;
  removeWorkspace: (workspacePath: string) => Promise<boolean>;
  createRun: (input: OrchCreateRunInput) => Promise<OrchRunDetail>;
  listRuns: () => Promise<OrchRun[]>;
  getRun: (runId: string) => Promise<OrchRunDetail | null>;
  getActivitySince: (dispatchId: string, afterSequence?: number) => Promise<OrchActivityEvent[]>;
  getDiff: (dispatchId: string) => Promise<OrchDiffSnapshot | null>;
  getWorkspaceDiff: (workspacePath: string, relPath?: string) => Promise<OrchDiffSnapshot | null>;
  listFiles: (dispatchId: string) => Promise<string[]>;
  listTree: (workspacePath: string, showHidden?: boolean) => Promise<OrchTreeEntry[]>;
  watchWorkspace: (workspacePath: string | null) => Promise<boolean>;
  readFile: (dispatchId: string, relPath: string) => Promise<OrchFileContent | null>;
  readWorkspaceFile: (workspacePath: string, relPath: string) => Promise<OrchWorkspaceFile | null>;
  readPdfInfo: (workspacePath: string, relPath: string) => Promise<OrchPdfInfo | null>;
  renderPdfPage: (
    workspacePath: string,
    relPath: string,
    pageIndex: number,
    scale?: number,
  ) => Promise<OrchPdfPageRender | null>;
  openExternalPath: (workspacePath: string, relPath: string) => Promise<boolean>;
  writeWorkspaceFile: (
    workspacePath: string,
    relPath: string,
    content: string,
    expectedMtimeMs?: number,
  ) => Promise<OrchWriteFileResult>;
  createEntry: (workspacePath: string, relPath: string, kind: 'file' | 'dir') => Promise<boolean>;
  renameEntry: (workspacePath: string, oldRelPath: string, newRelPath: string) => Promise<boolean>;
  deleteEntry: (workspacePath: string, relPath: string) => Promise<boolean>;
  searchWorkspace: (workspacePath: string, query: string) => Promise<OrchSearchMatch[]>;
  revealWorktree: (dispatchId: string) => Promise<boolean>;
  revealPath: (workspacePath: string, relPath?: string) => Promise<boolean>;
  resolveGate: (
    gateId: string,
    approve: boolean,
    decision?: string,
  ) => Promise<OrchRunDetail | null>;
  steerDispatch: (dispatchId: string, message: string) => Promise<OrchRunDetail | null>;
  queueDispatchPrompt: (dispatchId: string, message: string) => Promise<OrchRunDetail | null>;
  cancelQueuedPrompt: (promptId: string) => Promise<OrchRunDetail | null>;
  approveTaskPlan: (dispatchId: string, model?: string) => Promise<OrchRunDetail | null>;
  handoffDispatch: (input: OrchHandoffInput) => Promise<OrchRunDetail>;
  forkDispatch: (input: OrchForkInput) => Promise<OrchRunDetail>;
  adoptWorktreeBranch: (dispatchId: string) => Promise<OrchAdoptBranchResult>;
  restoreCheckpoint: (checkpointId: string) => Promise<OrchCheckpointRestoreResult>;
  listWorkspacePorts: (workspacePath: string) => Promise<OrchWorkspacePort[]>;
  openLocalUrl: (url: string) => Promise<boolean>;
  searchSessionVault: (query: OrchVaultSearchQuery) => Promise<OrchVaultEntry[]>;
  getVaultEntry: (entryId: string) => Promise<OrchVaultEntryDetail | null>;
  syncKnowledgeSnapshot: (snapshot: OrchKnowledgeSnapshot) => Promise<{ ok: true }>;
  getBrainMcpInfo: () => Promise<OrchBrainMcpConfigInfo>;
  listMcpInbox: () => Promise<OrchMcpInboxDraft[]>;
  dismissMcpInbox: (draftId: string) => Promise<boolean>;
  listMcpServers: (
    workspacePath: string | null,
    probeTools?: boolean,
  ) => Promise<OrchMcpServerInfo[]>;
  callMcpTool: (params: {
    workspacePath: string | null;
    serverName: string;
    toolName: string;
    arguments?: Record<string, unknown>;
  }) => Promise<OrchMcpToolCallResult>;
  createPty: (input: OrchPtyCreateInput) => Promise<OrchPtySession>;
  writePty: (ptyId: string, data: string) => Promise<boolean>;
  resizePty: (ptyId: string, cols: number, rows: number) => Promise<boolean>;
  closePty: (ptyId: string) => Promise<boolean>;
  listPtys: () => Promise<OrchPtySession[]>;
  previewOpen: (input: OrchPreviewOpenInput) => Promise<OrchPreviewState>;
  previewBounds: (tabId: string, bounds: OrchPreviewBounds | null) => Promise<boolean>;
  previewAction: (tabId: string, action: OrchPreviewAction) => Promise<OrchPreviewState>;
  savePreviewAttachment: (workspacePath: string, dataUrl: string) => Promise<OrchPreviewAttachment>;
  listAutomations: () => Promise<OrchAutomation[]>;
  saveAutomation: (input: OrchAutomationInput) => Promise<OrchAutomation>;
  deleteAutomation: (id: string) => Promise<boolean>;
  runAutomationNow: (id: string) => Promise<OrchRunDetail | null>;
  reviewAutomation: (id: string) => Promise<boolean>;
  setNotificationsMuted: (muted: boolean) => Promise<boolean>;
  getFileDiagnostics: (
    workspacePath: string,
    relPath: string,
  ) => Promise<OrchFileDiagnosticsResult>;
  daemonControl: (action: 'status' | 'start' | 'stop') => Promise<OrchDaemonStatus>;
  listPlugins: (workspacePath: string | null) => Promise<OrchPluginInfo[]>;
  setPluginEnabled: (
    pluginId: string,
    enabled: boolean,
    grantedCapabilities: readonly OrchPluginCapability[],
  ) => Promise<OrchPluginInfo | null>;
  runPluginCommand: (input: OrchPluginRunInput) => Promise<OrchPluginRunResult>;
  listWorkspaceRulesAndSkills: (
    workspacePath: string | null,
  ) => Promise<OrchWorkspaceRulesAndSkills>;
  saveWorkspaceRule: (
    workspacePath: string,
    input: OrchSaveWorkspaceRuleInput,
  ) => Promise<OrchSavedWorkspaceRule>;
  updateTaskPermission: (
    runId: string,
    taskId: string,
    permissionMode: OrchPermissionMode,
  ) => Promise<OrchRunDetail | null>;
  cancelRun: (runId: string) => Promise<OrchRunDetail | null>;
  deleteRun: (runId: string) => Promise<boolean>;
  listWorkspaceSpecs: (workspacePath: string) => Promise<OrchWorkspaceSpecSummary[]>;
  readWorkspaceSpec: (
    workspacePath: string,
    slug: string,
  ) => Promise<OrchWorkspaceSpecDetail | null>;
  createWorkspaceSpec: (
    workspacePath: string,
    input: OrchCreateWorkspaceSpecInput,
  ) => Promise<OrchWorkspaceSpecDetail>;
  writeSpecArtifact: (
    workspacePath: string,
    slug: string,
    artifact: OrchSpecArtifactKind,
    content: string,
  ) => Promise<OrchWriteSpecArtifactResult>;
  deleteWorkspaceSpec: (workspacePath: string, slug: string) => Promise<boolean>;
  compileSpecToRunInput: (
    workspacePath: string,
    slug: string,
    options?: OrchCompileSpecOptions,
  ) => Promise<OrchCreateRunInput>;
  getWorkspaceRepoMap: (
    workspacePath: string,
    options?: OrchRepoMapOptions,
  ) => Promise<OrchRepoMapResult>;
  getFileDefinition: (
    workspacePath: string,
    relPath: string,
    line: number,
    character: number,
  ) => Promise<OrchLspLocation[]>;
  getFileHover: (
    workspacePath: string,
    relPath: string,
    line: number,
    character: number,
  ) => Promise<OrchLspHoverResult | null>;
  gitStatusDetailed: (workspacePath: string) => Promise<OrchGitStatusDetailed>;
  stageFiles: (
    workspacePath: string,
    relPaths: readonly string[],
  ) => Promise<OrchGitStatusDetailed>;
  unstageFiles: (
    workspacePath: string,
    relPaths: readonly string[],
  ) => Promise<OrchGitStatusDetailed>;
  discardFile: (workspacePath: string, relPath: string) => Promise<OrchGitDiscardResult>;
  commitChanges: (workspacePath: string, message: string) => Promise<OrchGitCommitResult>;
  listBranches: (workspacePath: string) => Promise<OrchGitBranchInfo[]>;
  checkoutBranch: (workspacePath: string, branchName: string) => Promise<{ branch: string }>;
  createBranch: (
    workspacePath: string,
    branchName: string,
    startPoint?: string,
  ) => Promise<{ branch: string }>;
  stashPush: (
    workspacePath: string,
    options?: OrchGitStashPushOptions,
  ) => Promise<OrchGitStashResult>;
  stashPop: (workspacePath: string, stashRef?: string) => Promise<OrchGitStashResult>;
  checkGhAuth: (workspacePath: string, options?: OrchGhAuthOptions) => Promise<OrchGhAuthStatus>;
  getPrStatus: (workspacePath: string) => Promise<OrchGitPrStatus | null>;
  createPr: (workspacePath: string, input: OrchCreatePrInput) => Promise<OrchCreatePrResult>;
  fetchFailedCheckLogs: (
    workspacePath: string,
    runId: string,
  ) => Promise<OrchFailedCheckLogsResult>;
  getUnresolvedPrReviewThreads: (workspacePath: string) => Promise<OrchGitPrReviewThread[]>;
  runBugBotReview: (input: OrchRunBugBotReviewInput) => Promise<OrchBugBotReviewResult>;
  getCheckpointDiff: (checkpointId: string) => Promise<OrchCheckpointDiff>;
  getCostAnalytics: (filter?: OrchCostAnalyticsFilter) => Promise<OrchCostAnalytics>;
  setRunBudget: (runId: string, budgetUsd: number | null) => Promise<boolean>;
  getHibernationStatus: () => Promise<OrchHibernationStatusSnapshot>;
  hibernateIdleResources: () => Promise<string[]>;
  wakeHibernatedResource: (resourceId: string) => Promise<Record<string, unknown> | null>;
  onEvent: (listener: (event: OrchEvent) => void) => () => void;
}

export const ORCH_CHANNELS = {
  pickRepo: 'brain:orch:pick-repo',
  pickPdfFile: 'brain:orch:pick-pdf-file',
  listWorkspaces: 'brain:orch:list-workspaces',
  removeWorkspace: 'brain:orch:remove-workspace',
  createRun: 'brain:orch:create-run',
  listRuns: 'brain:orch:list-runs',
  getRun: 'brain:orch:get-run',
  getActivitySince: 'brain:orch:get-activity-since',
  getDiff: 'brain:orch:get-diff',
  getWorkspaceDiff: 'brain:orch:get-workspace-diff',
  listFiles: 'brain:orch:list-files',
  listTree: 'brain:orch:list-tree',
  watchWorkspace: 'brain:orch:watch-workspace',
  readFile: 'brain:orch:read-file',
  readWorkspaceFile: 'brain:orch:read-workspace-file',
  readPdfInfo: 'brain:orch:read-pdf-info',
  renderPdfPage: 'brain:orch:render-pdf-page',
  openExternalPath: 'brain:orch:open-external-path',
  writeWorkspaceFile: 'brain:orch:write-workspace-file',
  createEntry: 'brain:orch:create-entry',
  renameEntry: 'brain:orch:rename-entry',
  deleteEntry: 'brain:orch:delete-entry',
  searchWorkspace: 'brain:orch:search-workspace',
  revealWorktree: 'brain:orch:reveal-worktree',
  revealPath: 'brain:orch:reveal-path',
  resolveGate: 'brain:orch:resolve-gate',
  steerDispatch: 'brain:orch:steer-dispatch',
  queueDispatchPrompt: 'brain:orch:queue-dispatch-prompt',
  cancelQueuedPrompt: 'brain:orch:cancel-queued-prompt',
  approveTaskPlan: 'brain:orch:approve-task-plan',
  handoffDispatch: 'brain:orch:handoff-dispatch',
  forkDispatch: 'brain:orch:fork-dispatch',
  adoptWorktreeBranch: 'brain:orch:adopt-worktree-branch',
  restoreCheckpoint: 'brain:orch:restore-checkpoint',
  listWorkspacePorts: 'brain:orch:list-workspace-ports',
  openLocalUrl: 'brain:orch:open-local-url',
  searchSessionVault: 'brain:orch:search-session-vault',
  getVaultEntry: 'brain:orch:get-vault-entry',
  syncKnowledgeSnapshot: 'brain:orch:sync-knowledge-snapshot',
  getBrainMcpInfo: 'brain:orch:get-brain-mcp-info',
  listMcpInbox: 'brain:orch:list-mcp-inbox',
  dismissMcpInbox: 'brain:orch:dismiss-mcp-inbox',
  listMcpServers: 'brain:orch:list-mcp-servers',
  callMcpTool: 'brain:orch:call-mcp-tool',
  createPty: 'brain:orch:create-pty',
  writePty: 'brain:orch:write-pty',
  resizePty: 'brain:orch:resize-pty',
  closePty: 'brain:orch:close-pty',
  listPtys: 'brain:orch:list-ptys',
  previewOpen: 'brain:orch:preview-open',
  previewBounds: 'brain:orch:preview-bounds',
  previewAction: 'brain:orch:preview-action',
  savePreviewAttachment: 'brain:orch:save-preview-attachment',
  listAutomations: 'brain:orch:list-automations',
  saveAutomation: 'brain:orch:save-automation',
  deleteAutomation: 'brain:orch:delete-automation',
  runAutomationNow: 'brain:orch:run-automation-now',
  reviewAutomation: 'brain:orch:review-automation',
  setNotificationsMuted: 'brain:orch:set-notifications-muted',
  getFileDiagnostics: 'brain:orch:get-file-diagnostics',
  daemonControl: 'brain:orch:daemon-control',
  listPlugins: 'brain:orch:list-plugins',
  setPluginEnabled: 'brain:orch:set-plugin-enabled',
  runPluginCommand: 'brain:orch:run-plugin-command',
  listWorkspaceRulesAndSkills: 'brain:orch:list-rules-skills',
  saveWorkspaceRule: 'brain:orch:save-workspace-rule',
  updateTaskPermission: 'brain:orch:update-task-permission',
  cancelRun: 'brain:orch:cancel-run',
  deleteRun: 'brain:orch:delete-run',
  listWorkspaceSpecs: 'brain:orch:list-workspace-specs',
  readWorkspaceSpec: 'brain:orch:read-workspace-spec',
  createWorkspaceSpec: 'brain:orch:create-workspace-spec',
  writeSpecArtifact: 'brain:orch:write-spec-artifact',
  deleteWorkspaceSpec: 'brain:orch:delete-workspace-spec',
  compileSpecToRunInput: 'brain:orch:compile-spec-to-run-input',
  getWorkspaceRepoMap: 'brain:orch:get-workspace-repo-map',
  getFileDefinition: 'brain:orch:get-file-definition',
  getFileHover: 'brain:orch:get-file-hover',
  gitStatusDetailed: 'brain:orch:git-status-detailed',
  stageFiles: 'brain:orch:stage-files',
  unstageFiles: 'brain:orch:unstage-files',
  discardFile: 'brain:orch:discard-file',
  commitChanges: 'brain:orch:commit-changes',
  listBranches: 'brain:orch:list-branches',
  checkoutBranch: 'brain:orch:checkout-branch',
  createBranch: 'brain:orch:create-branch',
  stashPush: 'brain:orch:stash-push',
  stashPop: 'brain:orch:stash-pop',
  checkGhAuth: 'brain:orch:check-gh-auth',
  getPrStatus: 'brain:orch:get-pr-status',
  createPr: 'brain:orch:create-pr',
  fetchFailedCheckLogs: 'brain:orch:fetch-failed-check-logs',
  getUnresolvedPrReviewThreads: 'brain:orch:get-unresolved-pr-review-threads',
  runBugBotReview: 'brain:orch:run-bugbot-review',
  getCheckpointDiff: 'brain:orch:get-checkpoint-diff',
  getCostAnalytics: 'brain:orch:get-cost-analytics',
  setRunBudget: 'brain:orch:set-run-budget',
  getHibernationStatus: 'brain:orch:get-hibernation-status',
  hibernateIdleResources: 'brain:orch:hibernate-idle-resources',
  wakeHibernatedResource: 'brain:orch:wake-hibernated-resource',
  event: 'brain:orch:event',
} as const;
