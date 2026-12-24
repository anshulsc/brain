import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import { assistantBridge, type AiCliAgentInfo, type AiProvider } from '@/core/desktop/aiBridge';
import {
  orchestrationBridge,
  type OrchRepoSelection,
  type OrchRun,
  type OrchRunDetail,
} from '@/core/desktop/orchestrationBridge';
import { retainRunDetails } from './runDetailRetention';
import { useStudioLiveStore } from './studioLiveStore';
import {
  closeTabsForRun,
  markRunUnreadDone,
  openAgentSessionTab,
  type IdeTabsState,
} from './tabStore';
import type { AgentId } from './agentMeta';

const CLI_TO_CLOUD_PROVIDER: Partial<Record<AgentId, AiProvider>> = {
  gemini: 'gemini',
  claude: 'anthropic',
  codex: 'openai',
};

async function enrichWithDynamicModels(cliList: AiCliAgentInfo[]): Promise<AiCliAgentInfo[]> {
  try {
    const saved = await assistantBridge().status();
    return await Promise.all(
      cliList.map(async (agent) => {
        const provider = CLI_TO_CLOUD_PROVIDER[agent.id];
        if (!provider || !saved[provider]) return agent;
        try {
          const liveIds = await assistantBridge().models(provider);
          if (liveIds.length === 0) return agent;
          const seen = new Set(agent.models.map((model) => model.id));
          const dynamicOptions = liveIds
            .slice(0, 18)
            .filter((id) => !seen.has(id))
            .map((id) => ({ id, label: id, tag: 'Live' }));
          return { ...agent, models: [...agent.models, ...dynamicOptions] };
        } catch {
          return agent;
        }
      }),
    );
  } catch {
    return cliList;
  }
}

export interface RunStatusTransition {
  statuses: Map<string, OrchRun['status']>;
  completedRunIds: string[];
}

export function trackRunStatusTransitions(
  previous: ReadonlyMap<string, OrchRun['status']>,
  runs: readonly OrchRun[],
): RunStatusTransition {
  const listedRunIds = new Set(runs.map((run) => run.id));
  const statuses = new Map<string, OrchRun['status']>();
  const completedRunIds: string[] = [];
  for (const run of runs) {
    if (previous.get(run.id) === 'active' && run.status === 'completed') {
      completedRunIds.push(run.id);
    }
    statuses.set(run.id, run.status);
  }
  for (const id of previous.keys()) {
    if (!listedRunIds.has(id)) statuses.delete(id);
  }
  return { statuses, completedRunIds };
}

interface Options {
  tabsState: IdeTabsState;
  setTabsState: Dispatch<SetStateAction<IdeTabsState>>;
}

export function useStudioOrchestration({ tabsState, setTabsState }: Options) {
  const [agents, setAgents] = useState<AiCliAgentInfo[]>([]);
  const [runs, setRuns] = useState<OrchRun[]>([]);
  const [workspaces, setWorkspaces] = useState<OrchRepoSelection[]>([]);
  const [selectedWorkspacePath, setSelectedWorkspacePath] = useState<string | null>(null);
  const [detailsById, setDetailsById] = useState<Record<string, OrchRunDetail>>({});
  const [seedByTabId, setSeedByTabId] = useState<
    Record<string, { prompt: string; nodeId: string }>
  >({});
  const [linkedNodeByRunId, setLinkedNodeByRunId] = useState<Record<string, string>>({});
  const [treeNonce, setTreeNonce] = useState(0);
  const [diffNonce, setDiffNonce] = useState(0);
  const prevRunStatusRef = useRef<Map<string, OrchRun['status']>>(new Map());

  const setTail = useStudioLiveStore.getState().setTail;
  const deleteTail = useStudioLiveStore.getState().deleteTail;
  const pruneTails = useStudioLiveStore.getState().pruneTails;

  const refreshTree = useCallback(() => {
    setTreeNonce((value) => value + 1);
  }, []);
  const refreshDiff = useCallback(() => {
    setDiffNonce((value) => value + 1);
  }, []);
  const refreshWorkspace = useCallback(() => {
    setTreeNonce((value) => value + 1);
    setDiffNonce((value) => value + 1);
  }, []);

  const refreshAll = useCallback(() => {
    void Promise.all([orchestrationBridge().listRuns(), orchestrationBridge().listWorkspaces()])
      .then(([runList, workspaceList]) => {
        setRuns(runList);
        setWorkspaces(workspaceList);
        setSelectedWorkspacePath(
          (previous) => previous ?? workspaceList[0]?.path ?? runList[0]?.repoPath ?? null,
        );
        const transition = trackRunStatusTransitions(prevRunStatusRef.current, runList);
        for (const runId of transition.completedRunIds) {
          setTabsState((state) => markRunUnreadDone(state, runId));
        }
        prevRunStatusRef.current = transition.statuses;
      })
      .catch(() => undefined);
  }, [setTabsState]);

  const refreshAgents = useCallback(() => {
    void assistantBridge()
      .listCliAgents()
      .then(enrichWithDynamicModels)
      .then(setAgents)
      .catch(() => undefined);
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      assistantBridge().listCliAgents().then(enrichWithDynamicModels),
      orchestrationBridge().listRuns(),
      orchestrationBridge().listWorkspaces(),
    ])
      .then(([cliList, runList, workspaceList]) => {
        if (!active) return;
        setAgents(cliList);
        setRuns(runList);
        setWorkspaces(workspaceList);
        const initialWorkspace = workspaceList[0]?.path ?? runList[0]?.repoPath ?? null;
        setSelectedWorkspacePath((previous) => previous ?? initialWorkspace);
        for (const run of runList) prevRunStatusRef.current.set(run.id, run.status);

        setTabsState((previous) => {
          const totalTabs = previous.groups.reduce((sum, group) => sum + group.tabIds.length, 0);
          if (totalTabs > 0) return previous;
          const firstAgent = cliList.find((agent) => agent.installed)?.id ?? 'kimi';
          const firstRun = runList[0];
          if (firstRun) {
            return openAgentSessionTab(previous, {
              agentId: firstAgent,
              workspacePath: firstRun.repoPath,
              runId: firstRun.id,
              title: firstRun.objective,
            });
          }
          return openAgentSessionTab(previous, {
            agentId: firstAgent,
            workspacePath: initialWorkspace,
            title: 'New session',
          });
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [setTabsState]);

  const openRunIdsKey = useMemo(() => {
    const ids = new Set<string>();
    for (const tab of Object.values(tabsState.tabs)) {
      if (tab.kind === 'agent' && tab.runId) ids.add(tab.runId);
    }
    return Array.from(ids).sort().join(',');
  }, [tabsState.tabs]);
  const openRunIds = useMemo(
    () => new Set(openRunIdsKey.split(',').filter(Boolean)),
    [openRunIdsKey],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDetailsById((previous) => {
        const next = retainRunDetails(previous, openRunIds);
        return Object.keys(next).length === Object.keys(previous).length ? previous : next;
      });
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [detailsById, openRunIds]);

  useEffect(() => {
    const nextTabs = new Set(Object.keys(tabsState.tabs));
    const timer = window.setTimeout(() => {
      setSeedByTabId((previous) => {
        const next = Object.fromEntries(
          Object.entries(previous).filter(([id]) => nextTabs.has(id)),
        );
        return Object.keys(next).length === Object.keys(previous).length ? previous : next;
      });
      setLinkedNodeByRunId((previous) => {
        const next = Object.fromEntries(
          Object.entries(previous).filter(([id]) => id in detailsById),
        );
        return Object.keys(next).length === Object.keys(previous).length ? previous : next;
      });
    }, 0);
    pruneTails(
      new Set(
        Object.values(detailsById).flatMap((detail) =>
          detail.dispatches.map((dispatch) => dispatch.id),
        ),
      ),
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [detailsById, pruneTails, tabsState.tabs]);

  useEffect(() => {
    if (!openRunIdsKey) return;
    let active = true;
    const ids = openRunIdsKey.split(',').filter(Boolean);
    void Promise.all(
      ids.map(async (id) => {
        const detail = await orchestrationBridge()
          .getRun(id)
          .catch(() => null);
        return [id, detail] as const;
      }),
    ).then((entries) => {
      if (!active) return;
      setDetailsById((previous) => {
        const next = { ...previous };
        for (const [id, detail] of entries) {
          if (detail) next[id] = detail;
        }
        return next;
      });
    });
    return () => {
      active = false;
    };
  }, [openRunIdsKey]);

  useEffect(() => {
    let workspaceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = orchestrationBridge().onEvent((event) => {
      if (event.kind === 'dispatch-output') {
        setTail(event.dispatchId, event.tail);
        return;
      }
      if (
        event.kind === 'pty-output' ||
        event.kind === 'pty-exit' ||
        event.kind === 'preview-state' ||
        event.kind === 'preview-element-picked' ||
        event.kind === 'automations-changed' ||
        event.kind === 'activity-event'
      ) {
        return;
      }
      if (event.kind === 'workspace-changed') {
        if (workspaceTimer) clearTimeout(workspaceTimer);
        workspaceTimer = setTimeout(() => {
          workspaceTimer = null;
          refreshWorkspace();
          void orchestrationBridge()
            .listWorkspaces()
            .then(setWorkspaces)
            .catch(() => undefined);
        }, 300);
        return;
      }
      if (event.kind === 'run-deleted') {
        setRuns((previous) => previous.filter((run) => run.id !== event.runId));
        setDetailsById((previous) => {
          const detail = previous[event.runId];
          if (!detail) return previous;
          for (const dispatch of detail.dispatches) deleteTail(dispatch.id);
          return Object.fromEntries(Object.entries(previous).filter(([id]) => id !== event.runId));
        });
        prevRunStatusRef.current.delete(event.runId);
        setTabsState((previous) => closeTabsForRun(previous, event.runId));
        refreshAll();
        return;
      }
      refreshAll();
      void orchestrationBridge()
        .getRun(event.runId)
        .then((next) => {
          if (!next) return;
          setDetailsById((previous) => ({ ...previous, [event.runId]: next }));
          refreshWorkspace();
        })
        .catch(() => undefined);
    });
    return () => {
      if (workspaceTimer) clearTimeout(workspaceTimer);
      unsubscribe();
    };
  }, [deleteTail, refreshAll, refreshWorkspace, setTabsState, setTail]);

  const runsById = useMemo(() => new Map(runs.map((run) => [run.id, run])), [runs]);

  return {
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
  };
}
