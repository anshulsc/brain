import { AlertTriangle, CheckCircle2, Circle, FileCode2 } from 'lucide-react';
import { cx } from '@/core/utils/cx';
import { AGENT_BRAND, type AgentId } from './agentMeta';
import type { SpecDagPreview } from './specStudioModel';

interface SpecTaskDagPreviewProps {
  preview: SpecDagPreview;
  preferredAgent: AgentId;
}

export function SpecTaskDagPreview({ preview, preferredAgent }: SpecTaskDagPreviewProps) {
  return (
    <aside className="flex min-h-0 flex-col gap-2 overflow-y-auto bg-base p-3">
      <span className="text-2xs font-medium uppercase tracking-[0.12em] text-ink-lo">
        Launch-ready DAG ({String(preview.pendingTasks.length)} pending / {String(preview.tasks.length)} total)
      </span>

      {preview.errors.length > 0 && (
        <div role="alert" className="flex flex-col gap-1 rounded-xs border border-negative/40 bg-negative/10 p-2 text-2xs text-negative">
          {preview.errors.map((error) => (
            <div key={error} className="flex items-center gap-1.5">
              <AlertTriangle size={12} aria-hidden />
              <span>{error}</span>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        {preview.tasks.map((task) => {
          const agent = task.agentId ?? preferredAgent;
          return (
            <div
              key={task.key}
              className={cx(
                'flex flex-col gap-1 rounded-xs border p-2',
                task.completed ? 'border-hair bg-inset/50 opacity-65' : 'border-hair bg-raised',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="inline-flex items-start gap-1.5 font-medium text-ink-hi">
                  {task.completed ? (
                    <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-positive" aria-hidden />
                  ) : (
                    <Circle size={12} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden />
                  )}
                  <span className="mt-0.5 font-mono text-2xs text-accent">[{task.key}]</span>
                  <span className={cx(task.completed && 'line-through')}>{task.title}</span>
                </span>
                <span className="shrink-0 rounded-xs border border-hair bg-inset px-1.5 py-0.5 font-mono text-[10px] text-ink-lo">
                  {AGENT_BRAND[agent].short} · {agent}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-ink-faint">
                <span>deps: {task.deps.length > 0 ? task.deps.join(', ') : 'none'}</span>
                {task.model && <span>model: {task.model}</span>}
                {task.permissionMode && <span>mode: {task.permissionMode}</span>}
                {task.files.length > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <FileCode2 size={10} aria-hidden /> {task.files.join(', ')}
                  </span>
                )}
              </div>
              {task.details && <p className="whitespace-pre-wrap text-2xs text-ink-lo">{task.details}</p>}
            </div>
          );
        })}
        {preview.tasks.length === 0 && (
          <p className="text-2xs text-ink-faint">
            Add checklist rows like <code>- [ ] [T1] Build module (deps: none) [agent: kimi]</code>.
          </p>
        )}
      </div>
    </aside>
  );
}
