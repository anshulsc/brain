import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';

import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import {
  orchestrationBridge,
  type OrchDiffSnapshot,
  type OrchRunDetail,
} from '@/core/desktop/orchestrationBridge';
import { parseDiffSummary } from '../studio/agentMeta';
import type { InspectorTab } from '../studio/RightInspector';
import { RunBuilder } from '../dag/RunBuilder';
import { buildSessionNodeDraft, type SaveNodeDraft } from '../studio/sessionNodeDraft';
import type { AgentSessionTab } from '../studio/tabStore';
import { WorkerChatCanvas } from './WorkerChatCanvas';
import { useStudioLiveStore } from '../studio/studioLiveStore';
import { ActivityReplayController, type ActivityReplaySnapshot } from './activityReplay';

interface Props {
  tab: AgentSessionTab;
  agents: readonly AiCliAgentInfo[];
  detail: OrchRunDetail | null;
  diff: OrchDiffSnapshot | null;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  initialSeed?: { prompt: string; nodeId: string } | null;
  linkedNodeId?: string;
  onBindRun: (tabId: string, created: OrchRunDetail) => void;
  onDetailUpdated: (detail: OrchRunDetail) => void;
  onSelectTask: (tabId: string, taskId: string) => void;
  onSaveAsNode: (draft: SaveNodeDraft) => void;
  onDeleteRun: (runId: string) => void;
  onHandoffCreated?: (created: OrchRunDetail) => void;
  onOpenPtyHandoff?: (opts: {
    workspacePath: string;
    agentId: AgentSessionTab['agentId'];
    sessionId?: string;
    title?: string;
  }) => void;
  onOpenInspector: (tab: InspectorTab) => void;
  onToggleInspector: () => void;
  onOpenFile?: (relPath: string, opts: { preview: boolean; jumpLine?: number }) => void;
}

export function AgentSessionPane({
  tab,
  agents,
  detail,
  diff,
  inspectorOpen,
  inspectorTab,
  initialSeed,
  linkedNodeId,
  onBindRun,
  onDetailUpdated,
  onSelectTask,
  onSaveAsNode,
  onDeleteRun,
  onHandoffCreated,
  onOpenPtyHandoff,
  onOpenInspector,
  onToggleInspector,
  onOpenFile,
}: Props) {
  const activeTask = detail?.tasks.find((t) => t.id === tab.taskId) ?? detail?.tasks[0] ?? null;
  const activeDispatch = activeTask
    ? (detail?.dispatches.findLast((d) => d.taskId === activeTask.id) ?? null)
    : null;
  const liveTail = useStudioLiveStore((state) =>
    activeDispatch ? (state.liveTails[activeDispatch.id] ?? '') : '',
  );
  const diffSummary = useMemo(
    () => (diff ? parseDiffSummary(diff.diff, diff.status) : null),
    [diff],
  );
  const dispatchId = activeDispatch?.id ?? null;
  const [activity, setActivity] = useState<ActivityReplaySnapshot | null>(null);

  useEffect(() => {
    if (!dispatchId) return;
    let controller: ActivityReplayController;
    try {
      controller = new ActivityReplayController(dispatchId, orchestrationBridge(), setActivity);
      controller.start();
    } catch (error) {
      queueMicrotask(() => {
        setActivity({
          dispatchId,
          blocks: [],
          hasTranscript: false,
          afterSequence: 0,
          hydrated: true,
          error: `Activity replay failed: ${error instanceof Error ? error.message : String(error)}`,
          revision: 0,
        });
      });
      return;
    }
    const catchUp = (): void => {
      void controller.catchUp();
    };
    const catchUpWhenVisible = (): void => {
      if (document.visibilityState === 'visible') catchUp();
    };
    window.addEventListener('focus', catchUp);
    window.addEventListener('online', catchUp);
    document.addEventListener('visibilitychange', catchUpWhenVisible);
    return () => {
      controller.stop();
      window.removeEventListener('focus', catchUp);
      window.removeEventListener('online', catchUp);
      document.removeEventListener('visibilitychange', catchUpWhenVisible);
    };
  }, [dispatchId]);

  const activeActivity = activity?.dispatchId === dispatchId ? activity : null;

  // Provisional new chat session tab — ready to prompt right inside this tab!
  if (!tab.runId) {
    return (
      <RunBuilder
        key={`${tab.id}::${initialSeed?.nodeId ?? ''}`}
        agents={agents}
        initialAgent={tab.agentId}
        initialRepoPath={tab.workspacePath}
        {...(initialSeed
          ? { initialPrompt: initialSeed.prompt, initialAttachedNodeIds: [initialSeed.nodeId] }
          : {})}
        defaultMode="quick"
        onCreated={(created) => {
          onBindRun(tab.id, created);
        }}
      />
    );
  }

  if (!detail) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-xs text-ink-faint">
        <Loader2 size={14} className="animate-spin" aria-hidden /> Loading session…
      </div>
    );
  }

  const activeAgentInfo = activeTask
    ? (agents.find((a) => a.id === activeTask.agentId) ?? null)
    : null;

  return (
    <WorkerChatCanvas
      detail={detail}
      task={activeTask}
      dispatch={activeDispatch}
      agentInfo={activeAgentInfo}
      agents={agents}
      liveTail={liveTail}
      activity={activeActivity}
      diffSummary={diffSummary}
      inspectorOpen={inspectorOpen}
      inspectorTab={inspectorTab}
      onSelectTask={(taskId) => {
        onSelectTask(tab.id, taskId);
      }}
      onSaveAsNode={() => {
        onSaveAsNode(buildSessionNodeDraft(detail, diffSummary, linkedNodeId));
      }}
      onDeleteRun={() => {
        onDeleteRun(detail.run.id);
      }}
      {...(onHandoffCreated ? { onHandoffCreated } : {})}
      {...(onOpenPtyHandoff ? { onOpenPtyHandoff } : {})}
      onOpenInspector={onOpenInspector}
      onToggleInspector={onToggleInspector}
      {...(onOpenFile ? { onOpenFile } : {})}
      onUpdated={onDetailUpdated}
    />
  );
}
