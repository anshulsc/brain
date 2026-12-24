import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  GitBranch,
  Globe,
  MessageSquarePlus,
  PanelLeft,
  PanelRight,
} from 'lucide-react';

import {
  orchestrationBridge,
  type OrchRunDetail,
  type OrchVaultEntry,
} from '@/core/desktop/orchestrationBridge';
import { useUi } from '@/core/state/ui';
import { PaneErrorBoundary } from '@/components/ui/PaneErrorBoundary';
import { cx } from '@/core/utils/cx';
import { toastError } from '@/core/state/toast';
import { repoBasename, type AgentId } from './agentMeta';
import { PreviewBrowserPane } from './PreviewBrowserPane';
import { useStudioLiveStore } from './studioLiveStore';
import { QuickOpenDialog } from './QuickOpenDialog';
import type { WorkspaceCommand } from './quickOpenCommands';
import { QuotaStatusPill } from './QuotaStatusPill';
import { useStudioOrchestration } from './useStudioOrchestration';
import { useStudioWorkspace } from './useStudioWorkspace';
import { useStudioSessionActions } from './useStudioSessionActions';
import { RightInspector, type InspectorTab } from './RightInspector';
import { SaveSessionNodeDialog } from './SaveSessionNodeDialog';
import type { SaveNodeDraft } from './sessionNodeDraft';
import {
  activateTab,
  bindAgentTabRun,
  closeTab,
  cycleTab,
  focusGroup,
  loadPersistedTabs,
  openAgentSessionTab,
  openAutomationsTab,
  openDagTab,
  openDiffTab,
  openEditorTab,
  openGitTab,
  openPreviewTab,
  openSpecTab,
  openTerminalTab,
  promotePreviewTab,
  renameTab,
  savePersistedTabs,
  setTabDirty,
  splitRight,
  togglePinTab,
  updateEditorPathAfterRename,
  type IdeTabsState,
  type TabGroup,
  type TabGroupId,
} from './tabStore';
import { UnifiedTabBar } from './UnifiedTabBar';
import { WorkspaceSidebar, type LeftSidebarMode } from './WorkspaceSidebar';
import { StudioNewTabActionsProvider } from './NewTabPopover';
import { CostBudgetPill } from './CostGovernanceCard';

const VaultTranscriptDialog = lazy(() => import('./VaultTranscriptDialog'));
const InteractiveTerminalPane = lazy(() =>
  import('../cli/InteractiveTerminalPane').then((module) => ({
    default: module.InteractiveTerminalPane,
  })),
);
const SpecStudioPane = lazy(() => import('./SpecStudioPane'));
const GitWorkbenchPane = lazy(() => import('./GitWorkbenchPane'));
const AgentSessionPane = lazy(() =>
  import('../chat/AgentSessionPane').then((module) => ({ default: module.AgentSessionPane })),
);
const CodeEditorPane = lazy(() =>
  import('../editor/CodeEditorPane').then((module) => ({ default: module.CodeEditorPane })),
);
const PdfViewerPane = lazy(() =>
  import('../editor/PdfViewerPane').then((module) => ({ default: module.PdfViewerPane })),
);
const WorkspaceDiffPane = lazy(() =>
  import('./WorkspaceDiffPane').then((module) => ({ default: module.WorkspaceDiffPane })),
);
const AutomationsPane = lazy(() =>
  import('./AutomationsPane').then((module) => ({ default: module.AutomationsPane })),
);
const RunBuilder = lazy(() =>
  import('../dag/RunBuilder').then((module) => ({ default: module.RunBuilder })),
);

function findDiffTargetDispatch(
  detailsById: Readonly<Record<string, OrchRunDetail>>,
  workspacePath: string,
): { detail: OrchRunDetail; dispatch: OrchRunDetail['dispatches'][number] } | null {
  const candidates = Object.values(detailsById).sort((a, b) => b.run.updatedAt - a.run.updatedAt);
  for (const detail of candidates) {
    const match = detail.dispatches.findLast(
      (d) => d.worktreePath === workspacePath || detail.run.repoPath === workspacePath,
    );
    if (match) return { detail, dispatch: match };
  }
  return null;
}

const updateEditorCursor = useStudioLiveStore.getState().setEditorCursor;

function EditorCursorBadge({ active }: { active: boolean }) {
  const cursor = useStudioLiveStore((state) => state.editorCursor);
  if (!active || !cursor) return null;
  return (
    <span className="hidden sm:inline tnum">
      Ln {String(cursor.line)}, Col {String(cursor.col)} · {cursor.language} · UTF-8
    </span>
  );
}

export function AgentStudio() {
  const [tabsState, setTabsState] = useState<IdeTabsState>(() => loadPersistedTabs());
  const [leftOpen, setLeftOpen] = useState(true);
  const [leftMode, setLeftMode] = useState<LeftSidebarMode>('sessions');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('changes');
  const [quickOpen, setQuickOpen] = useState(false);
  const [vaultEntryId, setVaultEntryId] = useState<string | null>(null);
  const [createFileNonce, setCreateFileNonce] = useState(0);
  const [nodeDraft, setNodeDraft] = useState<SaveNodeDraft | null>(null);
  const [handledLaunchId, setHandledLaunchId] = useState(0);
  const agentLaunchRequest = useUi((s) => s.agentLaunchRequest);
  const clearAgentLaunchRequest = useUi((s) => s.clearAgentLaunchRequest);
  const {
    agents,
    runs,
    setRuns,
    runsById,
    workspaces,
    selectedWorkspacePath,
    setSelectedWorkspacePath,
    detailsById,
    setDetailsById,
    seedByTabId,
    setSeedByTabId,
    linkedNodeByRunId,
    setLinkedNodeByRunId,
    refreshAll,
    refreshAgents,
    refreshTree,
    refreshDiff,
    refreshWorkspace,
    treeNonce,
    diffNonce,
  } = useStudioOrchestration({ tabsState, setTabsState });

  const defaultAgentId: AgentId = useMemo(
    () => agents.find((a) => a.installed)?.id ?? 'kimi',
    [agents],
  );

  const tabsRef = useRef(tabsState);

  // Persist tab workspace state across reloads without synchronous writes on every mutation.
  useEffect(() => {
    tabsRef.current = tabsState;
    const timer = window.setTimeout(() => {
      savePersistedTabs(tabsRef.current);
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  }, [tabsState]);
  useEffect(() => {
    const flush = (): void => {
      savePersistedTabs(tabsRef.current);
    };
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, []);

  // Consume "Launch in Agent Studio" requests originating from any Brain Knowledge Graph node.
  if (agentLaunchRequest && agentLaunchRequest.id !== handledLaunchId) {
    setHandledLaunchId(agentLaunchRequest.id);
    const nextTabs = openAgentSessionTab(tabsState, {
      agentId: defaultAgentId,
      workspacePath: selectedWorkspacePath,
      title: agentLaunchRequest.title.slice(0, 48),
    });
    const grp = nextTabs.groups.find((g) => g.id === nextTabs.activeGroupId) ?? nextTabs.groups[0];
    setTabsState(nextTabs);
    if (grp.activeTabId) {
      setSeedByTabId((seeds) => ({
        ...seeds,
        [grp.activeTabId as string]: {
          prompt: agentLaunchRequest.spec,
          nodeId: agentLaunchRequest.nodeId,
        },
      }));
    }
  }

  useEffect(() => {
    if (agentLaunchRequest && agentLaunchRequest.id === handledLaunchId) {
      clearAgentLaunchRequest();
    }
  }, [agentLaunchRequest, clearAgentLaunchRequest, handledLaunchId]);

  const activeGroup =
    tabsState.groups.find((g) => g.id === tabsState.activeGroupId) ?? tabsState.groups[0];
  const activeTab = activeGroup.activeTabId
    ? (tabsState.tabs[activeGroup.activeTabId] ?? null)
    : null;
  const activeRunId = activeTab?.kind === 'agent' ? activeTab.runId : null;
  const activeDetail = activeRunId ? (detailsById[activeRunId] ?? null) : null;
  const activeTask =
    activeDetail?.tasks.find(
      (t) => t.id === (activeTab?.kind === 'agent' ? activeTab.taskId : null),
    ) ??
    activeDetail?.tasks[0] ??
    null;
  const activeDispatch = activeTask
    ? (activeDetail?.dispatches.findLast((d) => d.taskId === activeTask.id) ?? null)
    : null;
  const activeFilePath = activeTab?.kind === 'editor' ? activeTab.relPath : null;

  // Resolve the active workspace folder (preferring active tab's worktree/folder, else selected workspace).
  const activeWorkspacePath = useMemo(() => {
    if (
      activeTab?.kind === 'editor' ||
      activeTab?.kind === 'diff' ||
      activeTab?.kind === 'terminal' ||
      activeTab?.kind === 'git'
    ) {
      return activeTab.workspacePath;
    }
    if (activeDispatch?.worktreePath) return activeDispatch.worktreePath;
    if (activeDetail?.run.repoPath) return activeDetail.run.repoPath;
    if (
      (activeTab?.kind === 'agent' ||
        activeTab?.kind === 'dag' ||
        activeTab?.kind === 'spec' ||
        activeTab?.kind === 'preview' ||
        activeTab?.kind === 'automations') &&
      activeTab.workspacePath
    ) {
      return activeTab.workspacePath;
    }
    return selectedWorkspacePath;
  }, [activeDetail, activeDispatch, activeTab, selectedWorkspacePath]);

  const {
    activeWorkspaceMeta,
    workspacePorts,
    treeEntries,
    treeLoading,
    gitStatusByPath,
    showHidden,
    setShowHidden,
    inspectorDiff,
    activeCostSummary,
    hibernationStatus,
    hibernationPending,
    refreshHibernationStatus,
    handleHibernateIdle,
    handleWakeHibernatedResource,
  } = useStudioWorkspace({
    activeWorkspacePath,
    activeDispatch,
    activeRunId,
    activeDetailUpdatedAt: activeDetail?.run.updatedAt,
    workspaces,
    inspectorOpen,
    inspectorTab,
    treeNonce,
    diffNonce,
    refreshWorkspace,
  });

  const handlePickFolder = useCallback(() => {
    void orchestrationBridge()
      .pickRepo()
      .then((picked) => {
        if (!picked) return;
        setSelectedWorkspacePath(picked.path);
        setLeftOpen(true);
        setLeftMode('explorer');
        refreshTree();
        refreshAll();
      })
      .catch(() => undefined);
  }, [refreshAll, refreshTree, setSelectedWorkspacePath]);

  const handlePickPdf = useCallback((groupId?: TabGroupId) => {
    void orchestrationBridge()
      .pickPdfFile()
      .then((picked) => {
        if (!picked) return;
        setTabsState((prev) =>
          openEditorTab(prev, {
            workspacePath: picked.workspacePath,
            relPath: picked.relPath,
            preview: false,
            ...(groupId !== undefined ? { groupId } : {}),
          }),
        );
      })
      .catch(() => {
        toastError('Could not open PDF document');
      });
  }, []);

  const handleOpenFile = useCallback(
    (relPath: string, opts: { preview: boolean; jumpLine?: number }, groupId?: TabGroupId) => {
      if (!activeWorkspacePath) return;
      setTabsState((prev) =>
        openEditorTab(prev, {
          workspacePath: activeWorkspacePath,
          relPath,
          preview: opts.preview,
          ...(opts.jumpLine !== undefined ? { jumpLine: opts.jumpLine } : {}),
          ...(groupId !== undefined ? { groupId } : {}),
        }),
      );
    },
    [activeWorkspacePath],
  );

  const handleNewAgentSession = useCallback(
    (opts?: { agentId?: AgentId; repoPath?: string | null; groupId?: TabGroupId }) => {
      const chosenAgent = opts?.agentId ?? defaultAgentId;
      const chosenRepo = opts?.repoPath !== undefined ? opts.repoPath : activeWorkspacePath;
      const label = agents.find((a) => a.id === chosenAgent)?.label ?? 'New session';
      setTabsState((prev) =>
        openAgentSessionTab(prev, {
          agentId: chosenAgent,
          workspacePath: chosenRepo,
          title: label,
          ...(opts?.groupId !== undefined ? { groupId: opts.groupId } : {}),
        }),
      );
    },
    [activeWorkspacePath, agents, defaultAgentId],
  );

  const handleOpenInspector = useCallback(
    (tab: InspectorTab) => {
      setInspectorTab((prevTab) => {
        if (inspectorOpen && prevTab === tab) {
          setInspectorOpen(false);
          return prevTab;
        }
        setInspectorOpen(true);
        return tab;
      });
    },
    [inspectorOpen],
  );

  const handleTriggerNewFile = useCallback(() => {
    if (!activeWorkspacePath) {
      handlePickFolder();
      return;
    }
    setLeftOpen(true);
    setLeftMode('explorer');
    setCreateFileNonce((n) => n + 1);
  }, [activeWorkspacePath, handlePickFolder]);

  const findDiffTarget = useCallback(
    (workspacePath: string) => findDiffTargetDispatch(detailsById, workspacePath),
    [detailsById],
  );
  const {
    handleSelectRun,
    handleLaunchSpecDag,
    handleDeleteRun,
    handleSaveRunAsNode,
    handleResumeVaultEntry,
    handleOpenVaultPty,
    handleSendDiffReviewComments,
  } = useStudioSessionActions({
    defaultAgentId,
    runsById,
    detailsById,
    setRuns,
    setDetailsById,
    setSelectedWorkspacePath,
    setTabsState,
    setNodeDraft,
    setVaultEntryId,
    refreshAll,
    findDiffTarget,
  });

  const workspaceCommands = useMemo<WorkspaceCommand[]>(
    () => [
      {
        id: 'new-agent',
        title: 'New Agent Session',
        detail: 'Start an agent session in the current workspace',
        keywords: ['chat', 'session', 'claude', 'codex', 'gemini', 'kimi'],
        shortcut: ['⌘', 'T'],
      },
      ...(activeWorkspacePath
        ? [
            {
              id: 'new-terminal' as const,
              title: 'New Terminal',
              detail: 'Open an interactive terminal in the current workspace',
              keywords: ['shell', 'pty', 'console'],
            },
          ]
        : []),
      {
        id: 'open-preview',
        title: 'Open Preview',
        detail: 'Open the embedded browser preview',
        keywords: ['browser', 'localhost', 'web'],
      },
      ...(activeWorkspacePath
        ? [
            {
              id: 'open-git' as const,
              title: 'Open Git Workbench',
              detail: 'Review status, branches, commits, and GitHub state',
              keywords: ['source control', 'branch', 'commit'],
            },
            {
              id: 'open-changes' as const,
              title: 'Open Changes',
              detail: 'Review the current workspace diff',
              keywords: ['diff', 'review', 'modified files'],
            },
          ]
        : []),
      {
        id: 'open-spec',
        title: 'Open Spec Studio',
        detail: 'Draft a specification and launch a task DAG',
        keywords: ['plan', 'requirements', 'dag'],
      },
      {
        id: 'toggle-split',
        title: tabsState.groups.length === 2 ? 'Merge Split View' : 'Split View Right',
        detail:
          tabsState.groups.length === 2
            ? 'Return to one editor group'
            : 'Open a second editor group',
        keywords: ['editor', 'pane', 'layout'],
        shortcut: ['⌘', 'D'],
      },
      {
        id: 'toggle-inspector',
        title: inspectorOpen ? 'Close Inspector' : 'Open Inspector',
        detail: 'Toggle changes, run details, and debug tools',
        keywords: ['sidebar', 'panel', 'debug'],
        shortcut: ['⌘', 'L'],
      },
    ],
    [activeWorkspacePath, inspectorOpen, tabsState.groups.length],
  );

  const handleWorkspaceCommand = useCallback(
    (command: WorkspaceCommand): void => {
      switch (command.id) {
        case 'new-agent':
          handleNewAgentSession();
          break;
        case 'new-terminal':
          if (activeWorkspacePath) {
            setTabsState((previous) =>
              openTerminalTab(previous, { workspacePath: activeWorkspacePath }),
            );
          }
          break;
        case 'open-preview':
          setTabsState((previous) =>
            openPreviewTab(previous, {
              url: workspacePorts[0]?.url ?? 'http://localhost:5173',
              workspacePath: activeWorkspacePath,
            }),
          );
          break;
        case 'open-git':
          if (activeWorkspacePath) {
            setTabsState((previous) => openGitTab(previous, activeWorkspacePath));
          }
          break;
        case 'open-spec':
          setTabsState((previous) => openSpecTab(previous, activeWorkspacePath));
          break;
        case 'open-changes':
          if (activeWorkspacePath) {
            setTabsState((previous) => openDiffTab(previous, activeWorkspacePath));
          }
          break;
        case 'toggle-split':
          setTabsState((previous) => splitRight(previous, defaultAgentId, activeWorkspacePath));
          break;
        case 'toggle-inspector':
          setInspectorOpen((open) => !open);
          break;
      }
    },
    [activeWorkspacePath, defaultAgentId, handleNewAgentSession, workspacePorts],
  );

  // Orca-aligned IDE keyboard shortcuts (scoped while Agent Studio is mounted).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'p' && !e.shiftKey && !e.altKey) {
        if (!activeWorkspacePath) return;
        e.preventDefault();
        setQuickOpen((v) => !v);
      } else if (key === 'd' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setTabsState((prev) => splitRight(prev, defaultAgentId, activeWorkspacePath));
      } else if (key === 'b' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setLeftOpen((v) => !v);
      } else if (key === 'e' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setLeftOpen(true);
        setLeftMode((m) => (m === 'explorer' ? 'sessions' : 'explorer'));
      } else if (key === 'l' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setInspectorOpen((v) => !v);
      } else if (key === 't' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleNewAgentSession();
      } else if (key === 'w' && !e.shiftKey && !e.altKey) {
        const grp =
          tabsState.groups.find((g) => g.id === tabsState.activeGroupId) ?? tabsState.groups[0];
        const targetTabId = grp.activeTabId;
        if (targetTabId) {
          e.preventDefault();
          setTabsState((prev) => closeTab(prev, grp.id, targetTabId));
        }
      } else if (e.shiftKey && key === ']') {
        e.preventDefault();
        setTabsState((prev) => cycleTab(prev, 1));
      } else if (e.shiftKey && key === '[') {
        e.preventDefault();
        setTabsState((prev) => cycleTab(prev, -1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    activeWorkspacePath,
    defaultAgentId,
    handleNewAgentSession,
    tabsState.activeGroupId,
    tabsState.groups,
  ]);

  const isSplit = tabsState.groups.length === 2;

  const handlePreviewUrlChange = useCallback((tabId: string, nextUrl: string) => {
    setTabsState((prev) => {
      const tab = prev.tabs[tabId];
      if (!tab || tab.kind !== 'preview' || tab.url === nextUrl) return prev;
      return { ...prev, tabs: { ...prev.tabs, [tabId]: { ...tab, url: nextUrl } } };
    });
  }, []);

  const renderGroupPane = (group: TabGroup) => {
    const focused = tabsState.activeGroupId === group.id;
    const currentTab = group.activeTabId ? (tabsState.tabs[group.activeTabId] ?? null) : null;
    const currentGitAuthorAgentId =
      currentTab?.kind === 'git'
        ? (findDiffTargetDispatch(detailsById, currentTab.workspacePath)?.dispatch.agentId ?? null)
        : null;

    return (
      <div
        key={group.id}
        onMouseDown={() => {
          if (!focused) setTabsState((prev) => focusGroup(prev, group.id));
        }}
        className={cx(
          'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
          group.id === 'secondary' && 'border-t border-hair lg:border-l lg:border-t-0',
        )}
      >
        <StudioNewTabActionsProvider
          value={{
            onOpenSpec: () => {
              setTabsState((prev) => openSpecTab(prev, activeWorkspacePath, group.id));
            },
            onOpenGit: () => {
              if (activeWorkspacePath) {
                setTabsState((prev) => openGitTab(prev, activeWorkspacePath, group.id));
              }
            },
          }}
        >
          <UnifiedTabBar
            group={group}
            tabs={tabsState.tabs}
            isFocusedGroup={focused}
            isSplit={isSplit}
            agents={agents}
            runsById={runsById}
            gitStatusByPath={gitStatusByPath}
            hasWorkspace={Boolean(activeWorkspacePath)}
            onActivateTab={(gid, tid) => {
              setTabsState((prev) => activateTab(prev, gid, tid));
            }}
            onCloseTab={(gid, tid) => {
              setTabsState((prev) => closeTab(prev, gid, tid));
            }}
            onPromotePreview={(tid) => {
              setTabsState((prev) => promotePreviewTab(prev, tid));
            }}
            onTogglePin={(tid) => {
              setTabsState((prev) => togglePinTab(prev, tid));
            }}
            onRenameTab={(tid, title) => {
              setTabsState((prev) => renameTab(prev, tid, title));
            }}
            onNewAgentSession={(agentId) => {
              handleNewAgentSession({ agentId, groupId: group.id });
            }}
            onNewDag={() => {
              setTabsState((prev) =>
                openDagTab(prev, activeWorkspacePath, defaultAgentId, group.id),
              );
            }}
            onOpenChanges={() => {
              if (activeWorkspacePath) {
                setTabsState((prev) => openDiffTab(prev, activeWorkspacePath, group.id));
              }
            }}
            onQuickOpen={() => {
              setQuickOpen(true);
            }}
            onPickFolder={handlePickFolder}
            onOpenPdf={() => {
              handlePickPdf(group.id);
            }}
            onNewFile={handleTriggerNewFile}
            onNewTerminal={() => {
              if (activeWorkspacePath) {
                setTabsState((prev) =>
                  openTerminalTab(prev, { workspacePath: activeWorkspacePath, groupId: group.id }),
                );
              }
            }}
            onOpenPreview={() => {
              const firstUrl = workspacePorts[0]?.url ?? 'http://localhost:5173';
              setTabsState((prev) =>
                openPreviewTab(prev, {
                  url: firstUrl,
                  workspacePath: activeWorkspacePath,
                  groupId: group.id,
                }),
              );
            }}
            onOpenAutomations={() => {
              setTabsState((prev) => openAutomationsTab(prev, activeWorkspacePath, group.id));
            }}
            onToggleSplit={() => {
              setTabsState((prev) => splitRight(prev, defaultAgentId, activeWorkspacePath));
            }}
          />
        </StudioNewTabActionsProvider>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-void">
          <PaneErrorBoundary
            title={`Agent tab: ${currentTab?.title ?? 'empty workspace'}`}
            resetKey={currentTab?.id ?? group.id}
          >
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center text-xs text-ink-faint">
                  Loading workspace…
                </div>
              }
            >
              {!currentTab ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
                  <div className="flex flex-col gap-1">
                    <h2 className="font-display text-lg text-ink-hi">Agent Studio IDE</h2>
                    <p className="max-w-sm text-xs text-ink-lo">
                      Open multiple Claude, Kimi, Gemini, or Codex chat sessions alongside your
                      project folder explorer and live code editor.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        handleNewAgentSession({ groupId: group.id });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-sm bg-accent px-3 py-1.5 text-xs font-medium text-void hover:bg-accent/90"
                    >
                      <MessageSquarePlus size={13} aria-hidden /> New Agent Session
                    </button>
                    <button
                      type="button"
                      onClick={handlePickFolder}
                      className="inline-flex items-center gap-1.5 rounded-sm border border-soft bg-raised px-3 py-1.5 text-xs text-ink-hi hover:border-accent"
                    >
                      <FolderOpen size={13} aria-hidden /> Open Folder
                    </button>
                  </div>
                </div>
              ) : currentTab.kind === 'agent' ? (
                <AgentSessionPane
                  key={currentTab.id}
                  tab={currentTab}
                  agents={agents}
                  detail={currentTab.runId ? (detailsById[currentTab.runId] ?? null) : null}
                  diff={inspectorDiff}
                  inspectorOpen={inspectorOpen}
                  inspectorTab={inspectorTab}
                  initialSeed={seedByTabId[currentTab.id] ?? null}
                  {...(currentTab.runId && linkedNodeByRunId[currentTab.runId]
                    ? { linkedNodeId: linkedNodeByRunId[currentTab.runId] }
                    : {})}
                  onBindRun={(tabId, created) => {
                    setDetailsById((prev) => ({ ...prev, [created.run.id]: created }));
                    if (created.run.repoPath) setSelectedWorkspacePath(created.run.repoPath);
                    const seed = seedByTabId[tabId];
                    if (seed) {
                      setLinkedNodeByRunId((prev) => ({ ...prev, [created.run.id]: seed.nodeId }));
                      setSeedByTabId((prev) =>
                        Object.fromEntries(Object.entries(prev).filter(([k]) => k !== tabId)),
                      );
                    }
                    setTabsState((prev) =>
                      bindAgentTabRun(prev, tabId, {
                        runId: created.run.id,
                        taskId: created.tasks[0]?.id ?? null,
                        title: created.run.objective,
                        agentId: created.tasks[0]?.agentId ?? currentTab.agentId,
                        workspacePath: created.run.repoPath,
                      }),
                    );
                    refreshAll();
                  }}
                  onDetailUpdated={(next) => {
                    setDetailsById((prev) => ({ ...prev, [next.run.id]: next }));
                    refreshAll();
                  }}
                  onSelectTask={(tabId, taskId) => {
                    setTabsState((prev) => {
                      const t = prev.tabs[tabId];
                      if (!t || t.kind !== 'agent') return prev;
                      return { ...prev, tabs: { ...prev.tabs, [tabId]: { ...t, taskId } } };
                    });
                  }}
                  onSaveAsNode={setNodeDraft}
                  onDeleteRun={handleDeleteRun}
                  onHandoffCreated={(created) => {
                    setDetailsById((prev) => ({ ...prev, [created.run.id]: created }));
                    setTabsState((prev) =>
                      openAgentSessionTab(prev, {
                        agentId: created.tasks[0]?.agentId ?? defaultAgentId,
                        workspacePath: created.run.repoPath,
                        runId: created.run.id,
                        taskId: created.tasks[0]?.id ?? null,
                        title: created.run.objective,
                        groupId: group.id,
                      }),
                    );
                    refreshAll();
                  }}
                  onOpenPtyHandoff={(opts) => {
                    setTabsState((prev) =>
                      openTerminalTab(prev, {
                        ...opts,
                        groupId: group.id,
                      }),
                    );
                  }}
                  onOpenInspector={handleOpenInspector}
                  onToggleInspector={() => {
                    setInspectorOpen((v) => !v);
                  }}
                  onOpenFile={(rel, opts) => {
                    handleOpenFile(rel, opts, group.id);
                  }}
                />
              ) : currentTab.kind === 'editor' ? (
                currentTab.relPath.toLowerCase().endsWith('.pdf') ? (
                  <PdfViewerPane
                    key={`${currentTab.workspacePath}::${currentTab.relPath}`}
                    workspacePath={currentTab.workspacePath}
                    relPath={currentTab.relPath}
                    onSaveAsNode={({ title, body, tags }) => {
                      setNodeDraft({ title, body, tags, defaultType: 'paper' });
                    }}
                  />
                ) : (
                  <CodeEditorPane
                    key={`${currentTab.workspacePath}::${currentTab.relPath}`}
                    workspacePath={currentTab.workspacePath}
                    relPath={currentTab.relPath}
                    {...(currentTab.jumpLine !== undefined
                      ? { jumpLine: currentTab.jumpLine }
                      : {})}
                    {...(currentTab.jumpNonce !== undefined
                      ? { jumpNonce: currentTab.jumpNonce }
                      : {})}
                    onDirtyChange={(dirty) => {
                      setTabsState((prev) => setTabDirty(prev, currentTab.id, dirty));
                    }}
                    onSaved={() => {
                      refreshWorkspace();
                    }}
                    onCursorChange={updateEditorCursor}
                    onNavigateToFile={({ relPath: targetPath, line }) => {
                      setTabsState((prev) =>
                        openEditorTab(prev, {
                          workspacePath: currentTab.workspacePath,
                          relPath: targetPath,
                          preview: false,
                          jumpLine: line,
                          groupId: group.id,
                        }),
                      );
                    }}
                    onSaveAsNode={({ title, body, tags }) => {
                      setNodeDraft({ title, body, tags, defaultType: 'document' });
                    }}
                    onFixDiagnosticsWithAgent={(prompt) => {
                      void handleSendDiffReviewComments(currentTab.workspacePath, prompt, group.id);
                    }}
                  />
                )
              ) : currentTab.kind === 'diff' ? (
                <WorkspaceDiffPane
                  workspacePath={currentTab.workspacePath}
                  targetAgentLabel={
                    agents.find(
                      (a) =>
                        a.id ===
                        (findDiffTargetDispatch(detailsById, currentTab.workspacePath)?.dispatch
                          .agentId ?? defaultAgentId),
                    )?.label ?? defaultAgentId
                  }
                  onOpenFile={(rel, jumpLine) => {
                    handleOpenFile(
                      rel,
                      { preview: false, ...(jumpLine !== undefined ? { jumpLine } : {}) },
                      group.id,
                    );
                  }}
                  onSendReviewComments={(prompt) =>
                    handleSendDiffReviewComments(currentTab.workspacePath, prompt, group.id)
                  }
                />
              ) : currentTab.kind === 'spec' ? (
                <Suspense
                  fallback={
                    <div className="flex flex-1 items-center justify-center text-xs text-ink-faint">
                      Loading Spec Studio…
                    </div>
                  }
                >
                  <SpecStudioPane
                    workspacePath={currentTab.workspacePath ?? activeWorkspacePath}
                    agents={agents}
                    defaultAgentId={defaultAgentId}
                    onLaunchDag={(input) => handleLaunchSpecDag(input, group.id)}
                    onOpenRun={handleSelectRun}
                  />
                </Suspense>
              ) : currentTab.kind === 'git' ? (
                <Suspense
                  fallback={
                    <div className="flex flex-1 items-center justify-center text-xs text-ink-faint">
                      Loading Git Workbench…
                    </div>
                  }
                >
                  <GitWorkbenchPane
                    workspacePath={currentTab.workspacePath}
                    api={orchestrationBridge()}
                    {...(currentGitAuthorAgentId ? { authorAgentId: currentGitAuthorAgentId } : {})}
                    onOpenFile={(relPath, jumpLine) => {
                      setTabsState((prev) =>
                        openEditorTab(prev, {
                          workspacePath: currentTab.workspacePath,
                          relPath,
                          preview: false,
                          ...(jumpLine !== undefined ? { jumpLine } : {}),
                          groupId: group.id,
                        }),
                      );
                    }}
                    onSendToAgent={(prompt) =>
                      handleSendDiffReviewComments(currentTab.workspacePath, prompt, group.id)
                    }
                  />
                </Suspense>
              ) : currentTab.kind === 'terminal' ? (
                <Suspense
                  fallback={
                    <div className="flex flex-1 items-center justify-center text-xs text-ink-faint">
                      Loading terminal…
                    </div>
                  }
                >
                  <InteractiveTerminalPane
                    key={currentTab.id}
                    workspacePath={currentTab.workspacePath}
                    {...(currentTab.agentId ? { initialAgentId: currentTab.agentId } : {})}
                    {...(currentTab.sessionId ? { initialSessionId: currentTab.sessionId } : {})}
                    {...(currentTab.initialCommand
                      ? { initialCommand: currentTab.initialCommand }
                      : {})}
                    initialTitle={currentTab.title}
                    onSendOutputToAgent={(prompt) => {
                      void handleSendDiffReviewComments(currentTab.workspacePath, prompt, group.id);
                    }}
                  />
                </Suspense>
              ) : currentTab.kind === 'preview' ? (
                <PreviewBrowserPane
                  key={currentTab.id}
                  tabId={currentTab.id}
                  initialUrl={currentTab.url}
                  workspacePath={currentTab.workspacePath ?? activeWorkspacePath}
                  ports={workspacePorts}
                  overlayHidden={quickOpen || Boolean(nodeDraft) || Boolean(vaultEntryId)}
                  onUrlChange={handlePreviewUrlChange}
                  onSendToAgent={(prompt) => {
                    const targetWs = currentTab.workspacePath ?? activeWorkspacePath;
                    if (targetWs) {
                      void handleSendDiffReviewComments(targetWs, prompt, group.id);
                    }
                  }}
                />
              ) : currentTab.kind === 'automations' ? (
                <AutomationsPane
                  workspacePath={activeWorkspacePath}
                  agents={agents}
                  defaultAgentId={defaultAgentId}
                  onOpenBotFile={(wsPath, relPath) => {
                    setTabsState((prev) =>
                      openEditorTab(prev, {
                        workspacePath: wsPath,
                        relPath,
                        preview: false,
                        groupId: group.id,
                      }),
                    );
                  }}
                  onOpenRun={handleSelectRun}
                />
              ) : (
                <RunBuilder
                  key={currentTab.id}
                  agents={agents}
                  {...(currentTab.initialAgent !== undefined
                    ? { initialAgent: currentTab.initialAgent }
                    : {})}
                  initialRepoPath={currentTab.workspacePath}
                  defaultMode="dag"
                  onCreated={(created) => {
                    setDetailsById((prev) => ({ ...prev, [created.run.id]: created }));
                    if (created.run.repoPath) setSelectedWorkspacePath(created.run.repoPath);
                    setTabsState((prev) => {
                      const closed = closeTab(prev, group.id, currentTab.id);
                      return openAgentSessionTab(closed, {
                        agentId: created.tasks[0]?.agentId ?? defaultAgentId,
                        workspacePath: created.run.repoPath,
                        runId: created.run.id,
                        taskId: created.tasks[0]?.id ?? null,
                        title: created.run.objective,
                        groupId: group.id,
                      });
                    });
                    refreshAll();
                  }}
                  onCancel={() => {
                    setTabsState((prev) => closeTab(prev, group.id, currentTab.id));
                  }}
                />
              )}
            </Suspense>
          </PaneErrorBoundary>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-dvh min-h-0 flex-col pt-(--titlebar-h)">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        {leftOpen && (
          <WorkspaceSidebar
            mode={leftMode}
            agents={agents}
            runs={runs}
            workspaces={workspaces}
            activeWorkspacePath={activeWorkspacePath}
            selectedRunId={activeRunId}
            activeFilePath={activeFilePath}
            treeEntries={treeEntries}
            treeLoading={treeLoading}
            showHidden={showHidden}
            createFileNonce={createFileNonce}
            onModeChange={setLeftMode}
            onSelectWorkspace={(wsPath) => {
              setSelectedWorkspacePath(wsPath);
              refreshTree();
            }}
            onPickFolder={handlePickFolder}
            onSelectRun={handleSelectRun}
            onDeleteRun={handleDeleteRun}
            onSaveRunAsNode={handleSaveRunAsNode}
            onNewSession={(opts) => {
              handleNewAgentSession(opts);
            }}
            onOpenFile={(rel, opts) => {
              handleOpenFile(rel, opts);
            }}
            onEntryRenamed={(oldRel, newRel) => {
              if (!activeWorkspacePath) return;
              setTabsState((prev) =>
                updateEditorPathAfterRename(prev, activeWorkspacePath, oldRel, newRel),
              );
            }}
            onToggleHidden={() => {
              setShowHidden((v) => !v);
            }}
            onRefreshTree={refreshTree}
            onRefresh={refreshAgents}
          />
        )}

        {/* Center Unified Multi-Tab & Split-Pane IDE Workspace */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row">
            {tabsState.groups.map((group) => renderGroupPane(group))}
          </div>

          {inspectorOpen && (
            <PaneErrorBoundary title="Workspace inspector" resetKey={activeTab?.id ?? inspectorTab}>
              <RightInspector
                tab={inspectorTab}
                workspacePath={activeWorkspacePath}
                detail={activeDetail}
                task={activeTask}
                dispatch={activeDispatch}
                diff={inspectorDiff}
                costSummary={activeCostSummary}
                hibernationStatus={hibernationStatus}
                hibernationPending={hibernationPending}
                onHibernationRefresh={() => {
                  void refreshHibernationStatus();
                }}
                onHibernateIdle={() => {
                  void handleHibernateIdle();
                }}
                onWakeHibernatedResource={(resourceId) => {
                  void handleWakeHibernatedResource(resourceId);
                }}
                onRefreshDiff={refreshDiff}
                onOpenFile={(rel, opts) => {
                  handleOpenFile(rel, opts);
                }}
                {...(activeWorkspacePath
                  ? {
                      onOpenReviewDiff: () => {
                        setTabsState((prev) => openDiffTab(prev, activeWorkspacePath));
                      },
                    }
                  : {})}
                {...(activeDispatch
                  ? {
                      onRequestHandoff: () => {
                        void orchestrationBridge()
                          .handoffDispatch({
                            dispatchId: activeDispatch.id,
                            targetAgentId: activeDispatch.agentId,
                          })
                          .then((created) => {
                            setDetailsById((prev) => ({ ...prev, [created.run.id]: created }));
                            setTabsState((prev) =>
                              openAgentSessionTab(prev, {
                                agentId: created.tasks[0]?.agentId ?? activeDispatch.agentId,
                                workspacePath: created.run.repoPath,
                                runId: created.run.id,
                                taskId: created.tasks[0]?.id ?? null,
                                title: created.run.objective,
                              }),
                            );
                            refreshAll();
                          })
                          .catch((err: unknown) => {
                            toastError(
                              err instanceof Error ? err.message : 'Compaction handoff failed.',
                            );
                          });
                      },
                    }
                  : {})}
                onTabChange={setInspectorTab}
                onSelectTask={(taskId) => {
                  if (activeTab?.kind === 'agent') {
                    setTabsState((prev) => ({
                      ...prev,
                      tabs: { ...prev.tabs, [activeTab.id]: { ...activeTab, taskId } },
                    }));
                  }
                }}
                onClose={() => {
                  setInspectorOpen(false);
                }}
              />
            </PaneErrorBoundary>
          )}
        </div>
      </div>

      {/* Orca 24px Bottom IDE StatusBar */}
      <footer
        aria-label="IDE status bar"
        className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-hair bg-base px-2.5 font-mono text-[11px] text-ink-faint select-none"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            title="Toggle left sidebar (⌘B)"
            aria-label="Toggle left sidebar"
            onClick={() => {
              setLeftOpen((v) => !v);
            }}
            className={cx('hover:text-ink-hi', leftOpen && 'text-ink-lo')}
          >
            <PanelLeft size={12} aria-hidden />
          </button>
          {activeWorkspacePath ? (
            <button
              type="button"
              onClick={handlePickFolder}
              title={activeWorkspacePath}
              className="inline-flex min-w-0 items-center gap-1.5 truncate text-ink-lo hover:text-ink-hi"
            >
              <span className="truncate">{repoBasename(activeWorkspacePath)}</span>
              {(activeWorkspaceMeta?.branch || activeDispatch?.branchName) && (
                <span className="inline-flex shrink-0 items-center gap-0.5 text-ink-faint">
                  <GitBranch size={10} aria-hidden />
                  {activeDispatch?.branchName ?? activeWorkspaceMeta?.branch}
                </span>
              )}
            </button>
          ) : (
            <button type="button" onClick={handlePickFolder} className="hover:text-ink-hi">
              Open folder…
            </button>
          )}
          {workspacePorts.slice(0, 2).map((p) => (
            <button
              key={`${String(p.port)}-${String(p.pid)}`}
              type="button"
              title={`Open ${p.url} in Embedded Preview (${p.processName})`}
              onClick={() => {
                setTabsState((prev) =>
                  openPreviewTab(prev, { url: p.url, workspacePath: activeWorkspacePath }),
                );
              }}
              className="hidden items-center gap-1 rounded-xs bg-accent/12 px-1.5 py-0.25 text-accent hover:bg-accent/20 sm:inline-flex"
            >
              <Globe size={10} aria-hidden />
              <span>:{String(p.port)}</span>
            </button>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <EditorCursorBadge active={activeTab?.kind === 'editor'} />
          <CostBudgetPill summary={activeCostSummary} />
          <QuotaStatusPill />
          <span className="hidden xl:inline text-ink-faint/80">
            ⌘P File · ⌘E Explorer · ⌘T Session · ⌘D Split
          </span>
          <button
            type="button"
            title="Toggle right inspector (⌘L)"
            aria-label="Toggle right inspector"
            onClick={() => {
              setInspectorOpen((v) => !v);
            }}
            className={cx('hover:text-ink-hi', inspectorOpen && 'text-ink-lo')}
          >
            <PanelRight size={12} aria-hidden />
          </button>
        </div>
      </footer>

      <QuickOpenDialog
        open={quickOpen}
        workspaceName={activeWorkspacePath ? repoBasename(activeWorkspacePath) : 'workspace'}
        workspacePath={activeWorkspacePath}
        entries={treeEntries}
        commands={workspaceCommands}
        onSelectCommand={handleWorkspaceCommand}
        onClose={() => {
          setQuickOpen(false);
        }}
        onSelect={(relPath, jumpLine) => {
          handleOpenFile(relPath, {
            preview: false,
            ...(jumpLine !== undefined ? { jumpLine } : {}),
          });
        }}
        onSelectVaultEntry={(entry: OrchVaultEntry) => {
          if (entry.source === 'brain' && entry.runId) {
            handleSelectRun(entry.runId);
            return;
          }
          setVaultEntryId(entry.id);
        }}
      />

      <Suspense fallback={null}>
        {vaultEntryId && (
          <VaultTranscriptDialog
            entryId={vaultEntryId}
            onClose={() => {
              setVaultEntryId(null);
            }}
            onResume={(entry) => {
              void handleResumeVaultEntry(entry);
            }}
            onOpenPty={handleOpenVaultPty}
            onSave={(draft) => {
              setNodeDraft(draft);
              setVaultEntryId(null);
            }}
          />
        )}
      </Suspense>

      <SaveSessionNodeDialog
        draft={nodeDraft}
        onClose={() => {
          setNodeDraft(null);
        }}
      />
    </div>
  );
}
