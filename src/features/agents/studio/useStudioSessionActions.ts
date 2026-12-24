import { useCallback, type Dispatch, type SetStateAction } from 'react';

import {
  orchestrationBridge,
  type OrchCreateRunInput,
  type OrchRun,
  type OrchRunDetail,
  type OrchVaultEntryDetail,
} from '@/core/desktop/orchestrationBridge';
import { toastError } from '@/core/state/toast';
import type { AgentId } from './agentMeta';
import { buildSessionNodeDraft, type SaveNodeDraft } from './sessionNodeDraft';
import {
  closeTabsForRun,
  openAgentSessionTab,
  openTerminalTab,
  type IdeTabsState,
  type TabGroupId,
} from './tabStore';

interface DiffTarget {
  detail: OrchRunDetail;
  dispatch: OrchRunDetail['dispatches'][number];
}

interface Options {
  defaultAgentId: AgentId;
  runsById: ReadonlyMap<string, OrchRun>;
  detailsById: Readonly<Record<string, OrchRunDetail>>;
  setRuns: Dispatch<SetStateAction<OrchRun[]>>;
  setDetailsById: Dispatch<SetStateAction<Record<string, OrchRunDetail>>>;
  setSelectedWorkspacePath: Dispatch<SetStateAction<string | null>>;
  setTabsState: Dispatch<SetStateAction<IdeTabsState>>;
  setNodeDraft: Dispatch<SetStateAction<SaveNodeDraft | null>>;
  setVaultEntryId: Dispatch<SetStateAction<string | null>>;
  refreshAll: () => void;
  findDiffTarget: (workspacePath: string) => DiffTarget | null;
}

function vaultResumePrompt(detail: OrchVaultEntryDetail): string {
  const instruction =
    'Continue the previous session from its current state. First verify the current workspace state, then complete the next unfinished step and report what changed.';
  if (detail.sessionId) return instruction;
  const compaction = detail.turns
    .slice(-16)
    .map((turn) => `## ${turn.role}\n${turn.text}`)
    .join('\n\n')
    .slice(-6_500);
  return `${instruction}\n\nThe original native session ID is unavailable. Use this structured transcript compaction as context:\n\n${compaction}`;
}

export function useStudioSessionActions({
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
}: Options) {
  const handleSelectRun = useCallback(
    (runId: string) => {
      const run = runsById.get(runId);
      const cached = detailsById[runId];
      const agentId = cached?.tasks[0]?.agentId ?? defaultAgentId;
      if (run?.repoPath) setSelectedWorkspacePath(run.repoPath);
      setTabsState((previous) =>
        openAgentSessionTab(previous, {
          agentId,
          workspacePath: run?.repoPath ?? null,
          runId,
          taskId: cached?.tasks[0]?.id ?? null,
          title: run?.objective ?? 'Agent session',
        }),
      );
    },
    [defaultAgentId, detailsById, runsById, setSelectedWorkspacePath, setTabsState],
  );

  const handleLaunchSpecDag = useCallback(
    async (input: OrchCreateRunInput, groupId: TabGroupId) => {
      const created = await orchestrationBridge().createRun(input);
      setDetailsById((previous) => ({ ...previous, [created.run.id]: created }));
      if (created.run.repoPath) setSelectedWorkspacePath(created.run.repoPath);
      setTabsState((previous) =>
        openAgentSessionTab(previous, {
          agentId: created.tasks[0]?.agentId ?? defaultAgentId,
          workspacePath: created.run.repoPath,
          runId: created.run.id,
          taskId: created.tasks[0]?.id ?? null,
          title: created.run.objective,
          groupId,
        }),
      );
      refreshAll();
    },
    [defaultAgentId, refreshAll, setDetailsById, setSelectedWorkspacePath, setTabsState],
  );

  const handleDeleteRun = useCallback(
    (runId: string) => {
      void orchestrationBridge()
        .deleteRun(runId)
        .then(() => {
          setRuns((previous) => previous.filter((run) => run.id !== runId));
          setDetailsById((previous) => {
            if (!(runId in previous)) return previous;
            return Object.fromEntries(Object.entries(previous).filter(([id]) => id !== runId));
          });
          setTabsState((previous) => closeTabsForRun(previous, runId));
          refreshAll();
        })
        .catch(() => {
          toastError('Could not delete agent session');
        });
    },
    [refreshAll, setDetailsById, setRuns, setTabsState],
  );

  const handleSaveRunAsNode = useCallback(
    (runId: string) => {
      const cached = detailsById[runId];
      if (cached) {
        setNodeDraft(buildSessionNodeDraft(cached));
        return;
      }
      void orchestrationBridge()
        .getRun(runId)
        .then((detail) => {
          if (!detail) {
            toastError('Session details unavailable');
            return;
          }
          setDetailsById((previous) => ({ ...previous, [runId]: detail }));
          setNodeDraft(buildSessionNodeDraft(detail));
        })
        .catch(() => {
          toastError('Could not load session details');
        });
    },
    [detailsById, setDetailsById, setNodeDraft],
  );

  const handleResumeVaultEntry = useCallback(
    async (entry: OrchVaultEntryDetail) => {
      if (!entry.workspacePath) return;
      try {
        const created = await orchestrationBridge().createRun({
          objective: `Resume: ${entry.title}`.slice(0, 180),
          repoPath: entry.workspacePath,
          tasks: [
            {
              title: `Continue ${entry.agentId} session`.slice(0, 120),
              spec: vaultResumePrompt(entry),
              agentId: entry.agentId,
              permissionMode: 'workspace-write',
              worktreeMode: 'current',
              ...(entry.sessionId ? { resumeSessionId: entry.sessionId } : {}),
            },
          ],
        });
        setDetailsById((previous) => ({ ...previous, [created.run.id]: created }));
        setSelectedWorkspacePath(entry.workspacePath);
        setTabsState((previous) =>
          openAgentSessionTab(previous, {
            agentId: entry.agentId,
            workspacePath: entry.workspacePath,
            runId: created.run.id,
            taskId: created.tasks[0]?.id ?? null,
            title: created.run.objective,
          }),
        );
        setVaultEntryId(null);
        refreshAll();
      } catch (error) {
        toastError(error instanceof Error ? error.message : 'Could not resume this session.');
      }
    },
    [refreshAll, setDetailsById, setSelectedWorkspacePath, setTabsState, setVaultEntryId],
  );

  const handleOpenVaultPty = useCallback(
    (entry: OrchVaultEntryDetail) => {
      if (!entry.workspacePath) return;
      setTabsState((previous) =>
        openTerminalTab(previous, {
          workspacePath: entry.workspacePath as string,
          agentId: entry.agentId,
          ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
          title: `${entry.agentId} · ${entry.title}`.slice(0, 80),
        }),
      );
      setVaultEntryId(null);
    },
    [setTabsState, setVaultEntryId],
  );

  const handleSendDiffReviewComments = useCallback(
    async (workspacePath: string, prompt: string, groupId: TabGroupId) => {
      try {
        const target = findDiffTarget(workspacePath);
        if (target) {
          const updated = await orchestrationBridge().steerDispatch(target.dispatch.id, prompt);
          if (updated) {
            setDetailsById((previous) => ({ ...previous, [updated.run.id]: updated }));
            setTabsState((previous) =>
              openAgentSessionTab(previous, {
                agentId: target.dispatch.agentId,
                workspacePath: target.detail.run.repoPath ?? workspacePath,
                runId: updated.run.id,
                taskId: target.dispatch.taskId,
                title: updated.run.objective,
                groupId,
              }),
            );
            refreshAll();
          }
          return;
        }
        const created = await orchestrationBridge().createRun({
          objective: 'Address diff review comments',
          repoPath: workspacePath,
          tasks: [
            {
              title: 'Address diff review comments',
              spec: prompt,
              agentId: defaultAgentId,
              permissionMode: 'workspace-write',
              worktreeMode: 'current',
            },
          ],
        });
        setDetailsById((previous) => ({ ...previous, [created.run.id]: created }));
        setTabsState((previous) =>
          openAgentSessionTab(previous, {
            agentId: defaultAgentId,
            workspacePath,
            runId: created.run.id,
            taskId: created.tasks[0]?.id ?? null,
            title: created.run.objective,
            groupId,
          }),
        );
        refreshAll();
      } catch (error) {
        toastError(
          error instanceof Error ? error.message : 'Failed to send diff comments to agent.',
        );
      }
    },
    [defaultAgentId, findDiffTarget, refreshAll, setDetailsById, setTabsState],
  );

  return {
    handleSelectRun,
    handleLaunchSpecDag,
    handleDeleteRun,
    handleSaveRunAsNode,
    handleResumeVaultEntry,
    handleOpenVaultPty,
    handleSendDiffReviewComments,
  };
}
