import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  orchestrationBridge,
  type OrchDiffSnapshot,
  type OrchGitStatusCode,
  type OrchHibernationStatusSnapshot,
  type OrchRepoSelection,
  type OrchRunDetail,
  type OrchTreeEntry,
  type OrchWorkspacePort,
} from '@/core/desktop/orchestrationBridge';
import { toastError } from '@/core/state/toast';
import { registerWorkspaceMcpTools } from '@/features/assistant/core/mcpTools';
import type { CostGovernanceSummary } from './CostGovernanceCard';
import type { HibernationHudStatus } from './HibernationResourcesCard';
import type { InspectorTab } from './RightInspector';

function hibernationHudStatus(snapshot: OrchHibernationStatusSnapshot): HibernationHudStatus {
  return {
    mainRssBytes: snapshot.memoryUsage.rssBytes,
    rendererRssBytes: snapshot.memoryUsage.rendererRssBytes,
    activeRunCount: snapshot.activeRunCount,
    windowHidden: snapshot.windowHidden,
    resources: snapshot.resources,
  };
}

interface Options {
  activeWorkspacePath: string | null;
  activeDispatch: OrchRunDetail['dispatches'][number] | null;
  activeRunId: string | null;
  activeDetailUpdatedAt: number | undefined;
  workspaces: readonly OrchRepoSelection[];
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  treeNonce: number;
  diffNonce: number;
  refreshWorkspace: () => void;
}

export function useStudioWorkspace({
  activeWorkspacePath,
  activeDispatch,
  activeRunId,
  activeDetailUpdatedAt,
  workspaces,
  inspectorOpen,
  inspectorTab,
  treeNonce,
  diffNonce,
  refreshWorkspace,
}: Options) {
  const [showHidden, setShowHidden] = useState(false);
  const [treeState, setTreeState] = useState<{
    workspacePath: string;
    key: string;
    entries: OrchTreeEntry[];
  }>({ workspacePath: '', key: '', entries: [] });
  const [portsState, setPortsState] = useState<{ path: string; ports: OrchWorkspacePort[] }>({
    path: '',
    ports: [],
  });
  const [inspectorDiffState, setInspectorDiffState] = useState<{
    scopeKey: string;
    key: string;
    snap: OrchDiffSnapshot | null;
  }>({ scopeKey: '', key: '', snap: null });
  const [costState, setCostState] = useState<{
    runId: string;
    summary: CostGovernanceSummary | null;
  } | null>(null);
  const [hibernationStatus, setHibernationStatus] = useState<HibernationHudStatus | null>(null);
  const [hibernationPending, setHibernationPending] = useState(false);

  useEffect(() => {
    let active = true;
    let unregister: (() => void) | null = null;
    void registerWorkspaceMcpTools(activeWorkspacePath)
      .then((cleanup) => {
        if (active) unregister = cleanup;
        else cleanup();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unregister?.();
    };
  }, [activeWorkspacePath]);

  const activeWorkspaceMeta = useMemo(
    () => workspaces.find((workspace) => workspace.path === activeWorkspacePath) ?? null,
    [activeWorkspacePath, workspaces],
  );

  useEffect(() => {
    void orchestrationBridge()
      .watchWorkspace(activeWorkspacePath)
      .catch(() => undefined);
    if (!activeWorkspacePath) {
      return () => {
        void orchestrationBridge()
          .watchWorkspace(null)
          .catch(() => undefined);
      };
    }
    let active = true;
    void orchestrationBridge()
      .listWorkspacePorts(activeWorkspacePath)
      .then((ports) => {
        if (active) {
          setPortsState({
            path: activeWorkspacePath,
            ports: ports.filter((port) => port.scope === 'workspace'),
          });
        }
      })
      .catch(() => {
        if (active) setPortsState({ path: activeWorkspacePath, ports: [] });
      });
    return () => {
      active = false;
      void orchestrationBridge()
        .watchWorkspace(null)
        .catch(() => undefined);
    };
  }, [activeWorkspacePath]);

  const workspacePorts =
    activeWorkspacePath && portsState.path === activeWorkspacePath ? portsState.ports : [];

  useEffect(() => {
    if (!activeWorkspacePath) return;
    const syncNow = (): void => {
      if (document.visibilityState === 'hidden') return;
      refreshWorkspace();
    };
    window.addEventListener('focus', syncNow);
    document.addEventListener('visibilitychange', syncNow);
    return () => {
      window.removeEventListener('focus', syncNow);
      document.removeEventListener('visibilitychange', syncNow);
    };
  }, [activeWorkspacePath, refreshWorkspace]);

  const treeKey = activeWorkspacePath
    ? `${activeWorkspacePath}::${String(showHidden)}::${String(treeNonce)}`
    : '';
  useEffect(() => {
    if (!activeWorkspacePath || !treeKey) return;
    let active = true;
    void orchestrationBridge()
      .listTree(activeWorkspacePath, showHidden)
      .then((entries) => {
        if (active) setTreeState({ workspacePath: activeWorkspacePath, key: treeKey, entries });
      })
      .catch(() => {
        if (active) setTreeState({ workspacePath: activeWorkspacePath, key: treeKey, entries: [] });
      });
    return () => {
      active = false;
    };
  }, [activeWorkspacePath, showHidden, treeKey]);

  const treeEntries = useMemo(
    () =>
      activeWorkspacePath && treeState.workspacePath === activeWorkspacePath
        ? treeState.entries
        : [],
    [activeWorkspacePath, treeState],
  );
  const treeLoading = Boolean(treeKey) && treeState.key !== treeKey;
  const gitStatusByPath = useMemo(() => {
    const map = new Map<string, OrchGitStatusCode>();
    for (const entry of treeEntries) {
      if (entry.kind === 'file' && entry.gitStatus) map.set(entry.path, entry.gitStatus);
    }
    return map;
  }, [treeEntries]);

  const inspectorDiffScope = activeDispatch?.id
    ? `disp:${activeDispatch.id}`
    : activeWorkspacePath
      ? `ws:${activeWorkspacePath}`
      : '';
  const inspectorDiffKey = inspectorDiffScope ? `${inspectorDiffScope}:${String(diffNonce)}` : '';
  useEffect(() => {
    if (!inspectorDiffKey || !inspectorDiffScope || !inspectorOpen || inspectorTab !== 'changes')
      return;
    let active = true;
    const request = activeDispatch?.id
      ? orchestrationBridge().getDiff(activeDispatch.id)
      : activeWorkspacePath
        ? orchestrationBridge().getWorkspaceDiff(activeWorkspacePath)
        : Promise.resolve(null);
    void request
      .then((snapshot) => {
        if (active)
          setInspectorDiffState({
            scopeKey: inspectorDiffScope,
            key: inspectorDiffKey,
            snap: snapshot,
          });
      })
      .catch(() => {
        if (active)
          setInspectorDiffState({
            scopeKey: inspectorDiffScope,
            key: inspectorDiffKey,
            snap: null,
          });
      });
    return () => {
      active = false;
    };
  }, [
    activeDispatch?.id,
    activeWorkspacePath,
    inspectorDiffKey,
    inspectorDiffScope,
    inspectorOpen,
    inspectorTab,
  ]);

  const inspectorDiff =
    inspectorDiffScope && inspectorDiffState.scopeKey === inspectorDiffScope
      ? inspectorDiffState.snap
      : null;

  useEffect(() => {
    if (!activeRunId) return;
    let active = true;
    void orchestrationBridge()
      .getCostAnalytics({ runId: activeRunId })
      .then((summary) => {
        if (active) setCostState({ runId: activeRunId, summary });
      })
      .catch(() => {
        if (active) setCostState({ runId: activeRunId, summary: null });
      });
    return () => {
      active = false;
    };
  }, [activeDetailUpdatedAt, activeRunId]);

  const activeCostSummary =
    activeRunId && costState?.runId === activeRunId ? costState.summary : null;

  const refreshHibernationStatus = useCallback(async () => {
    setHibernationPending(true);
    try {
      const snapshot = await orchestrationBridge().getHibernationStatus();
      setHibernationStatus(hibernationHudStatus(snapshot));
    } catch {
      setHibernationStatus(null);
    } finally {
      setHibernationPending(false);
    }
  }, []);

  useEffect(() => {
    if (!inspectorOpen || inspectorTab !== 'debug') return;
    void Promise.resolve().then(refreshHibernationStatus);
  }, [inspectorOpen, inspectorTab, refreshHibernationStatus]);

  const handleHibernateIdle = useCallback(async () => {
    setHibernationPending(true);
    try {
      await orchestrationBridge().hibernateIdleResources();
      const snapshot = await orchestrationBridge().getHibernationStatus();
      setHibernationStatus(hibernationHudStatus(snapshot));
    } catch (error) {
      toastError(error instanceof Error ? error.message : 'Could not hibernate idle resources.');
    } finally {
      setHibernationPending(false);
    }
  }, []);

  const handleWakeHibernatedResource = useCallback(async (resourceId: string) => {
    setHibernationPending(true);
    try {
      await orchestrationBridge().wakeHibernatedResource(resourceId);
      const snapshot = await orchestrationBridge().getHibernationStatus();
      setHibernationStatus(hibernationHudStatus(snapshot));
    } catch (error) {
      toastError(error instanceof Error ? error.message : 'Could not wake this resource.');
    } finally {
      setHibernationPending(false);
    }
  }, []);

  return {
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
  };
}
