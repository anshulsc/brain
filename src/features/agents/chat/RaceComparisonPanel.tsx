import { useState } from 'react';
import {
  CheckCircle2,
  GitBranch,
  GitMerge,
  Loader2,
  Trophy,
  XCircle,
} from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import {
  orchestrationBridge,
  type OrchRunDetail,
} from '@/core/desktop/orchestrationBridge';
import { toastError, toastUndo } from '@/core/state/toast';
import { cx } from '@/core/utils/cx';
import { statusDotClass } from '../studio/agentMeta';

function formatTokensShort(n: number): string {
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

interface Props {
  detail: OrchRunDetail;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onAdopted?: () => void;
}

/**
 * Side-by-side Best-of-N race comparison banner shown whenever a run dispatches
 * 2+ independent parallel contenders (e.g. Claude vs. Kimi vs. Gemini) on the same spec.
 */
export function RaceComparisonPanel({
  detail,
  selectedTaskId,
  onSelectTask,
  onAdopted,
}: Props) {
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [adoptedId, setAdoptedId] = useState<string | null>(null);

  const rootTasks = detail.tasks.filter((t) => t.deps.length === 0);
  if (rootTasks.length < 2) return null;

  const adoptWinner = async (dispatchId: string, label: string): Promise<void> => {
    setAdoptingId(dispatchId);
    try {
      const res = await orchestrationBridge().adoptWorktreeBranch(dispatchId);
      setAdoptedId(dispatchId);
      if (res.backupCheckpoint) {
        const backupId = res.backupCheckpoint.id;
        toastUndo(`Adopted ${label} into workspace.`, () => {
          void orchestrationBridge().restoreCheckpoint(backupId);
        });
      }
      onAdopted?.();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Could not adopt candidate changes.');
    } finally {
      setAdoptingId(null);
    }
  };

  return (
    <section
      aria-label="Parallel race comparison"
      className="flex shrink-0 flex-col gap-2 border-b border-hair/70 bg-base/55 px-4 py-2.5"
    >
      <div className="flex items-center justify-between gap-2 text-2xs text-ink-lo">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink-hi">
          <Trophy size={12} className="text-accent" aria-hidden />
          Best-of-{String(rootTasks.length)} Race
        </span>
        <span className="text-[11px] text-ink-faint">
          Compare candidates side-by-side and adopt the best branch
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {rootTasks.map((task) => {
          const disp = detail.dispatches.findLast((d) => d.taskId === task.id) ?? null;
          const active = task.id === selectedTaskId;
          const verify = disp?.verification ?? null;
          const telemetry = disp?.telemetry ?? null;
          const isIsolated =
            Boolean(disp?.worktreePath) &&
            Boolean(detail.run.repoPath) &&
            disp?.worktreePath !== detail.run.repoPath;
          const canAdopt = Boolean(disp && isIsolated && task.status === 'completed');
          const totalTokens = telemetry ? telemetry.inputTokens + telemetry.outputTokens : 0;

          return (
            <div
              key={task.id}
              className={cx(
                'flex flex-col gap-1.5 rounded-lg border px-2.5 py-2 text-xs transition-colors',
                active
                  ? 'border-accent/55 bg-raised/90'
                  : 'border-hair bg-inset/75 hover:border-soft',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => { onSelectTask(task.id); }}
                  className="flex min-w-0 items-center gap-1.5 text-left"
                >
                  <span
                    className={cx('size-1.5 shrink-0 rounded-full', statusDotClass(disp?.status ?? task.status))}
                  />
                  <ProviderIcon provider={task.agentId} size={13} />
                  <span className="truncate font-medium text-ink-hi">{task.agentId}</span>
                  {task.model && (
                    <span className="truncate font-mono text-[10px] text-ink-faint">{task.model}</span>
                  )}
                </button>

                {verify && verify.status !== 'idle' && (
                  <span
                    className={cx(
                      'inline-flex shrink-0 items-center gap-0.5 font-mono text-[10px]',
                      verify.status === 'passed'
                        ? 'text-positive'
                        : verify.status === 'failed'
                          ? 'text-negative'
                          : 'text-accent',
                    )}
                  >
                    {verify.status === 'passed' ? (
                      <CheckCircle2 size={10} aria-hidden />
                    ) : verify.status === 'failed' ? (
                      <XCircle size={10} aria-hidden />
                    ) : (
                      <Loader2 size={10} className="animate-spin" aria-hidden />
                    )}
                    {verify.status}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-ink-faint tnum">
                <span>{task.status}</span>
                {telemetry?.lastTurnDurationMs !== null && telemetry?.lastTurnDurationMs !== undefined && (
                  <span>· {(telemetry.lastTurnDurationMs / 1000).toFixed(1)}s</span>
                )}
                {totalTokens > 0 && <span>· {formatTokensShort(totalTokens)} tok</span>}
                {disp?.branchName && (
                  <span className="inline-flex max-w-32 items-center gap-0.5 truncate">
                    <GitBranch size={9} aria-hidden /> {disp.branchName}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => { onSelectTask(task.id); }}
                  className="rounded-xs px-1.5 py-0.5 text-[11px] text-ink-lo hover:bg-base hover:text-ink-hi"
                >
                  {active ? 'Viewing' : 'Inspect'}
                </button>
                {canAdopt && disp && (
                  <button
                    type="button"
                    disabled={adoptingId !== null}
                    onClick={() => { void adoptWinner(disp.id, task.agentId); }}
                    className={cx(
                      'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium transition-opacity disabled:opacity-50',
                      adoptedId === disp.id
                        ? 'bg-positive/15 text-positive'
                        : 'bg-ink-hi text-void hover:opacity-90',
                    )}
                  >
                    {adoptingId === disp.id ? (
                      <Loader2 size={10} className="animate-spin" aria-hidden />
                    ) : (
                      <GitMerge size={10} aria-hidden />
                    )}
                    <span>{adoptedId === disp.id ? 'Adopted' : 'Adopt winner'}</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
