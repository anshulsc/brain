import { Play, Square } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { AI_PROVIDER_LABEL } from '@/core/desktop/aiBridge';
import type { RunStatus } from '@/features/assistant/core/runs';
import type { Conversation } from '@/features/assistant/core/store';
import { formatRelative } from '@/core/utils/dates';

const LABEL: Record<RunStatus, string> = {
  running: 'Running',
  waiting_for_approval: 'Needs approval',
  interrupted: 'Interrupted',
  failed: 'Failed',
  cancelled: 'Stopped',
  completed: 'Completed',
};

export function RunHistory({
  conversations,
  current,
  currentRun,
  onOpen,
  onResume,
  onCancel,
}: {
  conversations: readonly Conversation[];
  current: string;
  currentRun: Conversation['run'];
  onOpen: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: () => void;
}) {
  const runs = conversations.flatMap((conversation) => {
    const run = conversation.id === current ? currentRun : conversation.run;
    return run && run.status !== 'completed' && run.status !== 'cancelled' ? [{ conversation, run }] : [];
  });
  if (runs.length === 0) return null;
  return (
    <section aria-labelledby="agent-runs" className="mb-4 flex flex-col gap-2">
      <h3 id="agent-runs" className="text-2xs uppercase tracking-[0.12em] text-ink-faint">Agent runs</h3>
      {runs.map(({ conversation, run }) => (
        <div key={run.id} className="rounded-(--radius-glass) border border-hair bg-raised/40 px-3 py-2">
          <div className="flex items-start justify-between gap-2">
            <button type="button" className="min-w-0 grow text-left" onClick={() => { onOpen(conversation.id); }}>
              <span className="block truncate text-xs text-ink-hi">{conversation.title}</span>
              <span className="mt-0.5 block text-2xs text-ink-faint">
                {LABEL[run.status]} · {AI_PROVIDER_LABEL[conversation.provider]} · {formatRelative(run.updatedAt)}
              </span>
            </button>
            {conversation.id === current && ['running', 'waiting_for_approval', 'interrupted', 'failed'].includes(run.status) && (
              <Button
                variant="ghost"
                size="sm"
                disabled={conversation.items.some((item) => item.kind === 'change' && item.state === 'applying')}
                onClick={onCancel}
              >
                <Square size={12} strokeWidth={1.5} aria-hidden /> Stop
              </Button>
            )}
          </div>
          {run.status !== 'running' && run.status !== 'waiting_for_approval' && conversation.id === current && (
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => { onResume(conversation.id); }}>
              <Play size={12} strokeWidth={1.5} aria-hidden />
              {run.checkpoint?.work?.activeCall ? 'Resume without repeating that action' : 'Resume run'}
            </Button>
          )}
          {run.error && <p role="alert" className="mt-2 text-2xs text-negative">{run.error}</p>}
          <details className="mt-2">
            <summary className="cursor-pointer text-2xs text-ink-faint">Trace · {run.steps.length} steps</summary>
            <ol className="mt-2 flex flex-col gap-1 border-l border-hair pl-3 text-2xs text-ink-lo">
              {run.steps.slice(-8).map((step, index) => (
                <li key={`${String(step.at)}-${String(index)}`} className={step.isError ? 'text-negative' : undefined}>
                  {step.label}
                </li>
              ))}
            </ol>
          </details>
        </div>
      ))}
    </section>
  );
}
