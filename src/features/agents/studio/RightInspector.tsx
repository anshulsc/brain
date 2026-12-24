import {
  Activity,
  GitBranch,
  GitCompareArrows,
  Layers,
  Terminal,
  X,
} from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type {
  OrchDiffSnapshot,
  OrchDispatch,
  OrchRunDetail,
  OrchTask,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { statusDotClass } from './agentMeta';
import { AgentStreamView } from '../cli/AgentStreamView';
import { DagFlowGraph } from '../dag/DagFlowGraph';
import { InspectorChangesPane } from './InspectorChangesPane';
import { InspectorDebugPane } from './InspectorDebugPane';
import { useStudioLiveStore } from './studioLiveStore';
import type { CostGovernanceSummary } from './CostGovernanceCard';
import type { HibernationHudStatus } from './HibernationResourcesCard';

export type InspectorTab = 'changes' | 'debug' | 'tasks' | 'terminal';

interface Props {
  tab: InspectorTab;
  workspacePath: string | null;
  detail: OrchRunDetail | null;
  task: OrchTask | null;
  dispatch: OrchDispatch | null;
  diff: OrchDiffSnapshot | null;
  onRefreshDiff: () => void;
  onOpenFile: (relPath: string, opts: { preview: boolean; jumpLine?: number }) => void;
  onOpenReviewDiff?: () => void;
  onRequestHandoff?: () => void;
  costSummary?: CostGovernanceSummary | null;
  hibernationStatus?: HibernationHudStatus | null;
  hibernationPending?: boolean;
  onHibernationRefresh?: () => void;
  onHibernateIdle?: () => void;
  onWakeHibernatedResource?: (resourceId: string) => void;
  onTabChange: (tab: InspectorTab) => void;
  onSelectTask: (taskId: string) => void;
  onClose: () => void;
}

export function RightInspector({
  tab,
  workspacePath,
  detail,
  task,
  dispatch,
  diff,
  onRefreshDiff,
  onOpenFile,
  onOpenReviewDiff,
  onRequestHandoff,
  costSummary = null,
  hibernationStatus = null,
  hibernationPending = false,
  onHibernationRefresh,
  onHibernateIdle,
  onWakeHibernatedResource,
  onTabChange,
  onSelectTask,
  onClose,
}: Props) {
  const liveTail = useStudioLiveStore((state) => dispatch ? (state.liveTails[dispatch.id] ?? '') : '');
  const output = liveTail || dispatch?.lastOutputTail || '';
  const isWorking =
    dispatch?.status === 'running' || dispatch?.status === 'starting' || task?.status === 'dispatched';

  return (
    <aside
      aria-label="Workspace inspector"
      className="flex w-full shrink-0 flex-col border-t border-hair bg-base lg:w-80 xl:w-92 lg:border-l lg:border-t-0"
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-hair px-2">
        <div role="tablist" aria-label="Inspector tabs" className="glide relative flex items-center gap-0.5">
          {(
            [
              ['changes', 'Changes', GitCompareArrows],
              ['debug', 'Debug', Activity],
              ['tasks', 'Flow', Layers],
              ['terminal', 'Terminal', Terminal],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => { onTabChange(id); }}
              className={cx(
                'inline-flex h-6.5 items-center gap-1 rounded-xs px-2 text-2xs transition-colors',
                tab === id ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:bg-raised/60 hover:text-ink-hi',
              )}
            >
              <Icon size={12} aria-hidden />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label="Close inspector"
          onClick={onClose}
          className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
        >
          <X size={13} aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === 'changes' && (
          <InspectorChangesPane
            diff={diff}
            onRefresh={onRefreshDiff}
            {...(workspacePath
              ? { onOpenFile: (rel: string) => { onOpenFile(rel, { preview: false }); } }
              : {})}
            {...(onOpenReviewDiff ? { onOpenReviewDiff } : {})}
          />
        )}

        {tab === 'debug' && (
          <InspectorDebugPane
            workspacePath={workspacePath}
            dispatch={dispatch}
            {...(workspacePath
              ? { onOpenFile: (rel: string) => { onOpenFile(rel, { preview: false }); } }
              : {})}
            {...(onRequestHandoff ? { onRequestHandoff } : {})}
            costSummary={costSummary}
            hibernationStatus={hibernationStatus}
            hibernationPending={hibernationPending}
            {...(onHibernationRefresh ? { onHibernationRefresh } : {})}
            {...(onHibernateIdle ? { onHibernateIdle } : {})}
            {...(onWakeHibernatedResource ? { onWakeHibernatedResource } : {})}
          />
        )}

        {tab === 'tasks' &&
          (detail ? (
            <div className="flex flex-col gap-3">
              <DagFlowGraph
                detail={detail}
                selectedTaskId={task?.id ?? null}
                onSelectTask={onSelectTask}
              />
              <ul className="flex flex-col gap-1.5" aria-label="Run tasks">
                {detail.tasks.map((t) => {
                  const disp = detail.dispatches.findLast((d) => d.taskId === t.id);
                  const selected = task?.id === t.id;
                  return (
                    <li key={t.id}>
                      <button
                        type="button"
                        data-current={selected ? 'true' : undefined}
                        onClick={() => { onSelectTask(t.id); }}
                        className={cx(
                          'flex w-full flex-col gap-1 rounded-sm border p-2.5 text-left transition-colors',
                          selected
                            ? 'border-soft bg-raised text-ink-hi'
                            : 'border-hair bg-inset text-ink hover:bg-raised/60',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={cx(
                                'size-1.5 shrink-0 rounded-full',
                                statusDotClass(disp?.status ?? t.status),
                              )}
                            />
                            <span className="truncate text-xs font-medium">{t.title}</span>
                          </span>
                          <ProviderIcon provider={t.agentId} size={13} />
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-2xs text-ink-faint">
                          <span>{t.agentId}</span>
                          {t.model && <span>· {t.model}</span>}
                          {t.deps.length > 0 && <span>· ← {t.deps.join(',')}</span>}
                        </div>
                        {disp?.branchName && (
                          <p className="flex items-center gap-1 truncate font-mono text-2xs text-ink-lo">
                            <GitBranch size={10} aria-hidden /> {disp.branchName}
                          </p>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="py-8 text-center text-xs text-ink-faint">
              Open or start an agent session tab to inspect its task DAG flow.
            </p>
          ))}

        {tab === 'terminal' && (
          <AgentStreamView
            output={output}
            agentLabel={dispatch ? (task?.agentId ?? 'agent') : 'terminal'}
            live={isWorking}
            defaultView="terminal"
            emptyText="No output captured yet."
            maxHeightClass="max-h-[72vh]"
          />
        )}
      </div>
    </aside>
  );
}
