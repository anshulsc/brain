import type { AgentId } from './agentMeta';

export type TabGroupId = 'primary' | 'secondary';

export interface AgentSessionTab {
  id: string;
  kind: 'agent';
  title: string;
  customTitle?: string;
  agentId: AgentId;
  runId: string | null;
  taskId: string | null;
  workspacePath: string | null;
  unreadDone?: boolean;
  isPinned?: boolean;
  createdAt: number;
}

export interface EditorFileTab {
  id: string;
  kind: 'editor';
  title: string;
  workspacePath: string;
  relPath: string;
  isPreview?: boolean;
  isPinned?: boolean;
  isDirty?: boolean;
  jumpLine?: number;
  jumpNonce?: number;
  createdAt: number;
}

export interface WorkspaceDiffTab {
  id: string;
  kind: 'diff';
  title: string;
  workspacePath: string;
  isPinned?: boolean;
  createdAt: number;
}

export interface DagBuilderTab {
  id: string;
  kind: 'dag';
  title: string;
  workspacePath: string | null;
  initialAgent?: AgentId;
  isPinned?: boolean;
  createdAt: number;
}

export interface SpecStudioTab {
  id: string;
  kind: 'spec';
  title: string;
  workspacePath: string | null;
  isPinned?: boolean;
  createdAt: number;
}

export interface GitWorkbenchTab {
  id: string;
  kind: 'git';
  title: string;
  workspacePath: string;
  isPinned?: boolean;
  createdAt: number;
}

export interface InteractiveTerminalTab {
  id: string;
  kind: 'terminal';
  title: string;
  workspacePath: string;
  agentId?: AgentId;
  sessionId?: string;
  initialCommand?: string;
  isPinned?: boolean;
  createdAt: number;
}

export interface PreviewBrowserTab {
  id: string;
  kind: 'preview';
  title: string;
  url: string;
  workspacePath: string | null;
  isPinned?: boolean;
  createdAt: number;
}

export interface AutomationsTab {
  id: string;
  kind: 'automations';
  title: string;
  workspacePath: string | null;
  isPinned?: boolean;
  createdAt: number;
}

export type IdeTab =
  | AgentSessionTab
  | EditorFileTab
  | WorkspaceDiffTab
  | DagBuilderTab
  | SpecStudioTab
  | GitWorkbenchTab
  | InteractiveTerminalTab
  | PreviewBrowserTab
  | AutomationsTab;

export interface TabGroup {
  id: TabGroupId;
  tabIds: string[];
  activeTabId: string | null;
  recentTabIds: string[];
}

export interface IdeTabsState {
  tabs: Record<string, IdeTab>;
  groups: [TabGroup] | [TabGroup, TabGroup];
  activeGroupId: TabGroupId;
}

const STORAGE_KEY = 'brain.ide.tabs.v1';
let tabCounter = 0;

function nextTabId(prefix: string): string {
  tabCounter += 1;
  return `${prefix}_${String(Date.now())}_${String(tabCounter)}`;
}

export function fileBasename(relPath: string): string {
  const clean = relPath.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

export function createInitialTabsState(): IdeTabsState {
  return {
    tabs: {},
    groups: [{ id: 'primary', tabIds: [], activeTabId: null, recentTabIds: [] }],
    activeGroupId: 'primary',
  };
}

function getGroup(state: IdeTabsState, groupId: TabGroupId): TabGroup {
  return state.groups.find((g) => g.id === groupId) ?? state.groups[0];
}

function updateGroup(
  state: IdeTabsState,
  groupId: TabGroupId,
  updater: (group: TabGroup) => TabGroup,
): [TabGroup] | [TabGroup, TabGroup] {
  if (state.groups.length === 1) {
    return [state.groups[0].id === groupId ? updater(state.groups[0]) : state.groups[0]];
  }
  return [
    state.groups[0].id === groupId ? updater(state.groups[0]) : state.groups[0],
    state.groups[1].id === groupId ? updater(state.groups[1]) : state.groups[1],
  ];
}

function pushMru(recent: readonly string[], tabId: string): string[] {
  return [tabId, ...recent.filter((id) => id !== tabId)].slice(0, 32);
}

/** Keeps pinned tabs strictly partitioned at the left prefix of a group's tab strip. */
export function partitionPinnedOrder(
  tabIds: readonly string[],
  tabs: Record<string, IdeTab>,
): string[] {
  const pinned: string[] = [];
  const regular: string[] = [];
  for (const id of tabIds) {
    const t = tabs[id];
    if (!t) continue;
    if (t.isPinned) pinned.push(id);
    else regular.push(id);
  }
  return [...pinned, ...regular];
}

function findTabGroupId(state: IdeTabsState, tabId: string): TabGroupId | null {
  for (const group of state.groups) {
    if (group.tabIds.includes(tabId)) return group.id;
  }
  return null;
}

export function activateTab(state: IdeTabsState, groupId: TabGroupId, tabId: string): IdeTabsState {
  const existing = state.tabs[tabId];
  if (!existing) return state;
  const targetGroup = getGroup(state, groupId);
  if (!targetGroup.tabIds.includes(tabId)) return state;
  const nextTabs =
    existing.kind === 'agent' && existing.unreadDone
      ? { ...state.tabs, [tabId]: { ...existing, unreadDone: false } }
      : state.tabs;
  return {
    tabs: nextTabs,
    groups: updateGroup(state, groupId, (g) => ({
      ...g,
      activeTabId: tabId,
      recentTabIds: pushMru(g.recentTabIds, tabId),
    })),
    activeGroupId: groupId,
  };
}

export function focusGroup(state: IdeTabsState, groupId: TabGroupId): IdeTabsState {
  if (!state.groups.some((g) => g.id === groupId)) return state;
  return { ...state, activeGroupId: groupId };
}

export function openAgentSessionTab(
  state: IdeTabsState,
  opts: {
    agentId: AgentId;
    workspacePath: string | null;
    runId?: string | null;
    taskId?: string | null;
    title?: string;
    groupId?: TabGroupId;
  },
): IdeTabsState {
  const runId = opts.runId ?? null;
  const taskId = opts.taskId ?? null;

  // Focus existing agent tab if the same run is already open.
  if (runId) {
    for (const group of state.groups) {
      for (const id of group.tabIds) {
        const t = state.tabs[id];
        if (t?.kind === 'agent' && t.runId === runId) {
          const updated: AgentSessionTab = {
            ...t,
            ...(taskId !== null ? { taskId } : {}),
            ...(opts.title ? { title: opts.title } : {}),
            unreadDone: false,
          };
          return activateTab(
            { ...state, tabs: { ...state.tabs, [id]: updated } },
            group.id,
            id,
          );
        }
      }
    }
  }

  const targetGroupId = opts.groupId ?? state.activeGroupId;
  const id = nextTabId('agent');
  const tab: AgentSessionTab = {
    id,
    kind: 'agent',
    title: opts.title?.trim() || 'New session',
    agentId: opts.agentId,
    runId,
    taskId,
    workspacePath: opts.workspacePath,
    createdAt: Date.now(),
  };
  const nextTabs = { ...state.tabs, [id]: tab };
  const nextGroups = updateGroup(state, targetGroupId, (g) => ({
    ...g,
    tabIds: partitionPinnedOrder([...g.tabIds, id], nextTabs),
    activeTabId: id,
    recentTabIds: pushMru(g.recentTabIds, id),
  }));
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function bindAgentTabRun(
  state: IdeTabsState,
  tabId: string,
  payload: {
    runId: string;
    taskId: string | null;
    title: string;
    agentId: AgentId;
    workspacePath: string | null;
  },
): IdeTabsState {
  const tab = state.tabs[tabId];
  if (!tab || tab.kind !== 'agent') return state;
  const updated: AgentSessionTab = {
    ...tab,
    runId: payload.runId,
    taskId: payload.taskId,
    title: payload.title,
    agentId: payload.agentId,
    workspacePath: payload.workspacePath,
  };
  return { ...state, tabs: { ...state.tabs, [tabId]: updated } };
}

export function openEditorTab(
  state: IdeTabsState,
  opts: {
    workspacePath: string;
    relPath: string;
    preview?: boolean;
    jumpLine?: number;
    groupId?: TabGroupId;
  },
): IdeTabsState {
  const targetGroupId = opts.groupId ?? state.activeGroupId;
  const isPreview = opts.preview === true;

  // Reuse if already open anywhere (preferring target group first).
  const orderedGroups = [
    getGroup(state, targetGroupId),
    ...state.groups.filter((g) => g.id !== targetGroupId),
  ];
  for (const group of orderedGroups) {
    for (const id of group.tabIds) {
      const t = state.tabs[id];
      if (t?.kind === 'editor' && t.workspacePath === opts.workspacePath && t.relPath === opts.relPath) {
        const nextTab: EditorFileTab = {
          ...t,
          isPreview: isPreview ? (t.isPreview === true) : false,
          ...(opts.jumpLine !== undefined
            ? { jumpLine: opts.jumpLine, jumpNonce: (t.jumpNonce ?? 0) + 1 }
            : {}),
        };
        return activateTab(
          { ...state, tabs: { ...state.tabs, [id]: nextTab } },
          group.id,
          id,
        );
      }
    }
  }

  const group = getGroup(state, targetGroupId);
  const newId = nextTabId('file');
  const newTab: EditorFileTab = {
    id: newId,
    kind: 'editor',
    title: fileBasename(opts.relPath),
    workspacePath: opts.workspacePath,
    relPath: opts.relPath,
    isPreview,
    ...(opts.jumpLine !== undefined ? { jumpLine: opts.jumpLine, jumpNonce: 1 } : {}),
    createdAt: Date.now(),
  };

  // Orca single replaceable preview slot per group: replace existing clean unpinned preview editor tab.
  let evictedPreviewId: string | null = null;
  if (isPreview) {
    for (const id of group.tabIds) {
      const candidate = state.tabs[id];
      if (
        candidate?.kind === 'editor' &&
        candidate.isPreview === true &&
        !candidate.isPinned &&
        !candidate.isDirty
      ) {
        evictedPreviewId = id;
        break;
      }
    }
  }

  const nextTabs: Record<string, IdeTab> = Object.fromEntries(
    Object.entries(state.tabs).filter(([key]) => key !== evictedPreviewId),
  );
  nextTabs[newId] = newTab;

  const nextGroups = updateGroup(state, targetGroupId, (g) => {
    const replaced = evictedPreviewId
      ? g.tabIds.map((id) => (id === evictedPreviewId ? newId : id))
      : [...g.tabIds, newId];
    return {
      ...g,
      tabIds: partitionPinnedOrder(replaced, nextTabs),
      activeTabId: newId,
      recentTabIds: pushMru(
        evictedPreviewId ? g.recentTabIds.filter((id) => id !== evictedPreviewId) : g.recentTabIds,
        newId,
      ),
    };
  });
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function openDiffTab(
  state: IdeTabsState,
  workspacePath: string,
  groupId?: TabGroupId,
): IdeTabsState {
  for (const group of state.groups) {
    for (const id of group.tabIds) {
      const t = state.tabs[id];
      if (t?.kind === 'diff' && t.workspacePath === workspacePath) {
        return activateTab(state, group.id, id);
      }
    }
  }
  const targetGroupId = groupId ?? state.activeGroupId;
  const id = nextTabId('diff');
  const tab: WorkspaceDiffTab = {
    id,
    kind: 'diff',
    title: 'Changes',
    workspacePath,
    createdAt: Date.now(),
  };
  const nextTabs = { ...state.tabs, [id]: tab };
  const nextGroups = updateGroup(state, targetGroupId, (g) => ({
    ...g,
    tabIds: partitionPinnedOrder([...g.tabIds, id], nextTabs),
    activeTabId: id,
    recentTabIds: pushMru(g.recentTabIds, id),
  }));
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function openDagTab(
  state: IdeTabsState,
  workspacePath: string | null,
  initialAgent?: AgentId,
  groupId?: TabGroupId,
): IdeTabsState {
  const targetGroupId = groupId ?? state.activeGroupId;
  const id = nextTabId('dag');
  const tab: DagBuilderTab = {
    id,
    kind: 'dag',
    title: 'Task DAG',
    workspacePath,
    ...(initialAgent !== undefined ? { initialAgent } : {}),
    createdAt: Date.now(),
  };
  const nextTabs = { ...state.tabs, [id]: tab };
  const nextGroups = updateGroup(state, targetGroupId, (g) => ({
    ...g,
    tabIds: partitionPinnedOrder([...g.tabIds, id], nextTabs),
    activeTabId: id,
    recentTabIds: pushMru(g.recentTabIds, id),
  }));
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function openSpecTab(
  state: IdeTabsState,
  workspacePath: string | null,
  groupId?: TabGroupId,
): IdeTabsState {
  for (const group of state.groups) {
    for (const id of group.tabIds) {
      const tab = state.tabs[id];
      if (tab?.kind === 'spec' && tab.workspacePath === workspacePath) {
        return activateTab(state, group.id, id);
      }
    }
  }
  const targetGroupId = groupId ?? state.activeGroupId;
  const id = nextTabId('spec');
  const tab: SpecStudioTab = {
    id,
    kind: 'spec',
    title: 'Spec Studio',
    workspacePath,
    createdAt: Date.now(),
  };
  const nextTabs = { ...state.tabs, [id]: tab };
  const nextGroups = updateGroup(state, targetGroupId, (group) => ({
    ...group,
    tabIds: partitionPinnedOrder([...group.tabIds, id], nextTabs),
    activeTabId: id,
    recentTabIds: pushMru(group.recentTabIds, id),
  }));
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function openGitTab(
  state: IdeTabsState,
  workspacePath: string,
  groupId?: TabGroupId,
): IdeTabsState {
  for (const group of state.groups) {
    for (const id of group.tabIds) {
      const tab = state.tabs[id];
      if (tab?.kind === 'git' && tab.workspacePath === workspacePath) {
        return activateTab(state, group.id, id);
      }
    }
  }
  const targetGroupId = groupId ?? state.activeGroupId;
  const id = nextTabId('git');
  const tab: GitWorkbenchTab = {
    id,
    kind: 'git',
    title: 'Git Workbench',
    workspacePath,
    createdAt: Date.now(),
  };
  const nextTabs = { ...state.tabs, [id]: tab };
  const nextGroups = updateGroup(state, targetGroupId, (group) => ({
    ...group,
    tabIds: partitionPinnedOrder([...group.tabIds, id], nextTabs),
    activeTabId: id,
    recentTabIds: pushMru(group.recentTabIds, id),
  }));
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function openTerminalTab(
  state: IdeTabsState,
  opts: {
    workspacePath: string;
    title?: string;
    agentId?: AgentId;
    sessionId?: string;
    initialCommand?: string;
    groupId?: TabGroupId;
  },
): IdeTabsState {
  const targetGroupId = opts.groupId ?? state.activeGroupId;
  const id = nextTabId('term');
  const tab: InteractiveTerminalTab = {
    id,
    kind: 'terminal',
    title: opts.title?.trim() || (opts.agentId ? `${opts.agentId} PTY` : 'Terminal'),
    workspacePath: opts.workspacePath,
    ...(opts.agentId !== undefined ? { agentId: opts.agentId } : {}),
    ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
    ...(opts.initialCommand !== undefined ? { initialCommand: opts.initialCommand } : {}),
    createdAt: Date.now(),
  };
  const nextTabs = { ...state.tabs, [id]: tab };
  const nextGroups = updateGroup(state, targetGroupId, (g) => ({
    ...g,
    tabIds: partitionPinnedOrder([...g.tabIds, id], nextTabs),
    activeTabId: id,
    recentTabIds: pushMru(g.recentTabIds, id),
  }));
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function openPreviewTab(
  state: IdeTabsState,
  opts: { url: string; workspacePath: string | null; groupId?: TabGroupId },
): IdeTabsState {
  for (const group of state.groups) {
    for (const id of group.tabIds) {
      const t = state.tabs[id];
      if (t?.kind === 'preview') {
        const updated: PreviewBrowserTab = { ...t, url: opts.url, workspacePath: opts.workspacePath };
        return activateTab({ ...state, tabs: { ...state.tabs, [id]: updated } }, group.id, id);
      }
    }
  }
  const targetGroupId = opts.groupId ?? state.activeGroupId;
  const id = nextTabId('preview');
  const tab: PreviewBrowserTab = {
    id,
    kind: 'preview',
    title: 'Preview',
    url: opts.url,
    workspacePath: opts.workspacePath,
    createdAt: Date.now(),
  };
  const nextTabs = { ...state.tabs, [id]: tab };
  const nextGroups = updateGroup(state, targetGroupId, (g) => ({
    ...g,
    tabIds: partitionPinnedOrder([...g.tabIds, id], nextTabs),
    activeTabId: id,
    recentTabIds: pushMru(g.recentTabIds, id),
  }));
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function openAutomationsTab(
  state: IdeTabsState,
  workspacePath: string | null,
  groupId?: TabGroupId,
): IdeTabsState {
  for (const group of state.groups) {
    for (const id of group.tabIds) {
      const t = state.tabs[id];
      if (t?.kind === 'automations') {
        return activateTab(state, group.id, id);
      }
    }
  }
  const targetGroupId = groupId ?? state.activeGroupId;
  const id = nextTabId('auto');
  const tab: AutomationsTab = {
    id,
    kind: 'automations',
    title: 'Automations',
    workspacePath,
    createdAt: Date.now(),
  };
  const nextTabs = { ...state.tabs, [id]: tab };
  const nextGroups = updateGroup(state, targetGroupId, (g) => ({
    ...g,
    tabIds: partitionPinnedOrder([...g.tabIds, id], nextTabs),
    activeTabId: id,
    recentTabIds: pushMru(g.recentTabIds, id),
  }));
  return { tabs: nextTabs, groups: nextGroups, activeGroupId: targetGroupId };
}

export function promotePreviewTab(state: IdeTabsState, tabId: string): IdeTabsState {
  const tab = state.tabs[tabId];
  if (!tab || tab.kind !== 'editor' || !tab.isPreview) return state;
  return {
    ...state,
    tabs: { ...state.tabs, [tabId]: { ...tab, isPreview: false } },
  };
}

export function setTabDirty(state: IdeTabsState, tabId: string, isDirty: boolean): IdeTabsState {
  const tab = state.tabs[tabId];
  if (!tab || tab.kind !== 'editor') return state;
  if (Boolean(tab.isDirty) === isDirty && (!isDirty || !tab.isPreview)) return state;
  return {
    ...state,
    tabs: {
      ...state.tabs,
      [tabId]: { ...tab, isDirty, ...(isDirty ? { isPreview: false } : {}) },
    },
  };
}

export function togglePinTab(state: IdeTabsState, tabId: string): IdeTabsState {
  const tab = state.tabs[tabId];
  if (!tab) return state;
  const groupId = findTabGroupId(state, tabId);
  if (!groupId) return state;
  const nextPinned = !tab.isPinned;
  const updated: IdeTab =
    tab.kind === 'editor' && nextPinned
      ? { ...tab, isPinned: true, isPreview: false }
      : { ...tab, isPinned: nextPinned };
  const nextTabs = { ...state.tabs, [tabId]: updated };
  return {
    ...state,
    tabs: nextTabs,
    groups: updateGroup(state, groupId, (g) => ({
      ...g,
      tabIds: partitionPinnedOrder(g.tabIds, nextTabs),
    })),
  };
}

export function renameTab(state: IdeTabsState, tabId: string, customTitle: string): IdeTabsState {
  const tab = state.tabs[tabId];
  if (!tab || tab.kind !== 'agent') return state;
  const trimmed = customTitle.trim();
  const next: AgentSessionTab = trimmed
    ? { ...tab, customTitle: trimmed }
    : (() => {
        const copy = { ...tab };
        delete copy.customTitle;
        return copy;
      })();
  return { ...state, tabs: { ...state.tabs, [tabId]: next } };
}

export function markRunUnreadDone(state: IdeTabsState, runId: string): IdeTabsState {
  let changed = false;
  const nextTabs = { ...state.tabs };
  for (const [id, tab] of Object.entries(state.tabs)) {
    if (tab.kind !== 'agent' || tab.runId !== runId) continue;
    const groupId = findTabGroupId(state, id);
    const isVisibleActive =
      groupId !== null && getGroup(state, groupId).activeTabId === id;
    if (!isVisibleActive && !tab.unreadDone) {
      nextTabs[id] = { ...tab, unreadDone: true };
      changed = true;
    }
  }
  return changed ? { ...state, tabs: nextTabs } : state;
}

export function closeTab(
  state: IdeTabsState,
  groupId: TabGroupId,
  tabId: string,
  opts?: { forcePinned?: boolean },
): IdeTabsState {
  const tab = state.tabs[tabId];
  if (!tab) return state;
  if (tab.isPinned && !opts?.forcePinned) return state;

  const group = getGroup(state, groupId);
  if (!group.tabIds.includes(tabId)) return state;

  const remainingIds = group.tabIds.filter((id) => id !== tabId);
  const remainingRecent = group.recentTabIds.filter((id) => id !== tabId && remainingIds.includes(id));

  let nextActive = group.activeTabId;
  if (group.activeTabId === tabId) {
    // Orca MRU fallback: restore previously focused tab in this group first.
    nextActive = remainingRecent[0] ?? remainingIds[Math.max(0, group.tabIds.indexOf(tabId) - 1)] ?? null;
  }

  const nextTabs: Record<string, IdeTab> = Object.fromEntries(
    Object.entries(state.tabs).filter(([key]) => key !== tabId),
  );

  // Auto-collapse split layout if a group becomes empty while another group still has tabs.
  if (remainingIds.length === 0 && state.groups.length === 2) {
    const surviving = state.groups.find((g) => g.id !== groupId) ?? state.groups[0];
    return {
      tabs: nextTabs,
      groups: [{ ...surviving, id: 'primary' }],
      activeGroupId: 'primary',
    };
  }

  return {
    tabs: nextTabs,
    groups: updateGroup(state, groupId, () => ({
      ...group,
      tabIds: remainingIds,
      activeTabId: nextActive,
      recentTabIds: remainingRecent,
    })),
    activeGroupId: state.activeGroupId,
  };
}

export function closeTabsForRun(state: IdeTabsState, runId: string): IdeTabsState {
  let next = state;
  for (const group of state.groups) {
    for (const id of group.tabIds) {
      const tab = next.tabs[id];
      if (tab?.kind === 'agent' && tab.runId === runId) {
        const currentGroup = findTabGroupId(next, id);
        if (currentGroup) {
          next = closeTab(next, currentGroup, id, { forcePinned: true });
        }
      }
    }
  }
  return next;
}

export function splitRight(
  state: IdeTabsState,
  fallbackAgent: AgentId,
  workspacePath: string | null,
): IdeTabsState {
  if (state.groups.length === 2) {
    // Already split — collapse back into primary keeping all tabs in order.
    const [primary, secondary] = state.groups;
    const mergedIds = partitionPinnedOrder([...primary.tabIds, ...secondary.tabIds], state.tabs);
    const active =
      state.activeGroupId === 'secondary'
        ? (secondary.activeTabId ?? primary.activeTabId)
        : (primary.activeTabId ?? secondary.activeTabId);
    return {
      tabs: state.tabs,
      groups: [
        {
          id: 'primary',
          tabIds: mergedIds,
          activeTabId: active,
          recentTabIds: [...primary.recentTabIds, ...secondary.recentTabIds].slice(0, 32),
        },
      ],
      activeGroupId: 'primary',
    };
  }

  const primary = state.groups[0];
  // If primary has 2+ tabs, move its active tab into the right split pane cleanly.
  if (primary.tabIds.length >= 2 && primary.activeTabId) {
    const movedId = primary.activeTabId;
    const primaryRemaining = primary.tabIds.filter((id) => id !== movedId);
    const primaryRecent = primary.recentTabIds.filter((id) => id !== movedId && primaryRemaining.includes(id));
    const primaryNextActive = primaryRecent[0] ?? primaryRemaining.at(-1) ?? null;
    return {
      tabs: state.tabs,
      groups: [
        {
          id: 'primary',
          tabIds: primaryRemaining,
          activeTabId: primaryNextActive,
          recentTabIds: primaryRecent,
        },
        {
          id: 'secondary',
          tabIds: [movedId],
          activeTabId: movedId,
          recentTabIds: [movedId],
        },
      ],
      activeGroupId: 'secondary',
    };
  }

  // Otherwise open a fresh agent session tab in the new right split pane.
  const id = nextTabId('agent');
  const newTab: AgentSessionTab = {
    id,
    kind: 'agent',
    title: 'New session',
    agentId: fallbackAgent,
    runId: null,
    taskId: null,
    workspacePath,
    createdAt: Date.now(),
  };
  return {
    tabs: { ...state.tabs, [id]: newTab },
    groups: [
      primary,
      {
        id: 'secondary',
        tabIds: [id],
        activeTabId: id,
        recentTabIds: [id],
      },
    ],
    activeGroupId: 'secondary',
  };
}

export function cycleTab(state: IdeTabsState, delta: 1 | -1): IdeTabsState {
  const group = getGroup(state, state.activeGroupId);
  if (group.tabIds.length < 2 || !group.activeTabId) return state;
  const idx = group.tabIds.indexOf(group.activeTabId);
  if (idx === -1) return state;
  const nextIdx = (idx + delta + group.tabIds.length) % group.tabIds.length;
  const nextId = group.tabIds[nextIdx];
  return nextId ? activateTab(state, group.id, nextId) : state;
}

export function updateEditorPathAfterRename(
  state: IdeTabsState,
  workspacePath: string,
  oldRelPath: string,
  newRelPath: string,
): IdeTabsState {
  let changed = false;
  const nextTabs = { ...state.tabs };
  for (const [id, tab] of Object.entries(state.tabs)) {
    if (tab.kind !== 'editor' || tab.workspacePath !== workspacePath) continue;
    if (tab.relPath === oldRelPath) {
      nextTabs[id] = { ...tab, relPath: newRelPath, title: fileBasename(newRelPath) };
      changed = true;
    } else if (tab.relPath.startsWith(`${oldRelPath}/`)) {
      const updatedRel = `${newRelPath}${tab.relPath.slice(oldRelPath.length)}`;
      nextTabs[id] = { ...tab, relPath: updatedRel, title: fileBasename(updatedRel) };
      changed = true;
    }
  }
  return changed ? { ...state, tabs: nextTabs } : state;
}

export function loadPersistedTabs(): IdeTabsState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialTabsState();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return createInitialTabsState();
    }
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.tabs !== 'object' || obj.tabs === null || !Array.isArray(obj.groups)) {
      return createInitialTabsState();
    }
    const cleanTabs: Record<string, IdeTab> = {};
    for (const [id, candidate] of Object.entries(obj.tabs as Record<string, unknown>)) {
      if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) continue;
      const tab = candidate as Partial<IdeTab>;
      if (tab.kind === 'editor' && typeof tab.workspacePath === 'string' && typeof tab.relPath === 'string') {
        cleanTabs[id] = { ...(tab as EditorFileTab), isDirty: false };
      } else if (
        tab.kind === 'agent' ||
        tab.kind === 'diff' ||
        tab.kind === 'dag' ||
        tab.kind === 'spec' ||
        tab.kind === 'git' ||
        tab.kind === 'terminal' ||
        tab.kind === 'preview' ||
        tab.kind === 'automations'
      ) {
        cleanTabs[id] = tab as IdeTab;
      }
    }
    const cleanGroups = (obj.groups as Partial<TabGroup>[])
      .slice(0, 2)
      .map((g, idx): TabGroup => {
        const validIds = Array.isArray(g.tabIds)
          ? g.tabIds.filter((id): id is string => typeof id === 'string' && id in cleanTabs)
          : [];
        const active =
          typeof g.activeTabId === 'string' && validIds.includes(g.activeTabId)
            ? g.activeTabId
            : (validIds[0] ?? null);
        return {
          id: idx === 0 ? 'primary' : 'secondary',
          tabIds: validIds,
          activeTabId: active,
          recentTabIds: Array.isArray(g.recentTabIds)
            ? g.recentTabIds.filter((id): id is string => typeof id === 'string' && validIds.includes(id))
            : active
              ? [active]
              : [],
        };
      })
      .filter((g, idx) => idx === 0 || g.tabIds.length > 0);
    const first = cleanGroups[0];
    if (!first) return createInitialTabsState();
    const second = cleanGroups[1];
    const groupsTuple: [TabGroup] | [TabGroup, TabGroup] = second ? [first, second] : [first];
    const activeGroupId: TabGroupId =
      obj.activeGroupId === 'secondary' && groupsTuple.length === 2 ? 'secondary' : 'primary';
    return { tabs: cleanTabs, groups: groupsTuple, activeGroupId };
  } catch {
    return createInitialTabsState();
  }
}

export function savePersistedTabs(state: IdeTabsState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors.
  }
}
