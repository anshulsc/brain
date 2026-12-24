import { useEffect, useState } from 'react';
import { Clock, GitFork, Loader2 } from 'lucide-react';

import { AgentProgressRing, ProviderIcon } from '@/components/icons/AgentIcons';
import type { OrchRunDetail } from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { statusDotClass } from '../studio/agentMeta';
import { computeRunProgress } from '../dag/dagLayout';

function formatElapsed(startMs: number, endMs: number): string {
  const sec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  if (sec < 60) return `${String(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins)}m ${String(rem).padStart(2, '0')}s`;
}

export function RunProgressBar({
  detail,
  selectedTaskId,
  onSelectTask,
  onOpenGraph,
}: {
  detail: OrchRunDetail;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onOpenGraph: () => void;
}) {
  const isActive = detail.run.status === 'active';
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!isActive || detail.tasks.length <= 1) return;
    const id = window.setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { window.clearInterval(id); };
  }, [detail.tasks.length, isActive]);

  // Keep single-task chat sessions serene and uncluttered like Claude Chat;
  // only show the multi-task DAG progress strip for actual multi-worker pipelines.
  if (detail.tasks.length <= 1) return null;

  const stats = computeRunProgress(detail);
  const verifyingCount = detail.dispatches.filter((d) => d.verification?.status === 'running').length;
  const elapsed = formatElapsed(
    detail.run.createdAt,
    isActive ? now : detail.run.updatedAt,
  );
  const pct = (count: number): string =>
    stats.total === 0 ? '0%' : `${String((count / stats.total) * 100)}%`;

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-hair/70 bg-base/40 px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AgentProgressRing percent={stats.percent} tone={stats.tone} size={15} />
          <span className="text-xs font-medium text-ink-hi">
            {String(stats.completed)}/{String(stats.total)} tasks
          </span>
          <span className="font-mono text-2xs text-ink-faint tnum">{String(stats.percent)}%</span>
          {stats.running > 0 && (
            <span className="inline-flex items-center gap-1 rounded-xs bg-accent/12 px-1.5 py-0.5 text-2xs text-accent">
              <Loader2 size={10} className="animate-spin" aria-hidden />
              {String(stats.running)} running
            </span>
          )}
          {verifyingCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-xs bg-positive/12 px-1.5 py-0.5 text-2xs text-positive">
              <Loader2 size={10} className="animate-spin" aria-hidden />
              {String(verifyingCount)} verifying
            </span>
          )}
          {stats.waitingGate > 0 && (
            <span className="rounded-xs bg-warning/15 px-1.5 py-0.5 text-2xs text-warning">
              Needs approval
            </span>
          )}
          {stats.failed > 0 && (
            <span className="rounded-xs bg-negative/15 px-1.5 py-0.5 text-2xs text-negative">
              {String(stats.failed)} failed
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-2xs text-ink-faint">
          <span className="inline-flex items-center gap-1 font-mono tnum">
            <Clock size={11} aria-hidden /> {elapsed}
          </span>
          <button
            type="button"
            onClick={onOpenGraph}
            className="inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
          >
            <GitFork size={11} aria-hidden /> Flow graph
          </button>
        </div>
      </div>

      {/* Segmented status progress rail */}
      <div className="flex h-1 w-full overflow-hidden rounded-full bg-inset" aria-hidden>
        {stats.completed > 0 && (
          <span className="h-full bg-positive/85 transition-[width] duration-300" style={{ width: pct(stats.completed) }} />
        )}
        {stats.running > 0 && (
          <span className="h-full animate-pulse bg-accent transition-[width] duration-300" style={{ width: pct(stats.running) }} />
        )}
        {stats.waitingGate > 0 && (
          <span className="h-full bg-warning transition-[width] duration-300" style={{ width: pct(stats.waitingGate) }} />
        )}
        {stats.failed > 0 && (
          <span className="h-full bg-negative/85 transition-[width] duration-300" style={{ width: pct(stats.failed) }} />
        )}
      </div>

      {/* Compact multi-worker quick switcher with brand icons */}
      <div className="flex items-center gap-1 overflow-x-auto pt-0.5">
        {detail.tasks.map((t) => {
          const disp = detail.dispatches.findLast((d) => d.taskId === t.id);
          const active = t.id === selectedTaskId;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => { onSelectTask(t.id); }}
              className={cx(
                'inline-flex shrink-0 items-center gap-1.5 rounded-xs border px-2 py-1 text-2xs transition-colors',
                active
                  ? 'border-soft bg-raised text-ink-hi'
                  : 'border-transparent text-ink-lo hover:bg-raised/50 hover:text-ink-hi',
              )}
            >
              <span className={cx('size-1.5 rounded-full', statusDotClass(disp?.status ?? t.status))} />
              <ProviderIcon provider={t.agentId} size={12} />
              <span className="max-w-40 truncate">{t.title}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
