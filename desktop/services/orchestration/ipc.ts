import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { isCliAgentId, isCliEffortLevel, isCliPermissionMode } from '../../../shared/ipc/cli.js';
import { getActiveCliAccountEnv, recordCliAccountTurn } from '../ai/ipc/index.js';
import { AutomationScheduler } from '../automations/scheduler.js';
import { claimAutomationMinuteAtPath } from '../automations/lock.js';
import {
  getBrainDaemonStatus,
  startBrainDaemon,
  stopBrainDaemon,
  type BrainDaemonPaths,
} from '../daemon/daemonClient.js';
import { WorkspaceLanguageService } from '../lsp/index.js';
import { generateWorkspaceRepoMap } from '../lsp/repoMap.js';
import {
  buildBrainMcpSnippet,
  closeAllMcpClients,
  setPluginMcpProvider,
  invokeWorkspaceMcpTool,
  listWorkspaceMcpServers,
} from '../mcp/client.js';
import {
  loadKnowledgeSnapshot,
  parseKnowledgeSnapshot,
  saveKnowledgeSnapshot,
} from '../mcp/knowledgeStore.js';
import { dismissMcpInboxDraft, listMcpInboxDrafts } from '../mcp/inbox.js';
import { ALL_PLUGIN_CAPABILITIES, PluginHost } from '../plugins/pluginHost.js';
import { PreviewController } from '../preview/previewController.js';
import { savePreviewAttachment } from '../preview/previewAttachments.js';
import { PtyManager } from '../pty/ptyManager.js';
import { SessionVault } from '../vault/sessionVault.js';
import { isRendererUrl } from '../../main/security.js';
import { reportCrash } from '../../main/crashLog.js';
import { pruneOrphanVisualDirs } from '../../main/visualProtocol.js';
import { getMainWindow } from '../../main/window.js';
import { diffCheckpoint } from './checkpoints.js';
import { OrchestrationCoordinator } from './coordinator.js';
import type { BudgetedCreateRunInput } from './db.js';
import {
  checkGhAuth,
  checkoutBranch,
  commitChanges,
  createBranch,
  createPr,
  discardFile,
  fetchFailedCheckLogs,
  getPrStatus,
  getUnresolvedPrReviewThreads,
  gitStatusDetailed,
  listBranches,
  listGitHubIssues,
  runBugBotReview,
  stageFiles,
  stashPop,
  stashPush,
  unstageFiles,
} from './gitOps.js';
import { HibernationManager, type HibernatableResource } from './hibernation.js';
import { INTEGRATION_CHANNELS } from './integrationChannels.js';
import { listWorkspaceRulesAndSkills, saveWorkspaceRule } from './rulesAndSkills.js';
import {
  compileSpecToRunInput,
  createWorkspaceSpec,
  deleteWorkspaceSpec,
  listWorkspaceSpecs,
  readWorkspaceSpec,
  writeSpecArtifact,
  type CompileSpecOptions,
  type SpecArtifactKind,
} from './specs.js';
import { setPluginHookProvider } from './hooks.js';
import {
  handleOrchestrationNotification,
  setOrchestrationNotificationsMuted,
} from './notifications.js';
import { readWorkspacePdfInfo, renderWorkspacePdfPage } from './pdf.js';
import { listWorkspaceListeningPorts } from './ports.js';
import { WorkspaceWatcher } from './watcher.js';
import {
  ORCH_CHANNELS,
  type OrchAutomationInput,
  type OrchEvent,
  type OrchPluginCapability,
  type OrchPreviewAction,
  type OrchPreviewBounds,
  type OrchRepoSelection,
  type OrchTaskSpecInput,
  type OrchWorkerMode,
  type OrchWorktreeMode,
} from '../../../shared/ipc/orchestration.js';
import {
  createWorkspaceEntry,
  currentGitBranch,
  isGitRepo,
  listWorkspaceTree,
  listWorktreeFiles,
  readWorkspaceFileDiff,
  readWorkspaceFileFull,
  readWorktreeDiff,
  readWorktreeFile,
  renameWorkspaceEntry,
  resolveJailedExistingPath,
  searchWorkspaceFiles,
  writeWorkspaceFile,
} from './worktree.js';

let coordinator: OrchestrationCoordinator | null = null;
let workspaceWatcher: WorkspaceWatcher | null = null;
let sessionVault: SessionVault | null = null;
let ptyManager: PtyManager | null = null;
let previewController: PreviewController | null = null;
let automationScheduler: AutomationScheduler | null = null;
let languageService: WorkspaceLanguageService | null = null;
let hibernationManager: HibernationManager | null = null;
let pluginHost: PluginHost | null = null;
let detachWindowVisibilityListeners: (() => void) | null = null;
const hibernationResourceIds = new Set<string>();
const activeHibernationResources = new Set<string>();
let lastVaultSyncAt = 0;
let vaultSyncInFlight: Promise<void> | null = null;
const authorizedRoots = new Set<string>();

function workspacesFilePath(): string {
  return join(app.getPath('userData'), 'ide-workspaces.json');
}

function readSavedWorkspacePaths(): string[] {
  try {
    const raw = readFileSync(workspacesFilePath(), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
    );
  } catch {
    return [];
  }
}

function writeSavedWorkspacePaths(paths: readonly string[]): void {
  try {
    writeFileSync(workspacesFilePath(), JSON.stringify(paths, null, 2), 'utf8');
  } catch {
    // Non-fatal persistence failure.
  }
}

function authorizeRoot(dirPath: string): string | null {
  try {
    const real = realpathSync(resolve(dirPath));
    authorizedRoots.add(real);
    return real;
  } catch {
    return null;
  }
}

function rememberSavedWorkspace(dirPath: string): void {
  const real = authorizeRoot(dirPath);
  if (!real) return;
  const current = readSavedWorkspacePaths();
  if (!current.includes(real)) {
    writeSavedWorkspacePaths([real, ...current].slice(0, 32));
  }
}

function resolveAuthorizedWorkspace(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) throw new Error('Workspace path required.');
  const real = realpathSync(resolve(trimmed));
  if (authorizedRoots.has(real)) return real;

  // Hydrate from saved IDE workspaces and orchestration runs/worktrees on demand.
  for (const saved of readSavedWorkspacePaths()) authorizeRoot(saved);
  const coord = getCoordinator();
  for (const run of coord.listRuns()) {
    if (run.repoPath) authorizeRoot(run.repoPath);
  }
  for (const worktreePath of coord.db.listKnownWorktreePaths()) authorizeRoot(worktreePath);
  if (authorizedRoots.has(real)) return real;
  throw new Error('Workspace folder is not authorized. Open it via the folder picker first.');
}

function fromApp(event: IpcMainInvokeEvent): boolean {
  try {
    const senderUrl = new URL(event.senderFrame?.url ?? '');
    if (isRendererUrl(senderUrl)) return true;
    if (app.isPackaged) return false;
    const development = process.env.ELECTRON_RENDERER_URL;
    return development !== undefined && senderUrl.origin === new URL(development).origin;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Bad orchestration payload.');
  }
  return value as Record<string, unknown>;
}

const MODEL_ID_RE = /^[A-Za-z0-9][\w.:/@-]{0,119}$/;

function parseCreateRunInput(raw: unknown): BudgetedCreateRunInput {
  const obj = asRecord(raw);
  const objective = typeof obj.objective === 'string' ? obj.objective.trim() : '';
  if (!objective || objective.length > 2_000)
    throw new Error('Run objective must be 1–2,000 characters.');
  const repoPath =
    typeof obj.repoPath === 'string' && obj.repoPath.trim() ? obj.repoPath.trim() : undefined;
  if (!Array.isArray(obj.tasks) || obj.tasks.length === 0 || obj.tasks.length > 20) {
    throw new Error('Run requires 1–20 tasks.');
  }
  const modes: readonly OrchWorktreeMode[] = ['none', 'current', 'new-branch'];
  const workerModes: readonly OrchWorkerMode[] = ['plan', 'architect', 'code', 'review', 'debug'];
  const tasks: OrchTaskSpecInput[] = obj.tasks.map((entry) => {
    const t = asRecord(entry);
    const title = typeof t.title === 'string' ? t.title.trim() : '';
    const spec = typeof t.spec === 'string' ? t.spec.trim() : '';
    if (!title || title.length > 200 || !spec || spec.length > 8_000) {
      throw new Error('Each task needs a valid title and specification.');
    }
    if (!isCliAgentId(t.agentId)) throw new Error('Unsupported CLI agent for task.');
    const id = typeof t.id === 'string' && t.id.trim() ? t.id.trim().slice(0, 64) : undefined;
    const rawModel = typeof t.model === 'string' ? t.model.trim() : '';
    if (rawModel && !MODEL_ID_RE.test(rawModel)) {
      throw new Error('Invalid model identifier.');
    }
    const model = rawModel || undefined;
    const effort = isCliEffortLevel(t.effort) ? t.effort : undefined;
    const mode = workerModes.find((candidate) => candidate === t.mode);
    const permissionMode = isCliPermissionMode(t.permissionMode) ? t.permissionMode : undefined;
    const deps = Array.isArray(t.deps)
      ? t.deps.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
      : undefined;
    const worktreeMode = modes.find((m) => m === t.worktreeMode) ?? 'none';
    const resumeSessionId =
      typeof t.resumeSessionId === 'string' && t.resumeSessionId.trim()
        ? t.resumeSessionId.trim().slice(0, 160)
        : undefined;
    const verifyCommands = Array.isArray(t.verifyCommands)
      ? t.verifyCommands
          .filter(
            (c): c is string =>
              typeof c === 'string' && c.trim().length > 0 && c.trim().length <= 500,
          )
          .map((c) => c.trim())
          .slice(0, 10)
      : undefined;
    const maxVerifyRetries =
      typeof t.maxVerifyRetries === 'number' && Number.isInteger(t.maxVerifyRetries)
        ? Math.min(5, Math.max(0, t.maxVerifyRetries))
        : undefined;
    return {
      title,
      spec,
      agentId: t.agentId,
      worktreeMode,
      ...(id !== undefined ? { id } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      ...(deps !== undefined ? { deps } : {}),
      ...(resumeSessionId ? { resumeSessionId } : {}),
      ...(verifyCommands && verifyCommands.length > 0 ? { verifyCommands } : {}),
      ...(maxVerifyRetries !== undefined ? { maxVerifyRetries } : {}),
    };
  });
  const transport = obj.transport === 'cli' || obj.transport === 'acp' ? obj.transport : undefined;
  const hasBudget = obj.budgetUsd !== undefined;
  if (
    hasBudget &&
    obj.budgetUsd !== null &&
    (typeof obj.budgetUsd !== 'number' || !Number.isFinite(obj.budgetUsd) || obj.budgetUsd <= 0)
  ) {
    throw new Error('Run budget must be a positive finite USD amount or null.');
  }
  const budgetUsd = hasBudget ? (obj.budgetUsd as number | null) : undefined;
  return {
    objective,
    tasks,
    ...(repoPath !== undefined ? { repoPath } : {}),
    ...(transport ? { transport } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
  };
}

function broadcast(event: OrchEvent): void {
  if (event.kind === 'run-updated' || event.kind === 'run-deleted') lastVaultSyncAt = 0;
  const win = getMainWindow();
  handleOrchestrationNotification(
    event,
    event.kind === 'run-updated' ? (coordinator?.getRun(event.runId)?.run ?? null) : null,
    win?.isFocused() ?? false,
  );
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send(ORCH_CHANNELS.event, event);
  }
}

function getCoordinator(): OrchestrationCoordinator {
  if (coordinator) return coordinator;
  const userData = app.getPath('userData');
  const cliScriptPath = app.isPackaged
    ? join(process.resourcesPath, 'brain-orch-cli.mjs')
    : join(app.getAppPath(), 'scripts', 'brain-orch-cli.mjs');
  coordinator = new OrchestrationCoordinator({
    dbPath: join(userData, 'orchestration.sqlite'),
    worktreesRoot: join(userData, 'worktrees'),
    cliScriptPath,
    shimDir: join(userData, 'orch-bin'),
    visualsRoot: join(userData, 'chat-visuals'),
    onEvent: broadcast,
    resolveCliAccountEnv: getActiveCliAccountEnv,
    onCliAccountTurn: recordCliAccountTurn,
    onBrowserCommand: async (op, expr) => {
      const ctrl = getPreviewController();
      if (op === 'eval') {
        const value = await ctrl.evalSafeReadExpression(expr ?? 'document.title');
        return { value };
      }
      const snap = await ctrl.captureActivePagePngBase64();
      if (!snap) throw new Error('No active preview browser tab is open.');
      return { url: snap.url, pngBytes: Math.round((snap.pngBase64.length * 3) / 4) };
    },
    diagnoseModifiedTsFiles: (workspacePath, relPaths) =>
      getLanguageService().diagnoseFiles(workspacePath, relPaths),
    closeWorkspaceDiagnostics: (workspacePath) => {
      getLanguageService().closeWorkspace(workspacePath);
    },
  });
  return coordinator;
}

function resolveDispatchWorkspace(dispatchId: string): string | null {
  const coord = getCoordinator();
  const dispatch = coord.db.getDispatch(dispatchId);
  if (!dispatch) return null;
  const workspace = dispatch.worktreePath ?? coord.db.getRun(dispatch.runId)?.repoPath;
  return workspace ? resolveAuthorizedWorkspace(workspace) : null;
}

function pdfHelperPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'BrainComputerHelper')
    : join(app.getAppPath(), 'native', 'BrainComputerHelper');
}

function getWorkspaceWatcher(): WorkspaceWatcher {
  if (workspaceWatcher) return workspaceWatcher;
  workspaceWatcher = new WorkspaceWatcher((workspacePath) => {
    broadcast({ kind: 'workspace-changed', workspacePath });
  });
  return workspaceWatcher;
}

function getSessionVault(): SessionVault {
  if (sessionVault) return sessionVault;
  sessionVault = new SessionVault(join(app.getPath('userData'), 'session-vault.sqlite'));
  return sessionVault;
}

async function syncSessionVault(vault: SessionVault): Promise<void> {
  if (vaultSyncInFlight) return vaultSyncInFlight;
  if (Date.now() - lastVaultSyncAt < 20_000) return;
  const pending = vault
    .syncAsync({ orchDb: getCoordinator().db })
    .then(() => {
      lastVaultSyncAt = Date.now();
    })
    .finally(() => {
      if (vaultSyncInFlight === pending) vaultSyncInFlight = null;
    });
  vaultSyncInFlight = pending;
  return pending;
}

function getPtyManager(): PtyManager {
  if (ptyManager) return ptyManager;
  const bridgePath = app.isPackaged
    ? join(process.resourcesPath, 'brain-pty-bridge.py')
    : join(app.getAppPath(), 'scripts', 'brain-pty-bridge.py');
  ptyManager = new PtyManager(bridgePath, {
    onOutput: (ptyId, chunk) => {
      broadcast({ kind: 'pty-output', ptyId, chunk });
    },
    onExit: (ptyId, exitCode) => {
      const resourceId = `pty:${ptyId}`;
      hibernationManager?.unregisterResource(resourceId);
      hibernationResourceIds.delete(resourceId);
      activeHibernationResources.delete(resourceId);
      broadcast({ kind: 'pty-exit', ptyId, exitCode });
    },
  });
  return ptyManager;
}

function getPreviewController(): PreviewController {
  if (previewController) return previewController;
  previewController = new PreviewController({
    getMainWindow,
    onState: (tabId, state) => {
      broadcast({ kind: 'preview-state', tabId, state });
    },
    onElementPicked: (tabId, element) => {
      broadcast({ kind: 'preview-element-picked', tabId, element });
    },
  });
  return previewController;
}

function getAutomationScheduler(): AutomationScheduler {
  if (automationScheduler) return automationScheduler;
  const userData = app.getPath('userData');
  automationScheduler = new AutomationScheduler({
    storePath: join(userData, 'automations.json'),
    defaultBotsRoot: join(userData, 'bots'),
    launchRun: (input) => getCoordinator().createRun(input),
    getRun: (runId) => getCoordinator().getRun(runId),
    claimRun: (automationId, minuteKey) =>
      claimAutomationMinuteAtPath(
        join(app.getPath('userData'), 'orchestration.sqlite'),
        automationId,
        minuteKey,
        `gui:${String(process.pid)}`,
      ),
    onChanged: () => {
      broadcast({ kind: 'automations-changed' });
    },
  });
  automationScheduler.start();
  return automationScheduler;
}

function getLanguageService(): WorkspaceLanguageService {
  if (languageService) return languageService;
  languageService = new WorkspaceLanguageService();
  return languageService;
}

function getHibernationManager(): HibernationManager {
  if (hibernationManager) return hibernationManager;
  hibernationManager = new HibernationManager({
    readMemoryUsage: () => {
      const memory = process.memoryUsage();
      const rendererPid = getMainWindow()?.webContents.getOSProcessId();
      const renderer =
        rendererPid === undefined
          ? undefined
          : app
              .getAppMetrics()
              .find((metric) => metric.pid === rendererPid && metric.type === 'Tab');
      return {
        rssBytes: memory.rss,
        rendererRssBytes: renderer ? renderer.memory.workingSetSize * 1024 : null,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
      };
    },
  });
  return hibernationManager;
}

function syncHibernationResources(): void {
  const manager = hibernationManager;
  if (!manager) return;
  const resources: HibernatableResource[] = [
    ...(previewController?.listHibernatableResources() ?? []),
    ...(ptyManager?.listHibernatableResources() ?? []),
  ];
  if (languageService) {
    resources.push({
      id: 'lsp:workspace-intelligence',
      kind: 'lsp',
      label: 'Language servers',
      hibernate: () => languageService?.closeAll(),
      wake: () => undefined,
    });
  }
  const watchedPath = workspaceWatcher?.watchedPath();
  if (workspaceWatcher && watchedPath) {
    resources.push({
      id: 'watcher:active-workspace',
      kind: 'watcher',
      label: watchedPath,
      snapshotState: () => ({ workspacePath: watchedPath }),
      hibernate: () => workspaceWatcher?.close(),
      wake: (state) => {
        const savedPath = state?.workspacePath;
        if (typeof savedPath === 'string') workspaceWatcher?.watch(savedPath);
      },
    });
  }
  const currentIds = new Set(resources.map((resource) => resource.id));
  for (const resource of resources) {
    if (!hibernationResourceIds.has(resource.id)) {
      manager.registerResource(resource);
      hibernationResourceIds.add(resource.id);
    }
  }
  for (const id of [...hibernationResourceIds]) {
    if (!currentIds.has(id) && !manager.isHibernated(id)) {
      manager.unregisterResource(id);
      hibernationResourceIds.delete(id);
      activeHibernationResources.delete(id);
    }
  }
  const activeRuns = new Set(getCoordinator().db.listActiveDispatchIds());
  const activeRunIds = new Set(
    getCoordinator()
      .db.listRuns(1000)
      .filter((run) => run.status === 'active')
      .map((run) => run.id),
  );
  for (const dispatchId of activeRuns) {
    const dispatch = getCoordinator().db.getDispatch(dispatchId);
    if (dispatch) activeRunIds.add(dispatch.runId);
  }
  manager.setActiveRunCount(activeRunIds.size);
  manager.setActiveResourceIds(activeHibernationResources);
}

function markHibernationActivity(id: string): void {
  activeHibernationResources.delete(id);
  activeHibernationResources.add(id);
  hibernationManager?.touchResource(id);
}

function markOnlyPreviewActive(tabId: string): void {
  for (const id of [...activeHibernationResources]) {
    if (id.startsWith('preview:')) activeHibernationResources.delete(id);
  }
  markHibernationActivity(`preview:${tabId}`);
}

export function attachOrchestrationWindow(window: BrowserWindow): void {
  detachWindowVisibilityListeners?.();
  const updateVisibility = (): void => {
    hibernationManager?.setWindowHidden(
      window.isDestroyed() || !window.isVisible() || window.isMinimized(),
    );
  };
  window.on('hide', updateVisibility);
  window.on('show', updateVisibility);
  window.on('minimize', updateVisibility);
  window.on('restore', updateVisibility);
  window.on('focus', updateVisibility);
  window.on('blur', updateVisibility);
  const cleanup = (): void => {
    window.removeListener('hide', updateVisibility);
    window.removeListener('show', updateVisibility);
    window.removeListener('minimize', updateVisibility);
    window.removeListener('restore', updateVisibility);
    window.removeListener('focus', updateVisibility);
    window.removeListener('blur', updateVisibility);
    if (detachWindowVisibilityListeners === cleanup) detachWindowVisibilityListeners = null;
  };
  window.once('closed', cleanup);
  detachWindowVisibilityListeners = cleanup;
  updateVisibility();
}

function getPluginHost(): PluginHost {
  if (pluginHost) return pluginHost;
  const userData = app.getPath('userData');
  pluginHost = new PluginHost({
    grantsPath: join(userData, 'plugin-grants.json'),
    knowledgeSnapshotPath: join(userData, 'brain-knowledge-snapshot.json'),
    launchRun: (input) => getCoordinator().createRun(input),
    approveLaunch: async (input) => {
      const result = await dialog.showMessageBox({
        type: 'warning',
        title: 'Allow plugin to launch an agent?',
        message: input.objective,
        detail: input.repoPath ? `Workspace: ${input.repoPath}` : 'No workspace attached.',
        buttons: ['Launch agent', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      return result.response === 0;
    },
  });
  setPluginHookProvider(
    (workspacePath, event) => pluginHost?.listRegisteredHooks(workspacePath, event) ?? [],
  );
  setPluginMcpProvider((workspacePath) => pluginHost?.listProvidedMcpServers(workspacePath) ?? []);
  return pluginHost;
}

function daemonPaths(): BrainDaemonPaths {
  const userData = app.getPath('userData');
  return {
    daemonDir: join(homedir(), '.brain'),
    scriptPath: app.isPackaged
      ? join(process.resourcesPath, 'braind.mjs')
      : join(app.getAppPath(), 'scripts', 'braind.mjs'),
    orchDbPath: join(userData, 'orchestration.sqlite'),
    automationsPath: join(userData, 'automations.json'),
  };
}

function parseBounds(raw: unknown): OrchPreviewBounds | null {
  if (raw === null || raw === undefined) return null;
  const obj = asRecord(raw);
  const x = typeof obj.x === 'number' && Number.isFinite(obj.x) ? obj.x : 0;
  const y = typeof obj.y === 'number' && Number.isFinite(obj.y) ? obj.y : 0;
  const width = typeof obj.width === 'number' && Number.isFinite(obj.width) ? obj.width : 0;
  const height = typeof obj.height === 'number' && Number.isFinite(obj.height) ? obj.height : 0;
  return { x, y, width, height };
}

function parsePreviewAction(raw: unknown): OrchPreviewAction | { kind: 'wake' } {
  const obj = asRecord(raw);
  const kind = obj.kind;
  if (kind === 'navigate') {
    if (typeof obj.url !== 'string' || !obj.url.trim())
      throw new Error('Preview navigate requires url.');
    return { kind: 'navigate', url: obj.url.trim() };
  }
  if (kind === 'design-mode') {
    return { kind: 'design-mode', enabled: obj.enabled === true };
  }
  if (
    kind === 'back' ||
    kind === 'forward' ||
    kind === 'reload' ||
    kind === 'screenshot' ||
    kind === 'close' ||
    kind === 'wake'
  ) {
    return { kind };
  }
  throw new Error('Unknown preview action.');
}

function isPluginCapability(value: unknown): value is OrchPluginCapability {
  return (
    typeof value === 'string' && (ALL_PLUGIN_CAPABILITIES as readonly string[]).includes(value)
  );
}

function requiredString(raw: unknown, label: string, maxLength = 2_000): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > maxLength) {
    throw new Error(`${label} is required and must be at most ${String(maxLength)} characters.`);
  }
  return raw.trim();
}

function parseRelPaths(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 200)
    throw new Error('Expected at most 200 workspace paths.');
  return raw.map((entry) => requiredString(entry, 'Workspace-relative path', 500));
}

function parseLspPosition(line: unknown, character: unknown): { line: number; character: number } {
  if (
    typeof line !== 'number' ||
    !Number.isInteger(line) ||
    line < 0 ||
    line > 1_000_000 ||
    typeof character !== 'number' ||
    !Number.isInteger(character) ||
    character < 0 ||
    character > 1_000_000
  ) {
    throw new Error('LSP positions must be non-negative zero-based integers.');
  }
  return { line, character };
}

function parseSpecCompileOptions(raw: unknown): CompileSpecOptions {
  if (raw === undefined || raw === null) return {};
  const obj = asRecord(raw);
  const worktreeModes = ['none', 'current', 'new-branch'] as const;
  const defaultWorktreeMode = worktreeModes.find((mode) => mode === obj.defaultWorktreeMode);
  const rawModel = typeof obj.defaultModel === 'string' ? obj.defaultModel.trim() : '';
  if (rawModel && !MODEL_ID_RE.test(rawModel)) throw new Error('Invalid default spec model.');
  return {
    ...(isCliAgentId(obj.defaultAgentId) ? { defaultAgentId: obj.defaultAgentId } : {}),
    ...(rawModel ? { defaultModel: rawModel } : {}),
    ...(isCliPermissionMode(obj.defaultPermissionMode)
      ? { defaultPermissionMode: obj.defaultPermissionMode }
      : {}),
    ...(defaultWorktreeMode ? { defaultWorktreeMode } : {}),
    ...(obj.includeCompleted === true ? { includeCompleted: true } : {}),
  };
}

function mcpPaths(): {
  serverScriptPath: string;
  snapshotPath: string;
  inboxDir: string;
  orchDbPath: string;
} {
  const userData = app.getPath('userData');
  return {
    serverScriptPath: app.isPackaged
      ? join(process.resourcesPath, 'brain-mcp-server.mjs')
      : join(app.getAppPath(), 'scripts', 'brain-mcp-server.mjs'),
    snapshotPath: join(userData, 'brain-knowledge-snapshot.json'),
    inboxDir: join(userData, 'mcp-inbox'),
    orchDbPath: join(userData, 'orchestration.sqlite'),
  };
}

export function installOrchestration(): void {
  app.on('will-quit', () => {
    detachWindowVisibilityListeners?.();
    detachWindowVisibilityListeners = null;
    hibernationManager?.dispose();
    hibernationManager = null;
    hibernationResourceIds.clear();
    activeHibernationResources.clear();
    automationScheduler?.stop();
    automationScheduler = null;
    pluginHost?.closeAll();
    pluginHost = null;
    closeAllMcpClients();
    ptyManager?.closeAll();
    ptyManager = null;
    previewController?.close();
    previewController = null;
    languageService?.closeAll();
    languageService = null;
    workspaceWatcher?.close();
    workspaceWatcher = null;
    sessionVault?.close();
    sessionVault = null;
    coordinator?.close();
    coordinator = null;
  });

  const startupCoordinator = getCoordinator();
  setImmediate(() => {
    try {
      pruneOrphanVisualDirs(
        join(app.getPath('userData'), 'chat-visuals'),
        startupCoordinator.db.listActiveDispatchIds(),
      );
    } catch (error) {
      reportCrash('visual-startup-prune', error);
    }
  });

  ipcMain.handle(ORCH_CHANNELS.pickRepo, async (event): Promise<OrchRepoSelection | null> => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: 'Choose a local repository or folder',
      properties: ['openDirectory' as const],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    const chosen = result.canceled ? undefined : result.filePaths[0];
    if (!chosen) return null;
    rememberSavedWorkspace(chosen);
    const git = await isGitRepo(chosen);
    const branch = git ? await currentGitBranch(chosen) : null;
    return { path: chosen, name: basename(chosen) || chosen, isGitRepo: git, branch };
  });

  ipcMain.handle(
    ORCH_CHANNELS.pickPdfFile,
    async (event): Promise<{ workspacePath: string; relPath: string } | null> => {
      if (!fromApp(event)) throw new Error('Not allowed.');
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = {
        title: 'Open PDF document',
        properties: ['openFile' as const],
        filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
      };
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      const chosen = result.canceled ? undefined : result.filePaths[0];
      if (!chosen) return null;
      const realFile = realpathSync(resolve(chosen));
      const parent = dirname(realFile);
      authorizeRoot(parent);
      return { workspacePath: parent, relPath: basename(realFile) };
    },
  );

  ipcMain.handle(ORCH_CHANNELS.listWorkspaces, async (event): Promise<OrchRepoSelection[]> => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const seen = new Set<string>();
    const candidates: string[] = [];
    for (const saved of readSavedWorkspacePaths()) {
      if (existsSync(saved) && !seen.has(saved)) {
        seen.add(saved);
        candidates.push(saved);
      }
    }
    for (const run of getCoordinator().listRuns()) {
      if (run.repoPath && existsSync(run.repoPath)) {
        const real = authorizeRoot(run.repoPath);
        if (real && !seen.has(real)) {
          seen.add(real);
          candidates.push(real);
        }
      }
    }
    const results = await Promise.all(
      candidates.map(async (dir) => {
        authorizeRoot(dir);
        const git = await isGitRepo(dir);
        const branch = git ? await currentGitBranch(dir) : null;
        return { path: dir, name: basename(dir) || dir, isGitRepo: git, branch };
      }),
    );
    return results;
  });

  ipcMain.handle(ORCH_CHANNELS.removeWorkspace, (event, workspacePath: unknown): boolean => {
    if (!fromApp(event) || typeof workspacePath !== 'string' || !workspacePath.trim()) {
      throw new Error('Bad workspace path.');
    }
    const target = resolve(workspacePath.trim());
    const next = readSavedWorkspacePaths().filter((entry) => resolve(entry) !== target);
    writeSavedWorkspacePaths(next);
    return true;
  });

  ipcMain.handle(ORCH_CHANNELS.createRun, (event, input: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const parsed = parseCreateRunInput(input);
    const authorized = parsed.repoPath
      ? { ...parsed, repoPath: resolveAuthorizedWorkspace(parsed.repoPath) }
      : parsed;
    return getCoordinator().createRun(authorized);
  });

  ipcMain.handle(ORCH_CHANNELS.listRuns, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return getCoordinator().listRuns();
  });

  ipcMain.handle(ORCH_CHANNELS.getRun, (event, runId: unknown) => {
    if (!fromApp(event) || typeof runId !== 'string' || !runId.trim())
      throw new Error('Bad run id.');
    return getCoordinator().getRun(runId.trim());
  });

  ipcMain.handle(
    ORCH_CHANNELS.getActivitySince,
    (event, dispatchId: unknown, afterSequence: unknown) => {
      if (
        !fromApp(event) ||
        typeof dispatchId !== 'string' ||
        !dispatchId.trim() ||
        dispatchId.length > 160 ||
        (afterSequence !== undefined &&
          (typeof afterSequence !== 'number' ||
            !Number.isSafeInteger(afterSequence) ||
            afterSequence < 0))
      ) {
        throw new Error('Bad activity replay request.');
      }
      const coord = getCoordinator();
      const id = dispatchId.trim();
      const dispatch = coord.db.getDispatch(id);
      if (!dispatch) throw new Error('Dispatch not found.');
      const workspace = dispatch.worktreePath ?? coord.db.getRun(dispatch.runId)?.repoPath;
      if (workspace) resolveAuthorizedWorkspace(workspace);
      return coord.db.getActivitySince(id, afterSequence);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.getDiff, async (event, dispatchId: unknown) => {
    if (!fromApp(event) || typeof dispatchId !== 'string' || !dispatchId.trim())
      throw new Error('Bad dispatch id.');
    const workspace = resolveDispatchWorkspace(dispatchId.trim());
    if (!workspace) return null;
    return readWorktreeDiff(workspace);
  });

  ipcMain.handle(
    ORCH_CHANNELS.getWorkspaceDiff,
    async (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad workspace diff request.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const rel = typeof relPath === 'string' && relPath.trim() ? relPath.trim() : undefined;
      return readWorkspaceFileDiff(workspace, rel);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.listFiles, async (event, dispatchId: unknown) => {
    if (!fromApp(event) || typeof dispatchId !== 'string' || !dispatchId.trim())
      throw new Error('Bad dispatch id.');
    const workspace = resolveDispatchWorkspace(dispatchId.trim());
    if (!workspace) return [];
    return listWorktreeFiles(workspace);
  });

  ipcMain.handle(
    ORCH_CHANNELS.listTree,
    async (event, workspacePath: unknown, showHidden: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad workspace tree request.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      return listWorkspaceTree(workspace, { showHidden: showHidden === true });
    },
  );

  ipcMain.handle(ORCH_CHANNELS.watchWorkspace, (event, workspacePath: unknown): boolean => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    if (workspacePath === null || workspacePath === undefined || workspacePath === '') {
      workspaceWatcher?.watch(null);
      hibernationManager?.unregisterResource('watcher:active-workspace');
      hibernationResourceIds.delete('watcher:active-workspace');
      activeHibernationResources.delete('watcher:active-workspace');
      return false;
    }
    if (typeof workspacePath !== 'string') throw new Error('Bad workspace watch request.');
    const workspace = resolveAuthorizedWorkspace(workspacePath);
    const watching = getWorkspaceWatcher().watch(workspace);
    getHibernationManager();
    markHibernationActivity('watcher:active-workspace');
    syncHibernationResources();
    return watching;
  });

  ipcMain.handle(ORCH_CHANNELS.readFile, (event, dispatchId: unknown, relPath: unknown) => {
    if (!fromApp(event) || typeof dispatchId !== 'string' || typeof relPath !== 'string') {
      throw new Error('Bad file request.');
    }
    const workspace = resolveDispatchWorkspace(dispatchId.trim());
    if (!workspace) return null;
    return readWorktreeFile(workspace, relPath);
  });

  ipcMain.handle(
    ORCH_CHANNELS.readWorkspaceFile,
    (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string' || typeof relPath !== 'string') {
        throw new Error('Bad workspace file request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      return readWorkspaceFileFull(workspace, relPath);
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.readPdfInfo,
    async (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string' || typeof relPath !== 'string') {
        throw new Error('Bad PDF info request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      return readWorkspacePdfInfo(workspace, relPath, pdfHelperPath());
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.renderPdfPage,
    async (event, workspacePath: unknown, relPath: unknown, pageIndex: unknown, scale: unknown) => {
      if (
        !fromApp(event) ||
        typeof workspacePath !== 'string' ||
        typeof relPath !== 'string' ||
        typeof pageIndex !== 'number'
      ) {
        throw new Error('Bad PDF render request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const safeScale = typeof scale === 'number' && Number.isFinite(scale) ? scale : 2;
      return renderWorkspacePdfPage(workspace, relPath, pageIndex, safeScale, pdfHelperPath());
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.openExternalPath,
    async (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string' || typeof relPath !== 'string') {
        throw new Error('Bad open file request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const { full } = resolveJailedExistingPath(workspace, relPath);
      const err = await shell.openPath(full);
      return err === '';
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.writeWorkspaceFile,
    (
      event,
      workspacePath: unknown,
      relPath: unknown,
      content: unknown,
      expectedMtimeMs: unknown,
    ) => {
      if (
        !fromApp(event) ||
        typeof workspacePath !== 'string' ||
        typeof relPath !== 'string' ||
        typeof content !== 'string'
      ) {
        throw new Error('Bad write file request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const expected =
        typeof expectedMtimeMs === 'number' && Number.isFinite(expectedMtimeMs)
          ? expectedMtimeMs
          : undefined;
      return writeWorkspaceFile(workspace, relPath, content, expected);
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.createEntry,
    (event, workspacePath: unknown, relPath: unknown, kind: unknown) => {
      if (
        !fromApp(event) ||
        typeof workspacePath !== 'string' ||
        typeof relPath !== 'string' ||
        (kind !== 'file' && kind !== 'dir')
      ) {
        throw new Error('Bad create entry request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      return createWorkspaceEntry(workspace, relPath, kind);
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.renameEntry,
    (event, workspacePath: unknown, oldRelPath: unknown, newRelPath: unknown) => {
      if (
        !fromApp(event) ||
        typeof workspacePath !== 'string' ||
        typeof oldRelPath !== 'string' ||
        typeof newRelPath !== 'string'
      ) {
        throw new Error('Bad rename entry request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      return renameWorkspaceEntry(workspace, oldRelPath, newRelPath);
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.deleteEntry,
    async (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string' || typeof relPath !== 'string') {
        throw new Error('Bad delete entry request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const { full } = resolveJailedExistingPath(workspace, relPath);
      await shell.trashItem(full);
      return true;
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.searchWorkspace,
    async (event, workspacePath: unknown, query: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string' || typeof query !== 'string') {
        throw new Error('Bad search request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      return searchWorkspaceFiles(workspace, query);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.revealWorktree, async (event, dispatchId: unknown) => {
    if (!fromApp(event) || typeof dispatchId !== 'string' || !dispatchId.trim())
      throw new Error('Bad dispatch id.');
    const workspace = resolveDispatchWorkspace(dispatchId.trim());
    if (!workspace) return false;
    const error = await shell.openPath(workspace);
    return error === '';
  });

  ipcMain.handle(
    ORCH_CHANNELS.revealPath,
    async (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad reveal request.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      if (typeof relPath === 'string' && relPath.trim()) {
        const { full } = resolveJailedExistingPath(workspace, relPath);
        shell.showItemInFolder(full);
        return true;
      }
      const error = await shell.openPath(workspace);
      return error === '';
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.resolveGate,
    (event, gateId: unknown, approve: unknown, decision: unknown) => {
      if (!fromApp(event) || typeof gateId !== 'string' || typeof approve !== 'boolean') {
        throw new Error('Bad gate decision.');
      }
      const note = typeof decision === 'string' ? decision : undefined;
      return getCoordinator().resolveGate(gateId.trim(), approve, note);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.steerDispatch, (event, dispatchId: unknown, message: unknown) => {
    if (!fromApp(event) || typeof dispatchId !== 'string' || typeof message !== 'string') {
      throw new Error('Bad steer request.');
    }
    return getCoordinator().steerDispatch(dispatchId.trim(), message);
  });

  ipcMain.handle(
    ORCH_CHANNELS.queueDispatchPrompt,
    (event, dispatchId: unknown, message: unknown) => {
      if (
        !fromApp(event) ||
        typeof dispatchId !== 'string' ||
        typeof message !== 'string' ||
        message.length > 32_000
      ) {
        throw new Error('Bad queued prompt request.');
      }
      return getCoordinator().queueDispatchPrompt(dispatchId.trim(), message);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.cancelQueuedPrompt, (event, promptId: unknown) => {
    if (!fromApp(event) || typeof promptId !== 'string' || !promptId.trim()) {
      throw new Error('Bad queued prompt id.');
    }
    return getCoordinator().cancelQueuedPrompt(promptId.trim());
  });

  ipcMain.handle(ORCH_CHANNELS.approveTaskPlan, (event, dispatchId: unknown, model: unknown) => {
    if (
      !fromApp(event) ||
      typeof dispatchId !== 'string' ||
      !dispatchId.trim() ||
      (model !== undefined && (typeof model !== 'string' || model.length > 200))
    ) {
      throw new Error('Bad plan approval request.');
    }
    return getCoordinator().approveTaskPlan(
      dispatchId.trim(),
      typeof model === 'string' ? model : undefined,
    );
  });

  ipcMain.handle(ORCH_CHANNELS.restoreCheckpoint, async (event, checkpointId: unknown) => {
    if (!fromApp(event) || typeof checkpointId !== 'string' || !checkpointId.trim()) {
      throw new Error('Bad checkpoint id.');
    }
    return getCoordinator().restoreCheckpoint(checkpointId.trim());
  });

  ipcMain.handle(ORCH_CHANNELS.handoffDispatch, async (event, rawInput: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawInput);
    const dispatchId = typeof obj.dispatchId === 'string' ? obj.dispatchId.trim() : '';
    if (!dispatchId) throw new Error('Bad handoff dispatch id.');
    if (!isCliAgentId(obj.targetAgentId)) throw new Error('Unsupported handoff target agent.');
    const rawModel = typeof obj.targetModel === 'string' ? obj.targetModel.trim() : '';
    if (rawModel && !MODEL_ID_RE.test(rawModel)) throw new Error('Invalid target model.');
    const note =
      typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim().slice(0, 2_000) : undefined;
    return getCoordinator().handoffDispatch({
      dispatchId,
      targetAgentId: obj.targetAgentId,
      ...(rawModel ? { targetModel: rawModel } : {}),
      ...(note ? { note } : {}),
    });
  });

  ipcMain.handle(ORCH_CHANNELS.listWorkspacePorts, async (event, workspacePath: unknown) => {
    if (!fromApp(event) || typeof workspacePath !== 'string')
      throw new Error('Bad port scan request.');
    const workspace = resolveAuthorizedWorkspace(workspacePath);
    return listWorkspaceListeningPorts(workspace);
  });

  ipcMain.handle(ORCH_CHANNELS.openLocalUrl, async (event, rawUrl: unknown) => {
    if (!fromApp(event) || typeof rawUrl !== 'string') throw new Error('Bad local URL.');
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('Malformed local URL.');
    }
    const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !allowedHosts.has(parsed.hostname)
    ) {
      throw new Error('Only localhost URLs may be opened via openLocalUrl.');
    }
    await shell.openExternal(parsed.toString());
    return true;
  });

  ipcMain.handle(ORCH_CHANNELS.forkDispatch, async (event, rawInput: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawInput);
    const dispatchId = typeof obj.dispatchId === 'string' ? obj.dispatchId.trim() : '';
    if (!dispatchId) throw new Error('Bad fork dispatch id.');
    const checkpointId =
      typeof obj.checkpointId === 'string' && obj.checkpointId.trim()
        ? obj.checkpointId.trim()
        : undefined;
    const newWorktree = typeof obj.newWorktree === 'boolean' ? obj.newWorktree : true;
    const targetAgentId = isCliAgentId(obj.targetAgentId) ? obj.targetAgentId : undefined;
    const note =
      typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim().slice(0, 2_000) : undefined;
    return getCoordinator().forkDispatch({
      dispatchId,
      newWorktree,
      ...(checkpointId ? { checkpointId } : {}),
      ...(targetAgentId ? { targetAgentId } : {}),
      ...(note ? { note } : {}),
    });
  });

  ipcMain.handle(ORCH_CHANNELS.adoptWorktreeBranch, async (event, dispatchId: unknown) => {
    if (!fromApp(event) || typeof dispatchId !== 'string' || !dispatchId.trim()) {
      throw new Error('Bad adopt dispatch id.');
    }
    return getCoordinator().adoptWorktreeBranch(dispatchId.trim());
  });

  ipcMain.handle(ORCH_CHANNELS.searchSessionVault, async (event, rawQuery: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawQuery);
    const query = typeof obj.query === 'string' ? obj.query.slice(0, 300) : '';
    const agent = isCliAgentId(obj.agent) ? obj.agent : undefined;
    const source = obj.source === 'brain' || obj.source === 'external' ? obj.source : undefined;
    const workspacePath =
      typeof obj.workspacePath === 'string' && obj.workspacePath.trim()
        ? obj.workspacePath.trim().slice(0, 2_000)
        : undefined;
    const limit =
      typeof obj.limit === 'number' && Number.isFinite(obj.limit) ? Math.trunc(obj.limit) : 25;
    const vault = getSessionVault();
    await syncSessionVault(vault);
    return vault.search({
      query,
      ...(agent ? { agent } : {}),
      ...(source ? { source } : {}),
      ...(workspacePath ? { workspacePath } : {}),
      limit,
    });
  });

  ipcMain.handle(ORCH_CHANNELS.getVaultEntry, (event, entryId: unknown) => {
    if (
      !fromApp(event) ||
      typeof entryId !== 'string' ||
      !entryId.trim() ||
      entryId.length > 2_000
    ) {
      throw new Error('Bad vault entry id.');
    }
    return getSessionVault().getEntry(entryId, getCoordinator().db);
  });

  ipcMain.handle(ORCH_CHANNELS.syncKnowledgeSnapshot, (event, rawSnapshot: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const parsed = parseKnowledgeSnapshot(rawSnapshot);
    const paths = mcpPaths();
    saveKnowledgeSnapshot(paths.snapshotPath, parsed);
    return { ok: true as const };
  });

  ipcMain.handle(ORCH_CHANNELS.getBrainMcpInfo, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const paths = mcpPaths();
    const snap = loadKnowledgeSnapshot(paths.snapshotPath);
    return {
      serverScriptPath: paths.serverScriptPath,
      snapshotPath: paths.snapshotPath,
      mcpJsonSnippet: buildBrainMcpSnippet(paths),
      nodeCount: snap.nodes.length,
      memoryCount: snap.memories.length,
    };
  });

  ipcMain.handle(ORCH_CHANNELS.listMcpInbox, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return listMcpInboxDrafts(mcpPaths().inboxDir);
  });

  ipcMain.handle(ORCH_CHANNELS.dismissMcpInbox, (event, draftId: unknown) => {
    if (!fromApp(event) || typeof draftId !== 'string') throw new Error('Bad MCP draft id.');
    return dismissMcpInboxDraft(mcpPaths().inboxDir, draftId);
  });

  ipcMain.handle(
    ORCH_CHANNELS.listMcpServers,
    async (event, workspacePath: unknown, probeTools: unknown) => {
      if (!fromApp(event)) throw new Error('Not allowed.');
      const ws =
        typeof workspacePath === 'string' && workspacePath.trim()
          ? resolveAuthorizedWorkspace(workspacePath)
          : null;
      return listWorkspaceMcpServers(ws, probeTools === true);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.callMcpTool, async (event, rawParams: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawParams);
    const serverName = typeof obj.serverName === 'string' ? obj.serverName.trim() : '';
    const toolName = typeof obj.toolName === 'string' ? obj.toolName.trim() : '';
    if (!serverName || !toolName) throw new Error('Bad MCP tool request.');
    const ws =
      typeof obj.workspacePath === 'string' && obj.workspacePath.trim()
        ? resolveAuthorizedWorkspace(obj.workspacePath)
        : null;
    const args =
      typeof obj.arguments === 'object' && obj.arguments !== null && !Array.isArray(obj.arguments)
        ? (obj.arguments as Record<string, unknown>)
        : {};
    return invokeWorkspaceMcpTool({ workspacePath: ws, serverName, toolName, arguments: args });
  });

  ipcMain.handle(ORCH_CHANNELS.createPty, (event, rawInput: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawInput);
    if (typeof obj.workspacePath !== 'string' || !obj.workspacePath.trim()) {
      throw new Error('PTY requires an authorized workspace path.');
    }
    const workspacePath = resolveAuthorizedWorkspace(obj.workspacePath);
    const agentId = isCliAgentId(obj.agentId) ? obj.agentId : undefined;
    const sessionId =
      typeof obj.sessionId === 'string' && obj.sessionId.trim()
        ? obj.sessionId.trim().slice(0, 160)
        : undefined;
    const initialCommand =
      typeof obj.initialCommand === 'string' && obj.initialCommand.trim()
        ? obj.initialCommand.trim().slice(0, 1_000)
        : undefined;
    const title =
      typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 80) : undefined;
    const cols = typeof obj.cols === 'number' && Number.isFinite(obj.cols) ? obj.cols : undefined;
    const rows = typeof obj.rows === 'number' && Number.isFinite(obj.rows) ? obj.rows : undefined;
    const created = getPtyManager().create({
      workspacePath,
      ...(agentId ? { agentId } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(initialCommand ? { initialCommand } : {}),
      ...(title ? { title } : {}),
      ...(cols !== undefined ? { cols } : {}),
      ...(rows !== undefined ? { rows } : {}),
    });
    getHibernationManager();
    markHibernationActivity(`pty:${created.id}`);
    syncHibernationResources();
    return created;
  });

  ipcMain.handle(ORCH_CHANNELS.writePty, async (event, ptyId: unknown, data: unknown) => {
    if (
      !fromApp(event) ||
      typeof ptyId !== 'string' ||
      typeof data !== 'string' ||
      data.length > 16_000
    ) {
      throw new Error('Bad PTY write request.');
    }
    const resourceId = `pty:${ptyId.trim()}`;
    if (hibernationManager?.isHibernated(resourceId)) {
      await hibernationManager.wakeResource(resourceId);
    }
    markHibernationActivity(resourceId);
    return getPtyManager().write(ptyId.trim(), data);
  });

  ipcMain.handle(ORCH_CHANNELS.resizePty, (event, ptyId: unknown, cols: unknown, rows: unknown) => {
    if (
      !fromApp(event) ||
      typeof ptyId !== 'string' ||
      typeof cols !== 'number' ||
      typeof rows !== 'number'
    ) {
      throw new Error('Bad PTY resize request.');
    }
    return getPtyManager().resize(ptyId.trim(), cols, rows);
  });

  ipcMain.handle(ORCH_CHANNELS.closePty, (event, ptyId: unknown) => {
    if (!fromApp(event) || typeof ptyId !== 'string' || !ptyId.trim()) {
      throw new Error('Bad PTY close request.');
    }
    const id = `pty:${ptyId.trim()}`;
    hibernationManager?.unregisterResource(id);
    hibernationResourceIds.delete(id);
    activeHibernationResources.delete(id);
    return getPtyManager().close(ptyId.trim());
  });

  ipcMain.handle(ORCH_CHANNELS.listPtys, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return getPtyManager().list();
  });

  ipcMain.handle(ORCH_CHANNELS.previewOpen, async (event, rawInput: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawInput);
    if (typeof obj.url !== 'string' || !obj.url.trim())
      throw new Error('Preview requires localhost URL.');
    const bounds = parseBounds(obj.bounds);
    if (!bounds || typeof obj.tabId !== 'string' || !/^[\w:-]{1,120}$/.test(obj.tabId)) {
      throw new Error('Preview requires a tab id and viewport bounds.');
    }
    getHibernationManager();
    const resourceId = `preview:${obj.tabId}`;
    if (hibernationManager?.isHibernated(resourceId)) {
      await hibernationManager.wakeResource(resourceId);
    }
    const opened = await getPreviewController().open({
      tabId: obj.tabId,
      url: obj.url.trim(),
      bounds,
    });
    markOnlyPreviewActive(obj.tabId);
    syncHibernationResources();
    return opened;
  });

  ipcMain.handle(ORCH_CHANNELS.previewBounds, async (event, tabId: unknown, rawBounds: unknown) => {
    if (!fromApp(event) || typeof tabId !== 'string' || !/^[\w:-]{1,120}$/.test(tabId)) {
      throw new Error('Bad preview tab id.');
    }
    const resourceId = `preview:${tabId}`;
    const bounds = parseBounds(rawBounds);
    if (
      bounds &&
      bounds.width >= 10 &&
      bounds.height >= 10 &&
      hibernationManager?.isHibernated(resourceId)
    ) {
      await hibernationManager.wakeResource(resourceId);
    }
    const updated = getPreviewController().setBounds(tabId, bounds);
    if (bounds && bounds.width >= 10 && bounds.height >= 10) markOnlyPreviewActive(tabId);
    else activeHibernationResources.delete(resourceId);
    syncHibernationResources();
    return updated;
  });

  ipcMain.handle(ORCH_CHANNELS.previewAction, async (event, tabId: unknown, rawAction: unknown) => {
    if (!fromApp(event) || typeof tabId !== 'string' || !/^[\w:-]{1,120}$/.test(tabId)) {
      throw new Error('Bad preview tab id.');
    }
    const action = parsePreviewAction(rawAction);
    const resourceId = `preview:${tabId}`;
    if (action.kind === 'close') {
      const closed = await getPreviewController().action(tabId, action);
      hibernationManager?.unregisterResource(resourceId);
      hibernationResourceIds.delete(resourceId);
      activeHibernationResources.delete(resourceId);
      return closed;
    }
    if (hibernationManager?.isHibernated(resourceId)) {
      await hibernationManager.wakeResource(resourceId);
    }
    const state = await getPreviewController().action(tabId, action);
    markOnlyPreviewActive(tabId);
    syncHibernationResources();
    return state;
  });

  ipcMain.handle(
    ORCH_CHANNELS.savePreviewAttachment,
    (event, workspacePath: unknown, dataUrl: unknown) => {
      if (
        !fromApp(event) ||
        typeof workspacePath !== 'string' ||
        typeof dataUrl !== 'string' ||
        dataUrl.length > 15_000_000
      ) {
        throw new Error('Bad preview attachment.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      return savePreviewAttachment(workspace, dataUrl);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.listAutomations, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return getAutomationScheduler().list();
  });

  ipcMain.handle(ORCH_CHANNELS.saveAutomation, (event, rawInput: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawInput);
    if (
      typeof obj.name !== 'string' ||
      typeof obj.cron !== 'string' ||
      typeof obj.prompt !== 'string'
    ) {
      throw new Error('Bad automation payload.');
    }
    if (!isCliAgentId(obj.agentId)) throw new Error('Unsupported CLI agent for automation.');
    const rawWs =
      typeof obj.workspacePath === 'string' && obj.workspacePath.trim()
        ? obj.workspacePath.trim()
        : null;
    const workspacePath = rawWs ? resolveAuthorizedWorkspace(rawWs) : null;
    const rawModel = typeof obj.model === 'string' ? obj.model.trim() : '';
    if (rawModel && !MODEL_ID_RE.test(rawModel)) throw new Error('Invalid automation model.');
    const input: OrchAutomationInput = {
      ...(typeof obj.id === 'string' && obj.id.trim() ? { id: obj.id.trim() } : {}),
      name: obj.name,
      cron: obj.cron,
      enabled: obj.enabled === true,
      workspacePath,
      agentId: obj.agentId,
      model: rawModel || null,
      ...(isCliPermissionMode(obj.permissionMode) ? { permissionMode: obj.permissionMode } : {}),
      prompt: obj.prompt,
      ...(typeof obj.soulMarkdown === 'string' ? { soulMarkdown: obj.soulMarkdown } : {}),
    };
    return getAutomationScheduler().save(input);
  });

  ipcMain.handle(ORCH_CHANNELS.deleteAutomation, (event, id: unknown) => {
    if (!fromApp(event) || typeof id !== 'string' || !id.trim())
      throw new Error('Bad automation id.');
    return getAutomationScheduler().delete(id.trim());
  });

  ipcMain.handle(ORCH_CHANNELS.runAutomationNow, (event, id: unknown) => {
    if (!fromApp(event) || typeof id !== 'string' || !id.trim())
      throw new Error('Bad automation id.');
    return getAutomationScheduler().runNow(id.trim());
  });

  ipcMain.handle(ORCH_CHANNELS.reviewAutomation, (event, id: unknown) => {
    if (!fromApp(event) || typeof id !== 'string' || !id.trim())
      throw new Error('Bad automation id.');
    return getAutomationScheduler().markReviewed(id.trim());
  });

  ipcMain.handle(ORCH_CHANNELS.setNotificationsMuted, (event, muted: unknown) => {
    if (!fromApp(event) || typeof muted !== 'boolean')
      throw new Error('Bad notification preference.');
    return setOrchestrationNotificationsMuted(muted);
  });

  ipcMain.handle(
    ORCH_CHANNELS.getFileDiagnostics,
    async (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string' || typeof relPath !== 'string') {
        throw new Error('Bad diagnostics request.');
      }
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      if (hibernationManager?.isHibernated('lsp:workspace-intelligence')) {
        await hibernationManager.wakeResource('lsp:workspace-intelligence');
      }
      markHibernationActivity('lsp:workspace-intelligence');
      return getLanguageService().diagnoseFile(workspace, relPath);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.daemonControl, async (event, action: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const paths = daemonPaths();
    if (action === 'start') return startBrainDaemon(paths);
    if (action === 'stop') return stopBrainDaemon(paths);
    if (action === 'status') return getBrainDaemonStatus(paths);
    throw new Error('Unknown daemon action.');
  });

  ipcMain.handle(ORCH_CHANNELS.listPlugins, (event, workspacePath: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const ws =
      typeof workspacePath === 'string' && workspacePath.trim()
        ? resolveAuthorizedWorkspace(workspacePath)
        : null;
    return getPluginHost().listPlugins(ws);
  });

  ipcMain.handle(
    ORCH_CHANNELS.setPluginEnabled,
    (event, pluginId: unknown, enabled: unknown, grantedCaps: unknown) => {
      if (
        !fromApp(event) ||
        typeof pluginId !== 'string' ||
        !pluginId.trim() ||
        typeof enabled !== 'boolean' ||
        !Array.isArray(grantedCaps)
      ) {
        throw new Error('Bad plugin grant update.');
      }
      const caps = grantedCaps.filter(isPluginCapability);
      const workspaces = readSavedWorkspacePaths();
      for (const ws of [...workspaces, null]) {
        const updated = getPluginHost().setPluginEnabled(ws, pluginId.trim(), enabled, caps);
        if (updated) return updated;
      }
      return null;
    },
  );

  ipcMain.handle(ORCH_CHANNELS.runPluginCommand, async (event, rawInput: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawInput);
    const pluginId = typeof obj.pluginId === 'string' ? obj.pluginId.trim() : '';
    const commandId = typeof obj.commandId === 'string' ? obj.commandId.trim() : '';
    if (!pluginId || !commandId) throw new Error('Bad plugin command request.');
    const ws =
      typeof obj.workspacePath === 'string' && obj.workspacePath.trim()
        ? resolveAuthorizedWorkspace(obj.workspacePath)
        : null;
    const args =
      typeof obj.args === 'object' && obj.args !== null && !Array.isArray(obj.args)
        ? (obj.args as Record<string, unknown>)
        : undefined;
    return getPluginHost().runPluginCommand({
      pluginId,
      commandId,
      workspacePath: ws,
      ...(args ? { args } : {}),
    });
  });

  ipcMain.handle(ORCH_CHANNELS.listWorkspaceRulesAndSkills, (event, workspacePath: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    if (workspacePath !== null && typeof workspacePath !== 'string') {
      throw new Error('Bad workspace path.');
    }
    const workspace = workspacePath === null ? null : resolveAuthorizedWorkspace(workspacePath);
    return listWorkspaceRulesAndSkills(workspace);
  });

  ipcMain.handle(
    ORCH_CHANNELS.saveWorkspaceRule,
    (event, workspacePath: unknown, rawInput: unknown) => {
      if (!fromApp(event)) throw new Error('Not allowed.');
      if (typeof workspacePath !== 'string') throw new Error('Bad workspace path.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const obj = asRecord(rawInput);
      if (
        typeof obj.slug !== 'string' ||
        typeof obj.body !== 'string' ||
        obj.body.length > 16_384
      ) {
        throw new Error('Bad workspace rule.');
      }
      return saveWorkspaceRule(workspace, {
        slug: obj.slug,
        body: obj.body,
        ...(typeof obj.description === 'string'
          ? { description: obj.description.slice(0, 240) }
          : {}),
        ...(Array.isArray(obj.globs)
          ? {
              globs: obj.globs
                .filter((glob): glob is string => typeof glob === 'string')
                .slice(0, 12),
            }
          : {}),
        ...(obj.append === true ? { append: true } : {}),
      });
    },
  );

  ipcMain.handle(ORCH_CHANNELS.listWorkspaceSpecs, (event, workspacePath: unknown) => {
    if (!fromApp(event) || typeof workspacePath !== 'string')
      throw new Error('Bad spec list request.');
    return listWorkspaceSpecs(resolveAuthorizedWorkspace(workspacePath));
  });

  ipcMain.handle(
    ORCH_CHANNELS.readWorkspaceSpec,
    (event, workspacePath: unknown, slug: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad spec read request.');
      return readWorkspaceSpec(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(slug, 'Spec slug', 64),
      );
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.createWorkspaceSpec,
    (event, workspacePath: unknown, rawInput: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad spec create request.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const obj = asRecord(rawInput);
      const summary = typeof obj.summary === 'string' ? obj.summary.slice(0, 4_000) : undefined;
      const sourceNodeTitle =
        typeof obj.sourceNodeTitle === 'string' ? obj.sourceNodeTitle.slice(0, 300) : undefined;
      const sourceNodeBody =
        typeof obj.sourceNodeBody === 'string' ? obj.sourceNodeBody.slice(0, 16_000) : undefined;
      return createWorkspaceSpec(workspace, {
        slug: requiredString(obj.slug, 'Spec slug', 64),
        title: requiredString(obj.title, 'Spec title', 300),
        ...(summary !== undefined ? { summary } : {}),
        ...(sourceNodeTitle !== undefined ? { sourceNodeTitle } : {}),
        ...(sourceNodeBody !== undefined ? { sourceNodeBody } : {}),
      });
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.writeSpecArtifact,
    (event, workspacePath: unknown, slug: unknown, artifact: unknown, content: unknown) => {
      if (
        !fromApp(event) ||
        typeof workspacePath !== 'string' ||
        typeof content !== 'string' ||
        content.length > 512_000
      ) {
        throw new Error('Bad spec artifact write request.');
      }
      const kinds: readonly SpecArtifactKind[] = ['requirements', 'design', 'tasks'];
      const kind = kinds.find((candidate) => candidate === artifact);
      if (!kind) throw new Error('Unknown spec artifact.');
      return writeSpecArtifact(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(slug, 'Spec slug', 64),
        kind,
        content,
      );
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.deleteWorkspaceSpec,
    (event, workspacePath: unknown, slug: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad spec delete request.');
      return deleteWorkspaceSpec(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(slug, 'Spec slug', 64),
      );
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.compileSpecToRunInput,
    (event, workspacePath: unknown, slug: unknown, rawOptions: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad spec compile request.');
      return compileSpecToRunInput(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(slug, 'Spec slug', 64),
        parseSpecCompileOptions(rawOptions),
      );
    },
  );

  ipcMain.handle(
    INTEGRATION_CHANNELS.launchSpec,
    async (event, workspacePath: unknown, slug: unknown, rawOptions: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad spec launch request.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const input = compileSpecToRunInput(
        workspace,
        requiredString(slug, 'Spec slug', 64),
        parseSpecCompileOptions(rawOptions),
      );
      return getCoordinator().createRun(input);
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.getWorkspaceRepoMap,
    async (event, workspacePath: unknown, rawOptions: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad repo map request.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const obj = rawOptions === undefined || rawOptions === null ? {} : asRecord(rawOptions);
      const focusFiles = obj.focusFiles === undefined ? [] : parseRelPaths(obj.focusFiles);
      const maxTokens =
        typeof obj.maxTokens === 'number' && Number.isFinite(obj.maxTokens)
          ? Math.max(0, Math.min(16_000, Math.floor(obj.maxTokens)))
          : undefined;
      return generateWorkspaceRepoMap(workspace, {
        focusFiles,
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        refresh: obj.refresh !== false,
      });
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.getFileDefinition,
    async (
      event,
      workspacePath: unknown,
      relPath: unknown,
      rawLine: unknown,
      rawCharacter: unknown,
    ) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad definition request.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const { line, character } = parseLspPosition(rawLine, rawCharacter);
      const manager = hibernationManager;
      if (manager?.isHibernated('lsp:workspace-intelligence')) {
        await manager.wakeResource('lsp:workspace-intelligence');
      }
      markHibernationActivity('lsp:workspace-intelligence');
      return getLanguageService().definition(
        workspace,
        requiredString(relPath, 'Workspace-relative path', 500),
        line,
        character,
      );
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.getFileHover,
    async (
      event,
      workspacePath: unknown,
      relPath: unknown,
      rawLine: unknown,
      rawCharacter: unknown,
    ) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad hover request.');
      const workspace = resolveAuthorizedWorkspace(workspacePath);
      const { line, character } = parseLspPosition(rawLine, rawCharacter);
      const manager = hibernationManager;
      if (manager?.isHibernated('lsp:workspace-intelligence')) {
        await manager.wakeResource('lsp:workspace-intelligence');
      }
      markHibernationActivity('lsp:workspace-intelligence');
      return getLanguageService().hover(
        workspace,
        requiredString(relPath, 'Workspace-relative path', 500),
        line,
        character,
      );
    },
  );

  ipcMain.handle(
    INTEGRATION_CHANNELS.closeLspFile,
    (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad LSP close request.');
      getLanguageService().closeFile(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(relPath, 'Workspace-relative path', 500),
      );
      return true;
    },
  );

  ipcMain.handle(ORCH_CHANNELS.gitStatusDetailed, async (event, workspacePath: unknown) => {
    if (!fromApp(event) || typeof workspacePath !== 'string')
      throw new Error('Bad git status request.');
    return gitStatusDetailed(resolveAuthorizedWorkspace(workspacePath));
  });

  ipcMain.handle(
    ORCH_CHANNELS.stageFiles,
    async (event, workspacePath: unknown, relPaths: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad git stage request.');
      return stageFiles(resolveAuthorizedWorkspace(workspacePath), parseRelPaths(relPaths));
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.unstageFiles,
    async (event, workspacePath: unknown, relPaths: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad git unstage request.');
      return unstageFiles(resolveAuthorizedWorkspace(workspacePath), parseRelPaths(relPaths));
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.discardFile,
    async (event, workspacePath: unknown, relPath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad git discard request.');
      return discardFile(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(relPath, 'Workspace-relative path', 500),
      );
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.commitChanges,
    async (event, workspacePath: unknown, message: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad git commit request.');
      return commitChanges(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(message, 'Commit message', 10_000),
      );
    },
  );

  ipcMain.handle(ORCH_CHANNELS.listBranches, async (event, workspacePath: unknown) => {
    if (!fromApp(event) || typeof workspacePath !== 'string')
      throw new Error('Bad branch list request.');
    return listBranches(resolveAuthorizedWorkspace(workspacePath));
  });

  ipcMain.handle(
    ORCH_CHANNELS.checkoutBranch,
    async (event, workspacePath: unknown, branchName: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad checkout request.');
      return checkoutBranch(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(branchName, 'Branch name', 120),
      );
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.createBranch,
    async (event, workspacePath: unknown, branchName: unknown, startPoint: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad create branch request.');
      const start =
        typeof startPoint === 'string' && startPoint.trim()
          ? requiredString(startPoint, 'Start point', 120)
          : undefined;
      return createBranch(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(branchName, 'Branch name', 120),
        start,
      );
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.stashPush,
    async (event, workspacePath: unknown, rawOptions: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad stash request.');
      const obj = rawOptions === undefined || rawOptions === null ? {} : asRecord(rawOptions);
      const message =
        typeof obj.message === 'string' && obj.message.trim()
          ? obj.message.trim().slice(0, 200)
          : undefined;
      return stashPush(resolveAuthorizedWorkspace(workspacePath), {
        ...(message ? { message } : {}),
        includeUntracked: obj.includeUntracked === true,
      });
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.stashPop,
    async (event, workspacePath: unknown, stashRef: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad stash pop request.');
      const ref = typeof stashRef === 'string' && stashRef.trim() ? stashRef.trim() : undefined;
      return stashPop(resolveAuthorizedWorkspace(workspacePath), ref);
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.checkGhAuth,
    async (event, workspacePath: unknown, rawOptions: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad GitHub auth request.');
      const obj = rawOptions === undefined || rawOptions === null ? {} : asRecord(rawOptions);
      return checkGhAuth(resolveAuthorizedWorkspace(workspacePath), { force: obj.force === true });
    },
  );

  ipcMain.handle(ORCH_CHANNELS.getPrStatus, async (event, workspacePath: unknown) => {
    if (!fromApp(event) || typeof workspacePath !== 'string')
      throw new Error('Bad PR status request.');
    return getPrStatus(resolveAuthorizedWorkspace(workspacePath));
  });

  ipcMain.handle(
    ORCH_CHANNELS.createPr,
    async (event, workspacePath: unknown, rawInput: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad create PR request.');
      const obj = asRecord(rawInput);
      const base = typeof obj.base === 'string' && obj.base.trim() ? obj.base.trim() : undefined;
      return createPr(resolveAuthorizedWorkspace(workspacePath), {
        title: requiredString(obj.title, 'PR title', 300),
        body:
          typeof obj.body === 'string' && obj.body.length <= 64_000
            ? obj.body
            : (() => {
                throw new Error('Bad PR body.');
              })(),
        draft: obj.draft === true,
        ...(base ? { base } : {}),
      });
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.fetchFailedCheckLogs,
    async (event, workspacePath: unknown, runId: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad CI logs request.');
      return fetchFailedCheckLogs(
        resolveAuthorizedWorkspace(workspacePath),
        requiredString(runId, 'GitHub Actions run id', 20),
      );
    },
  );

  ipcMain.handle(
    ORCH_CHANNELS.getUnresolvedPrReviewThreads,
    async (event, workspacePath: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad PR review thread request.');
      return getUnresolvedPrReviewThreads(resolveAuthorizedWorkspace(workspacePath));
    },
  );

  ipcMain.handle(
    INTEGRATION_CHANNELS.listGitHubIssues,
    async (event, workspacePath: unknown, rawOptions: unknown) => {
      if (!fromApp(event) || typeof workspacePath !== 'string')
        throw new Error('Bad GitHub issue request.');
      const obj = rawOptions === undefined || rawOptions === null ? {} : asRecord(rawOptions);
      const state = obj.state === 'closed' || obj.state === 'all' ? obj.state : 'open';
      const limit =
        typeof obj.limit === 'number' && Number.isFinite(obj.limit)
          ? Math.max(1, Math.min(100, Math.floor(obj.limit)))
          : undefined;
      const labels = obj.labels === undefined ? undefined : parseRelPaths(obj.labels);
      return listGitHubIssues(resolveAuthorizedWorkspace(workspacePath), {
        state,
        ...(limit !== undefined ? { limit } : {}),
        ...(labels ? { labels } : {}),
      });
    },
  );

  ipcMain.handle(ORCH_CHANNELS.runBugBotReview, async (event, rawInput: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj = asRecord(rawInput);
    const workspacePath = resolveAuthorizedWorkspace(
      requiredString(obj.workspacePath, 'Workspace path'),
    );
    const reviewerModel =
      typeof obj.reviewerModel === 'string' && obj.reviewerModel.trim()
        ? obj.reviewerModel.trim()
        : undefined;
    if (reviewerModel && !MODEL_ID_RE.test(reviewerModel)) throw new Error('Invalid BugBot model.');
    const contextNotes =
      typeof obj.contextNotes === 'string' ? obj.contextNotes.slice(0, 2_000) : undefined;
    return runBugBotReview(workspacePath, {
      ...(isCliAgentId(obj.authorAgentId) ? { authorAgentId: obj.authorAgentId } : {}),
      ...(isCliAgentId(obj.reviewerAgentId) ? { reviewerAgentId: obj.reviewerAgentId } : {}),
      ...(reviewerModel ? { reviewerModel } : {}),
      ...(contextNotes !== undefined ? { contextNotes } : {}),
    });
  });

  ipcMain.handle(ORCH_CHANNELS.getCheckpointDiff, async (event, checkpointId: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const checkpoint = getCoordinator().db.getCheckpoint(
      requiredString(checkpointId, 'Checkpoint id', 160),
    );
    if (!checkpoint) throw new Error('Checkpoint not found.');
    const workspace = resolveAuthorizedWorkspace(checkpoint.worktreePath);
    return diffCheckpoint(workspace, checkpoint.commitSha);
  });

  ipcMain.handle(ORCH_CHANNELS.getCostAnalytics, (event, rawFilter: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const obj =
      typeof rawFilter === 'string'
        ? { runId: rawFilter }
        : rawFilter === undefined || rawFilter === null
          ? {}
          : asRecord(rawFilter);
    const runId = typeof obj.runId === 'string' && obj.runId.trim() ? obj.runId.trim() : undefined;
    const workspacePath =
      typeof obj.workspacePath === 'string' && obj.workspacePath.trim()
        ? resolveAuthorizedWorkspace(obj.workspacePath)
        : undefined;
    const since =
      typeof obj.since === 'number' && Number.isFinite(obj.since) ? obj.since : undefined;
    const until =
      typeof obj.until === 'number' && Number.isFinite(obj.until) ? obj.until : undefined;
    return getCoordinator().db.getCostAnalytics({
      ...(runId ? { runId } : {}),
      ...(workspacePath ? { workspacePath } : {}),
      ...(since !== undefined ? { since } : {}),
      ...(until !== undefined ? { until } : {}),
    });
  });

  ipcMain.handle(ORCH_CHANNELS.setRunBudget, (event, runId: unknown, budgetUsd: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    if (
      budgetUsd !== null &&
      (typeof budgetUsd !== 'number' || !Number.isFinite(budgetUsd) || budgetUsd <= 0)
    ) {
      throw new Error('Run budget must be a positive finite USD amount or null.');
    }
    const updated = getCoordinator().db.setRunBudget(
      requiredString(runId, 'Run id', 160),
      budgetUsd,
    );
    if (updated) {
      const id = requiredString(runId, 'Run id', 160);
      broadcast({ kind: 'run-updated', runId: id });
    }
    return updated;
  });

  ipcMain.handle(ORCH_CHANNELS.getHibernationStatus, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    getHibernationManager();
    syncHibernationResources();
    const status = getHibernationManager().getStatus();
    return { ...status, mainRssBytes: status.memoryUsage.rssBytes };
  });

  ipcMain.handle(ORCH_CHANNELS.hibernateIdleResources, async (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    getHibernationManager();
    syncHibernationResources();
    const hibernatedIds = await getHibernationManager().hibernateAllIdle();
    syncHibernationResources();
    return hibernatedIds;
  });

  ipcMain.handle(ORCH_CHANNELS.wakeHibernatedResource, async (event, resourceId: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const id = requiredString(resourceId, 'Hibernation resource id', 240);
    getHibernationManager();
    syncHibernationResources();
    const manager = getHibernationManager();
    if (!manager.getStatus().resources.some((resource) => resource.id === id)) return null;
    const savedState = await manager.wakeResource(id);
    markHibernationActivity(id);
    syncHibernationResources();
    return savedState;
  });

  ipcMain.handle(
    ORCH_CHANNELS.updateTaskPermission,
    (event, runId: unknown, taskId: unknown, permissionMode: unknown) => {
      if (
        !fromApp(event) ||
        typeof runId !== 'string' ||
        typeof taskId !== 'string' ||
        !isCliPermissionMode(permissionMode)
      ) {
        throw new Error('Bad permission update request.');
      }
      return getCoordinator().updateTaskPermission(runId.trim(), taskId.trim(), permissionMode);
    },
  );

  ipcMain.handle(ORCH_CHANNELS.cancelRun, (event, runId: unknown) => {
    if (!fromApp(event) || typeof runId !== 'string' || !runId.trim())
      throw new Error('Bad run id.');
    return getCoordinator().cancelRun(runId.trim());
  });

  ipcMain.handle(ORCH_CHANNELS.deleteRun, (event, runId: unknown) => {
    if (!fromApp(event) || typeof runId !== 'string' || !runId.trim())
      throw new Error('Bad run id.');
    return getCoordinator().deleteRun(runId.trim());
  });
}
