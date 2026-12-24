import { contextBridge, ipcRenderer } from 'electron';

// Sandboxed preloads are CommonJS and cannot import commands.ts, so this is a shape
// check only; the allowlist itself is `isDesktopCommand` on the receiving side.
const shape = /^(capture|new-node|palette|settings|shortcuts|assistant|go:\/[a-z/]*)$/;

ipcRenderer.on('brain:desktop-command', (_event, command: unknown) => {
  if (typeof command !== 'string' || !shape.test(command)) return;
  window.dispatchEvent(new CustomEvent('brain:desktop-command', { detail: command }));
});

// Validated assistant request/response calls (chat also streams its reply back) and one event
// subscription, nothing else
// (desktop/ai/types.ts — AiBridge). Each call is validated again in the main process,
// which is also the only place a key is ever read.
const deltaHandlers = new Map<string, (text: string) => void>();
ipcRenderer.on('brain:ai:delta', (_event, from: unknown, text: unknown) => {
  if (typeof from === 'string' && typeof text === 'string') deltaHandlers.get(from)?.(text);
});

contextBridge.exposeInMainWorld('brainAI', {
  status: () => ipcRenderer.invoke('brain:ai:status'),
  listCliAgents: () => ipcRenderer.invoke('brain:ai:list-cli-agents'),
  setKey: (provider: unknown, key: unknown) =>
    ipcRenderer.invoke('brain:ai:set-key', provider, key),
  accounts: () => ipcRenderer.invoke('brain:ai:accounts'),
  saveAccount: (input: unknown) => ipcRenderer.invoke('brain:ai:save-account', input),
  removeAccount: (accountId: unknown) => ipcRenderer.invoke('brain:ai:remove-account', accountId),
  selectAccount: (provider: unknown, accountId: unknown) =>
    ipcRenderer.invoke('brain:ai:select-account', provider, accountId),
  checkAccount: (accountId: unknown) => ipcRenderer.invoke('brain:ai:check-account', accountId),
  signInAccount: (accountId: unknown, options?: unknown) =>
    ipcRenderer.invoke('brain:ai:sign-in-account', accountId, options),
  loginState: () => ipcRenderer.invoke('brain:ai:login-state'),
  submitLoginCode: (flowId: unknown, code: unknown) =>
    ipcRenderer.invoke('brain:ai:submit-login-code', flowId, code),
  cancelLogin: (flowId: unknown) => ipcRenderer.invoke('brain:ai:cancel-login', flowId),
  antigravityAction: (action: unknown, arg?: unknown, options?: unknown) =>
    ipcRenderer.invoke('brain:ai:antigravity-action', action, arg, options),
  setAutoFailover: (enabled: unknown) => ipcRenderer.invoke('brain:ai:set-auto-failover', enabled),
  models: (provider: unknown) => ipcRenderer.invoke('brain:ai:models', provider),
  pickFiles: () => ipcRenderer.invoke('brain:ai:pick-files'),
  readFile: (name: unknown, base64: unknown) =>
    ipcRenderer.invoke('brain:ai:read-file', name, base64),
  chat: (request: unknown, onDelta?: (text: string) => void) => {
    // A reply streams back as events tagged with this call's id; only its own reach the caller.
    const id = `${String(Date.now())}-${String(Math.random()).slice(2)}`;
    if (onDelta) deltaHandlers.set(id, onDelta);
    return ipcRenderer.invoke('brain:ai:chat', request, id).finally(() => {
      deltaHandlers.delete(id);
    });
  },
  cancelChat: (runId: unknown) => ipcRenderer.invoke('brain:ai:cancel-chat', runId),
  fetchPage: (url: unknown) => ipcRenderer.invoke('brain:ai:fetch-page', url),
  search: (query: unknown) => ipcRenderer.invoke('brain:ai:search', query),
  readPdf: (url: unknown) => ipcRenderer.invoke('brain:ai:read-pdf', url),
  notes: (request: unknown) => ipcRenderer.invoke('brain:ai:notes', request),
  transcribe: (audio: unknown) => ipcRenderer.invoke('brain:ai:transcribe', audio),
  synthesize: (text: unknown, voice: unknown) =>
    ipcRenderer.invoke('brain:ai:synthesize', text, voice),
  liveStart: (request: unknown) => ipcRenderer.invoke('brain:ai:live-start', request),
  liveSend: (message: unknown) => ipcRenderer.invoke('brain:ai:live-send', message),
  liveStop: () => ipcRenderer.invoke('brain:ai:live-stop'),
  onLive: (listener: (event: unknown) => void) => {
    const receive = (_event: unknown, message: unknown): void => {
      listener(message);
    };
    ipcRenderer.on('brain:ai:live-event', receive);
    return () => {
      ipcRenderer.removeListener('brain:ai:live-event', receive);
    };
  },
  computerTask: (goal: unknown) => ipcRenderer.invoke('brain:ai:computer-task', goal),
  computerCancel: () => ipcRenderer.invoke('brain:ai:computer-cancel'),
  computerPermissions: () => ipcRenderer.invoke('brain:ai:computer-permissions'),
  computerSetup: () => ipcRenderer.invoke('brain:ai:computer-setup'),
});

// Narrow orchestration bridge for local multi-CLI DAG runs, worktree inspection, IDE files, and decision gates.
contextBridge.exposeInMainWorld('brainOrch', {
  pickRepo: () => ipcRenderer.invoke('brain:orch:pick-repo'),
  pickPdfFile: () => ipcRenderer.invoke('brain:orch:pick-pdf-file'),
  listWorkspaces: () => ipcRenderer.invoke('brain:orch:list-workspaces'),
  removeWorkspace: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:remove-workspace', workspacePath),
  createRun: (input: unknown) => ipcRenderer.invoke('brain:orch:create-run', input),
  listRuns: () => ipcRenderer.invoke('brain:orch:list-runs'),
  getRun: (runId: unknown) => ipcRenderer.invoke('brain:orch:get-run', runId),
  getActivitySince: (dispatchId: unknown, afterSequence?: unknown) =>
    ipcRenderer.invoke('brain:orch:get-activity-since', dispatchId, afterSequence),
  getDiff: (dispatchId: unknown) => ipcRenderer.invoke('brain:orch:get-diff', dispatchId),
  getWorkspaceDiff: (workspacePath: unknown, relPath?: unknown) =>
    ipcRenderer.invoke('brain:orch:get-workspace-diff', workspacePath, relPath),
  listFiles: (dispatchId: unknown) => ipcRenderer.invoke('brain:orch:list-files', dispatchId),
  listTree: (workspacePath: unknown, showHidden?: unknown) =>
    ipcRenderer.invoke('brain:orch:list-tree', workspacePath, showHidden),
  watchWorkspace: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:watch-workspace', workspacePath),
  readFile: (dispatchId: unknown, relPath: unknown) =>
    ipcRenderer.invoke('brain:orch:read-file', dispatchId, relPath),
  readWorkspaceFile: (workspacePath: unknown, relPath: unknown) =>
    ipcRenderer.invoke('brain:orch:read-workspace-file', workspacePath, relPath),
  readPdfInfo: (workspacePath: unknown, relPath: unknown) =>
    ipcRenderer.invoke('brain:orch:read-pdf-info', workspacePath, relPath),
  renderPdfPage: (workspacePath: unknown, relPath: unknown, pageIndex: unknown, scale?: unknown) =>
    ipcRenderer.invoke('brain:orch:render-pdf-page', workspacePath, relPath, pageIndex, scale),
  openExternalPath: (workspacePath: unknown, relPath: unknown) =>
    ipcRenderer.invoke('brain:orch:open-external-path', workspacePath, relPath),
  writeWorkspaceFile: (
    workspacePath: unknown,
    relPath: unknown,
    content: unknown,
    expectedMtimeMs?: unknown,
  ) =>
    ipcRenderer.invoke(
      'brain:orch:write-workspace-file',
      workspacePath,
      relPath,
      content,
      expectedMtimeMs,
    ),
  createEntry: (workspacePath: unknown, relPath: unknown, kind: unknown) =>
    ipcRenderer.invoke('brain:orch:create-entry', workspacePath, relPath, kind),
  renameEntry: (workspacePath: unknown, oldRelPath: unknown, newRelPath: unknown) =>
    ipcRenderer.invoke('brain:orch:rename-entry', workspacePath, oldRelPath, newRelPath),
  deleteEntry: (workspacePath: unknown, relPath: unknown) =>
    ipcRenderer.invoke('brain:orch:delete-entry', workspacePath, relPath),
  searchWorkspace: (workspacePath: unknown, query: unknown) =>
    ipcRenderer.invoke('brain:orch:search-workspace', workspacePath, query),
  revealWorktree: (dispatchId: unknown) =>
    ipcRenderer.invoke('brain:orch:reveal-worktree', dispatchId),
  revealPath: (workspacePath: unknown, relPath?: unknown) =>
    ipcRenderer.invoke('brain:orch:reveal-path', workspacePath, relPath),
  resolveGate: (gateId: unknown, approve: unknown, decision?: unknown) =>
    ipcRenderer.invoke('brain:orch:resolve-gate', gateId, approve, decision),
  steerDispatch: (dispatchId: unknown, message: unknown) =>
    ipcRenderer.invoke('brain:orch:steer-dispatch', dispatchId, message),
  queueDispatchPrompt: (dispatchId: unknown, message: unknown) =>
    ipcRenderer.invoke('brain:orch:queue-dispatch-prompt', dispatchId, message),
  cancelQueuedPrompt: (promptId: unknown) =>
    ipcRenderer.invoke('brain:orch:cancel-queued-prompt', promptId),
  approveTaskPlan: (dispatchId: unknown, model?: unknown) =>
    ipcRenderer.invoke('brain:orch:approve-task-plan', dispatchId, model),
  handoffDispatch: (input: unknown) => ipcRenderer.invoke('brain:orch:handoff-dispatch', input),
  forkDispatch: (input: unknown) => ipcRenderer.invoke('brain:orch:fork-dispatch', input),
  adoptWorktreeBranch: (dispatchId: unknown) =>
    ipcRenderer.invoke('brain:orch:adopt-worktree-branch', dispatchId),
  restoreCheckpoint: (checkpointId: unknown) =>
    ipcRenderer.invoke('brain:orch:restore-checkpoint', checkpointId),
  listWorkspacePorts: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:list-workspace-ports', workspacePath),
  openLocalUrl: (url: unknown) => ipcRenderer.invoke('brain:orch:open-local-url', url),
  searchSessionVault: (query: unknown) =>
    ipcRenderer.invoke('brain:orch:search-session-vault', query),
  getVaultEntry: (entryId: unknown) => ipcRenderer.invoke('brain:orch:get-vault-entry', entryId),
  syncKnowledgeSnapshot: (snapshot: unknown) =>
    ipcRenderer.invoke('brain:orch:sync-knowledge-snapshot', snapshot),
  getBrainMcpInfo: () => ipcRenderer.invoke('brain:orch:get-brain-mcp-info'),
  listMcpInbox: () => ipcRenderer.invoke('brain:orch:list-mcp-inbox'),
  dismissMcpInbox: (draftId: unknown) =>
    ipcRenderer.invoke('brain:orch:dismiss-mcp-inbox', draftId),
  listMcpServers: (workspacePath: unknown, probeTools?: unknown) =>
    ipcRenderer.invoke('brain:orch:list-mcp-servers', workspacePath, probeTools),
  callMcpTool: (params: unknown) => ipcRenderer.invoke('brain:orch:call-mcp-tool', params),
  createPty: (input: unknown) => ipcRenderer.invoke('brain:orch:create-pty', input),
  writePty: (ptyId: unknown, data: unknown) =>
    ipcRenderer.invoke('brain:orch:write-pty', ptyId, data),
  resizePty: (ptyId: unknown, cols: unknown, rows: unknown) =>
    ipcRenderer.invoke('brain:orch:resize-pty', ptyId, cols, rows),
  closePty: (ptyId: unknown) => ipcRenderer.invoke('brain:orch:close-pty', ptyId),
  listPtys: () => ipcRenderer.invoke('brain:orch:list-ptys'),
  previewOpen: (input: unknown) => ipcRenderer.invoke('brain:orch:preview-open', input),
  previewBounds: (tabId: unknown, bounds: unknown) =>
    ipcRenderer.invoke('brain:orch:preview-bounds', tabId, bounds),
  previewAction: (tabId: unknown, action: unknown) =>
    ipcRenderer.invoke('brain:orch:preview-action', tabId, action),
  savePreviewAttachment: (workspacePath: unknown, dataUrl: unknown) =>
    ipcRenderer.invoke('brain:orch:save-preview-attachment', workspacePath, dataUrl),
  listAutomations: () => ipcRenderer.invoke('brain:orch:list-automations'),
  saveAutomation: (input: unknown) => ipcRenderer.invoke('brain:orch:save-automation', input),
  deleteAutomation: (id: unknown) => ipcRenderer.invoke('brain:orch:delete-automation', id),
  runAutomationNow: (id: unknown) => ipcRenderer.invoke('brain:orch:run-automation-now', id),
  reviewAutomation: (id: unknown) => ipcRenderer.invoke('brain:orch:review-automation', id),
  setNotificationsMuted: (muted: unknown) =>
    ipcRenderer.invoke('brain:orch:set-notifications-muted', muted),
  getFileDiagnostics: (workspacePath: unknown, relPath: unknown) =>
    ipcRenderer.invoke('brain:orch:get-file-diagnostics', workspacePath, relPath),
  daemonControl: (action: unknown) => ipcRenderer.invoke('brain:orch:daemon-control', action),
  listPlugins: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:list-plugins', workspacePath),
  setPluginEnabled: (pluginId: unknown, enabled: unknown, grantedCapabilities: unknown) =>
    ipcRenderer.invoke('brain:orch:set-plugin-enabled', pluginId, enabled, grantedCapabilities),
  runPluginCommand: (input: unknown) => ipcRenderer.invoke('brain:orch:run-plugin-command', input),
  listWorkspaceRulesAndSkills: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:list-rules-skills', workspacePath),
  saveWorkspaceRule: (workspacePath: unknown, input: unknown) =>
    ipcRenderer.invoke('brain:orch:save-workspace-rule', workspacePath, input),
  updateTaskPermission: (runId: unknown, taskId: unknown, permissionMode: unknown) =>
    ipcRenderer.invoke('brain:orch:update-task-permission', runId, taskId, permissionMode),
  cancelRun: (runId: unknown) => ipcRenderer.invoke('brain:orch:cancel-run', runId),
  deleteRun: (runId: unknown) => ipcRenderer.invoke('brain:orch:delete-run', runId),
  listWorkspaceSpecs: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:list-workspace-specs', workspacePath),
  readWorkspaceSpec: (workspacePath: unknown, slug: unknown) =>
    ipcRenderer.invoke('brain:orch:read-workspace-spec', workspacePath, slug),
  createWorkspaceSpec: (workspacePath: unknown, input: unknown) =>
    ipcRenderer.invoke('brain:orch:create-workspace-spec', workspacePath, input),
  writeSpecArtifact: (workspacePath: unknown, slug: unknown, artifact: unknown, content: unknown) =>
    ipcRenderer.invoke('brain:orch:write-spec-artifact', workspacePath, slug, artifact, content),
  deleteWorkspaceSpec: (workspacePath: unknown, slug: unknown) =>
    ipcRenderer.invoke('brain:orch:delete-workspace-spec', workspacePath, slug),
  compileSpecToRunInput: (workspacePath: unknown, slug: unknown, options?: unknown) =>
    ipcRenderer.invoke('brain:orch:compile-spec-to-run-input', workspacePath, slug, options),
  getWorkspaceRepoMap: (workspacePath: unknown, options?: unknown) =>
    ipcRenderer.invoke('brain:orch:get-workspace-repo-map', workspacePath, options),
  getFileDefinition: (
    workspacePath: unknown,
    relPath: unknown,
    line: unknown,
    character: unknown,
  ) =>
    ipcRenderer.invoke('brain:orch:get-file-definition', workspacePath, relPath, line, character),
  getFileHover: (workspacePath: unknown, relPath: unknown, line: unknown, character: unknown) =>
    ipcRenderer.invoke('brain:orch:get-file-hover', workspacePath, relPath, line, character),
  gitStatusDetailed: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:git-status-detailed', workspacePath),
  stageFiles: (workspacePath: unknown, relPaths: unknown) =>
    ipcRenderer.invoke('brain:orch:stage-files', workspacePath, relPaths),
  unstageFiles: (workspacePath: unknown, relPaths: unknown) =>
    ipcRenderer.invoke('brain:orch:unstage-files', workspacePath, relPaths),
  discardFile: (workspacePath: unknown, relPath: unknown) =>
    ipcRenderer.invoke('brain:orch:discard-file', workspacePath, relPath),
  commitChanges: (workspacePath: unknown, message: unknown) =>
    ipcRenderer.invoke('brain:orch:commit-changes', workspacePath, message),
  listBranches: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:list-branches', workspacePath),
  checkoutBranch: (workspacePath: unknown, branchName: unknown) =>
    ipcRenderer.invoke('brain:orch:checkout-branch', workspacePath, branchName),
  createBranch: (workspacePath: unknown, branchName: unknown, startPoint?: unknown) =>
    ipcRenderer.invoke('brain:orch:create-branch', workspacePath, branchName, startPoint),
  stashPush: (workspacePath: unknown, options?: unknown) =>
    ipcRenderer.invoke('brain:orch:stash-push', workspacePath, options),
  stashPop: (workspacePath: unknown, stashRef?: unknown) =>
    ipcRenderer.invoke('brain:orch:stash-pop', workspacePath, stashRef),
  checkGhAuth: (workspacePath: unknown, options?: unknown) =>
    ipcRenderer.invoke('brain:orch:check-gh-auth', workspacePath, options),
  getPrStatus: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:get-pr-status', workspacePath),
  createPr: (workspacePath: unknown, input: unknown) =>
    ipcRenderer.invoke('brain:orch:create-pr', workspacePath, input),
  fetchFailedCheckLogs: (workspacePath: unknown, runId: unknown) =>
    ipcRenderer.invoke('brain:orch:fetch-failed-check-logs', workspacePath, runId),
  getUnresolvedPrReviewThreads: (workspacePath: unknown) =>
    ipcRenderer.invoke('brain:orch:get-unresolved-pr-review-threads', workspacePath),
  runBugBotReview: (input: unknown) => ipcRenderer.invoke('brain:orch:run-bugbot-review', input),
  getCheckpointDiff: (checkpointId: unknown) =>
    ipcRenderer.invoke('brain:orch:get-checkpoint-diff', checkpointId),
  getCostAnalytics: (filter?: unknown) =>
    ipcRenderer.invoke('brain:orch:get-cost-analytics', filter),
  setRunBudget: (runId: unknown, budgetUsd: unknown) =>
    ipcRenderer.invoke('brain:orch:set-run-budget', runId, budgetUsd),
  getHibernationStatus: () => ipcRenderer.invoke('brain:orch:get-hibernation-status'),
  hibernateIdleResources: () => ipcRenderer.invoke('brain:orch:hibernate-idle-resources'),
  wakeHibernatedResource: (resourceId: unknown) =>
    ipcRenderer.invoke('brain:orch:wake-hibernated-resource', resourceId),
  onEvent: (listener: (event: unknown) => void) => {
    const receive = (_event: unknown, message: unknown): void => {
      listener(message);
    };
    ipcRenderer.on('brain:orch:event', receive);
    return () => {
      ipcRenderer.removeListener('brain:orch:event', receive);
    };
  },
});

// The orb receives a projection of the one assistant session. The main process checks
// which window may publish state and which may issue commands before forwarding anything.
contextBridge.exposeInMainWorld('brainWidgets', {
  publish: (snapshot: unknown) => ipcRenderer.invoke('brain:widgets:publish', snapshot),
});

contextBridge.exposeInMainWorld('brainCalendar', {
  status: () => ipcRenderer.invoke('brain:calendar:status'),
  connectGoogle: (client: unknown) =>
    ipcRenderer.invoke('brain:calendar:connect-google', client),
  disconnectGoogle: () => ipcRenderer.invoke('brain:calendar:disconnect-google'),
  requestApple: () => ipcRenderer.invoke('brain:calendar:request-apple'),
  read: (range: unknown) => ipcRenderer.invoke('brain:calendar:read', range),
  setVisible: (calendarKey: unknown, visible: unknown) =>
    ipcRenderer.invoke('brain:calendar:set-visible', { calendarKey, visible }),
  preview: (mutation: unknown) => ipcRenderer.invoke('brain:calendar:preview', mutation),
  apply: (mutation: unknown) => ipcRenderer.invoke('brain:calendar:apply', mutation),
  onChanged: (listener: () => void) => {
    const receive = (): void => {
      listener();
    };
    ipcRenderer.on('brain:calendar:changed', receive);
    return () => {
      ipcRenderer.removeListener('brain:calendar:changed', receive);
    };
  },
});

contextBridge.exposeInMainWorld('brainHandsFree', {
  snapshot: () => ipcRenderer.invoke('brain:handsfree:snapshot'),
  bounds: () => ipcRenderer.invoke('brain:handsfree:bounds'),
  summon: () => ipcRenderer.invoke('brain:handsfree:summon'),
  orbMode: () => ipcRenderer.invoke('brain:handsfree:orb-mode'),
  ready: () => ipcRenderer.invoke('brain:handsfree:ready'),
  command: (command: unknown) => ipcRenderer.invoke('brain:handsfree:command', command),
  publish: (state: unknown) => ipcRenderer.invoke('brain:handsfree:publish', state),
  level: (level: unknown) => ipcRenderer.invoke('brain:handsfree:level', level),
  resize: (size: unknown) => ipcRenderer.invoke('brain:handsfree:resize', size),
  drag: (phase: unknown, x: unknown, y: unknown) =>
    ipcRenderer.invoke('brain:handsfree:drag', phase, x, y),
  onCommand: (listener: (command: unknown) => void) => {
    const receive = (_event: unknown, command: unknown): void => {
      listener(command);
    };
    ipcRenderer.on('brain:handsfree:command-event', receive);
    return () => {
      ipcRenderer.removeListener('brain:handsfree:command-event', receive);
    };
  },
  onLevel: (listener: (level: unknown) => void) => {
    const receive = (_event: unknown, level: unknown): void => {
      listener(level);
    };
    ipcRenderer.on('brain:handsfree:level-event', receive);
    return () => {
      ipcRenderer.removeListener('brain:handsfree:level-event', receive);
    };
  },
  onState: (listener: (state: unknown) => void) => {
    const receive = (_event: unknown, state: unknown): void => {
      listener(state);
    };
    ipcRenderer.on('brain:handsfree:state-event', receive);
    return () => {
      ipcRenderer.removeListener('brain:handsfree:state-event', receive);
    };
  },
});
