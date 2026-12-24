import { useId, useMemo } from 'react';
import { Check, Loader2, ShieldAlert, X } from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type { OrchRunDetail } from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { statusLabel } from '../studio/agentMeta';
import { computeDagLayout } from './dagLayout';

interface Props {
  detail: OrchRunDetail;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
}

function StatusGlyph({ status }: { status: string }) {
  if (status === 'completed' || status === 'settled') {
    return <Check size={11} className="shrink-0 text-positive" aria-hidden />;
  }
  if (status === 'failed') {
    return <X size={11} className="shrink-0 text-negative" aria-hidden />;
  }
  if (status === 'blocked' || status === 'waiting_gate') {
    return <ShieldAlert size={11} className="shrink-0 text-warning" aria-hidden />;
  }
  if (status === 'running' || status === 'starting' || status === 'dispatched') {
    return <Loader2 size={11} className="shrink-0 animate-spin text-accent" aria-hidden />;
  }
  return <span className="size-1.5 shrink-0 rounded-full bg-ink-faint" aria-hidden />;
}

/** Interactive topological SVG DAG graph for visualizing multi-agent orchestration pipelines. */
export function DagFlowGraph({ detail, selectedTaskId, onSelectTask }: Props) {
  const markerPrefix = useId().replace(/:/g, '');

  const statusByTaskId = useMemo(() => {
    const map: Record<string, string> = {};
    for (const task of detail.tasks) {
      const disp = detail.dispatches.findLast((d) => d.taskId === task.id);
      map[task.id] = disp?.status ?? task.status;
    }
    return map;
  }, [detail.dispatches, detail.tasks]);

  const layout = useMemo(
    () => computeDagLayout(detail.tasks, statusByTaskId),
    [detail.tasks, statusByTaskId],
  );

  if (layout.nodes.length === 0) return null;

  return (
    <div className="overflow-x-auto rounded-sm border border-hair bg-void p-2">
      <div
        className="relative"
        style={{ width: `${String(layout.width)}px`, height: `${String(layout.height)}px` }}
      >
        <svg
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${String(layout.width)} ${String(layout.height)}`}
          className="pointer-events-none absolute inset-0"
          aria-hidden
        >
          <defs>
            {(['done', 'active', 'idle'] as const).map((state) => (
              <marker
                key={state}
                id={`${markerPrefix}-${state}`}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path
                  d="M 1 1 L 7 4 L 1 7 z"
                  fill={
                    state === 'done'
                      ? 'var(--color-positive)'
                      : state === 'active'
                        ? 'var(--color-accent)'
                        : 'var(--color-soft)'
                  }
                />
              </marker>
            ))}
          </defs>

          {layout.edges.map((edge) => (
            <path
              key={edge.id}
              d={edge.path}
              fill="none"
              strokeWidth={edge.state === 'idle' ? 1.25 : 1.75}
              strokeDasharray={edge.state === 'active' ? '4 3' : undefined}
              stroke={
                edge.state === 'done'
                  ? 'var(--color-positive)'
                  : edge.state === 'active'
                    ? 'var(--color-accent)'
                    : 'var(--color-soft)'
              }
              markerEnd={`url(#${markerPrefix}-${edge.state})`}
            />
          ))}
        </svg>

        {layout.nodes.map((node) => {
          const status = statusByTaskId[node.task.id] ?? node.task.status;
          const selected = selectedTaskId === node.task.id;
          return (
            <button
              key={node.task.id}
              type="button"
              data-current={selected ? 'true' : undefined}
              onClick={() => { onSelectTask(node.task.id); }}
              style={{
                left: `${String(node.x)}px`,
                top: `${String(node.y)}px`,
                width: `${String(node.width)}px`,
                height: `${String(node.height)}px`,
              }}
              className={cx(
                'absolute flex flex-col justify-between rounded-sm border px-2.5 py-2 text-left transition-colors',
                selected
                  ? 'border-accent/65 bg-raised text-ink-hi'
                  : status === 'running' || status === 'starting' || status === 'dispatched'
                    ? 'border-accent/35 bg-inset text-ink-hi hover:bg-raised'
                    : status === 'blocked' || status === 'waiting_gate'
                      ? 'border-warning/45 bg-inset text-ink-hi hover:bg-raised'
                      : 'border-hair bg-inset text-ink hover:border-soft hover:bg-raised',
              )}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <ProviderIcon provider={node.task.agentId} size={13} />
                  <span className="truncate text-2xs font-medium">{node.task.title}</span>
                </span>
                <StatusGlyph status={status} />
              </div>
              <div className="flex items-center justify-between gap-1 font-mono text-[10px] text-ink-faint">
                <span className="truncate">{node.task.model || node.task.agentId}</span>
                <span className="shrink-0">{statusLabel(node.task.status)}</span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
