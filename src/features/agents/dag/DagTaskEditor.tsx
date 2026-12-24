import { Plus, Trash2 } from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import type { OrchWorktreeMode } from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { EFFORT_CHOICES, type AgentId, type EffortChoice } from '../studio/agentMeta';

export interface DraftDagTask {
  id: string;
  title: string;
  spec: string;
  agentId: AgentId;
  model: string;
  effort: EffortChoice;
  worktreeMode: OrchWorktreeMode;
  deps: string[];
}

interface Props {
  agents: readonly AiCliAgentInfo[];
  tasks: readonly DraftDagTask[];
  hasGitRepo: boolean;
  onAdd: () => void;
  onUpdate: (index: number, patch: Partial<DraftDagTask>) => void;
  onToggleDep: (index: number, depId: string) => void;
  onRemove: (index: number) => void;
}

export function DagTaskEditor({
  agents,
  tasks,
  hasGitRepo,
  onAdd,
  onUpdate,
  onToggleDep,
  onRemove,
}: Props) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <span className="text-2xs font-medium uppercase tracking-wider text-ink-faint">
          Steps ({String(tasks.length)})
        </span>
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex items-center gap-1 rounded-xs px-2 py-1 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
        >
          <Plus size={12} aria-hidden /> Add step
        </button>
      </div>

      {tasks.map((task, idx) => {
        const agentMeta = agents.find((a) => a.id === task.agentId);
        const models = agentMeta?.models ?? [{ id: '', label: 'CLI default' }];
        const isCustomModel = task.model !== '' && !models.some((m) => m.id === task.model);
        return (
          <div key={task.id} className="flex flex-col gap-2.5 rounded-md border border-hair bg-inset p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label={`CLI for ${task.id}`}>
                <span className="mr-1 rounded-xs bg-raised px-1.5 py-0.5 font-mono text-2xs text-ink-faint">
                  {task.id}
                </span>
                {agents.map((agent) => (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => { onUpdate(idx, { agentId: agent.id, model: '', effort: 'default' }); }}
                    className={cx(
                      'inline-flex items-center gap-1.5 rounded-xs border px-2 py-0.5 text-2xs transition-colors',
                      task.agentId === agent.id
                        ? 'border-soft bg-raised text-ink-hi'
                        : agent.installed
                          ? 'border-transparent text-ink-lo hover:bg-raised/60 hover:text-ink-hi'
                          : 'border-transparent text-ink-faint opacity-55 hover:opacity-90',
                    )}
                  >
                    <ProviderIcon provider={agent.id} size={12} />
                    <span>{agent.label}</span>
                    <span className={cx('size-1.5 rounded-full', agent.installed ? 'bg-positive' : 'bg-ink-faint')} />
                  </button>
                ))}
              </div>
              {tasks.length > 1 && (
                <button
                  type="button"
                  aria-label={`Remove ${task.id}`}
                  onClick={() => { onRemove(idx); }}
                  className="rounded-xs p-1 text-ink-faint hover:bg-raised hover:text-negative"
                >
                  <Trash2 size={12} aria-hidden />
                </button>
              )}
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              <input
                type="text"
                value={task.title}
                onChange={(e) => { onUpdate(idx, { title: e.target.value }); }}
                placeholder="Step title"
                className="rounded-xs border border-hair bg-base px-2.5 py-1.5 text-xs text-ink-hi focus:border-soft focus:outline-none sm:col-span-2"
              />
              <select
                aria-label="Worktree isolation"
                value={task.worktreeMode}
                onChange={(e) => { onUpdate(idx, { worktreeMode: e.target.value as OrchWorktreeMode }); }}
                className="rounded-xs border border-hair bg-base px-2 py-1.5 text-xs text-ink focus:border-soft focus:outline-none"
              >
                <option value="new-branch" disabled={!hasGitRepo}>Isolated worktree</option>
                <option value="current">Shared folder</option>
                <option value="none">No repo</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={`Model for ${task.id}`}
                value={isCustomModel ? '__custom__' : task.model}
                onChange={(e) => {
                  const val = e.target.value;
                  onUpdate(idx, { model: val === '__custom__' ? 'custom-model' : val });
                }}
                className="rounded-xs border border-hair bg-base px-2 py-1 text-2xs text-ink-hi focus:border-soft focus:outline-none"
              >
                {models.map((m) => (
                  <option key={m.id || 'default'} value={m.id}>
                    {m.label}{m.tag ? ` · ${m.tag}` : ''}
                  </option>
                ))}
                <option value="__custom__">Custom model ID…</option>
              </select>

              {isCustomModel && (
                <input
                  type="text"
                  value={task.model}
                  onChange={(e) => { onUpdate(idx, { model: e.target.value }); }}
                  placeholder="model-id"
                  className="w-40 rounded-xs border border-soft bg-base px-2 py-1 font-mono text-2xs text-ink-hi focus:outline-none"
                />
              )}

              {agentMeta?.supportsEffort && (
                <select
                  aria-label={`Reasoning effort for ${task.id}`}
                  value={task.effort}
                  onChange={(e) => { onUpdate(idx, { effort: e.target.value as EffortChoice }); }}
                  className="rounded-xs border border-hair bg-base px-2 py-1 text-2xs text-ink-lo focus:border-soft focus:outline-none"
                >
                  {EFFORT_CHOICES.map((level) => (
                    <option key={level.id} value={level.id}>Effort: {level.label}</option>
                  ))}
                </select>
              )}
            </div>

            <textarea
              rows={2}
              value={task.spec}
              onChange={(e) => { onUpdate(idx, { spec: e.target.value }); }}
              placeholder="Instructions, files to touch, and checks to run…"
              className="w-full resize-y rounded-xs border border-hair bg-base px-2.5 py-2 text-xs text-ink-hi focus:border-soft focus:outline-none"
            />

            {idx > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-2xs text-ink-faint">
                <span>Depends on:</span>
                {tasks.slice(0, idx).map((prev) => (
                  <button
                    key={prev.id}
                    type="button"
                    onClick={() => { onToggleDep(idx, prev.id); }}
                    className={cx(
                      'rounded-xs border px-1.5 py-0.5 font-mono transition-colors',
                      task.deps.includes(prev.id)
                        ? 'border-soft bg-raised text-ink-hi'
                        : 'border-hair text-ink-faint hover:text-ink',
                    )}
                  >
                    {prev.id}{prev.title ? ` · ${prev.title.slice(0, 14)}` : ''}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
