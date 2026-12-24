import { useMemo, useState } from 'react';
import { Check } from 'lucide-react';

import { cx } from '@/core/utils/cx';
import { formatDate } from '@/core/utils/dates';
import { useCreateLinkedNode, useUpdateNode } from '@/core/data/mutations';
import { haptic, toastError } from '@/core/state/toast';
import { projectTodos } from '@/core/domain/todos';
import { openNode } from '@/core/state/ui';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';

/**
 * A project's to-do list, in the project (lib/todos.ts for what it is made of).
 *
 * Kept quiet on purpose. What is owed is the list; what is finished folds away
 * under one line and is the history; progress is a hairline and a count. Adding
 * is one field and Enter, and the field keeps focus so a list can be typed out.
 */
export function ProjectTodos({
  project,
  nodes,
  edges,
}: {
  project: BrainNode;
  nodes: readonly BrainNode[];
  edges: readonly Edge[];
}) {
  const add = useCreateLinkedNode();
  const update = useUpdateNode();
  const [draft, setDraft] = useState('');
  const { open, done, progress } = useMemo(() => projectTodos(project.id, nodes, edges), [project.id, nodes, edges]);
  const total = open.length + done.length;

  const submit = () => {
    const title = draft.trim();
    if (!title) return;
    setDraft('');
    add.mutate(
      { node: { type: 'task', title, areas: project.areas, status: 'todo' }, to: project.id, rel: 'part_of' },
      { onError: () => { toastError(`Could not add “${title}”`); } },
    );
  };

  const setDone = (task: BrainNode, isDone: boolean) => {
    haptic();
    update.mutate(
      isDone
        ? { id: task.id, type: 'task', patch: { status: 'done' }, dates: { completedAt: new Date() } }
        : { id: task.id, type: 'task', patch: { status: 'todo' }, clear: ['completedAt'] },
      { onError: () => { toastError(`Could not update “${task.title}”`); } },
    );
  };

  return (
    <section aria-labelledby="todos-h" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
        <h3 id="todos-h" className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
          To do
        </h3>
        {progress !== null && (
          <p className="tnum font-mono text-2xs text-ink-faint">
            {done.length}/{total} · {Math.round(progress * 100)}%
          </p>
        )}
      </div>

      {progress !== null && (
        <div
          role="progressbar"
          aria-label="To-dos done"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done.length}
          className="h-0.5 -mt-3 bg-inset overflow-hidden"
        >
          <div className="h-full bg-accent/70 transition-[width] duration-(--duration-std)" style={{ width: `${String(progress * 100)}%` }} />
        </div>
      )}

      {open.length > 0 && (
        <ul className="flex flex-col">
          {open.map((task) => (
            <TodoRow key={task.id} task={task} done={false} onToggle={() => { setDone(task, true); }} />
          ))}
        </ul>
      )}

      <input
        value={draft}
        aria-label={`Add a to-do to ${project.title}`}
        placeholder={total === 0 ? 'Add the first to-do, then Enter' : 'Add a to-do'}
        onChange={(e) => { setDraft(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submit();
          }
        }}
        className="h-8 px-2 -mx-2 rounded-xs text-sm text-ink-hi placeholder:text-ink-faint hover:bg-raised focus:bg-raised outline-none focus-visible:outline-none"
      />

      {done.length > 0 && (
        <details className="group">
          <summary className="hit-target inline-flex items-center gap-1.5 text-2xs text-ink-faint hover:text-ink-lo cursor-pointer select-none list-none">
            <span className="transition-transform duration-(--duration-micro) group-open:rotate-90" aria-hidden>›</span>
            Done · {done.length}
          </summary>
          <ul className="flex flex-col pt-1">
            {done.map((task) => (
              <TodoRow key={task.id} task={task} done onToggle={() => { setDone(task, false); }} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function TodoRow({ task, done, onToggle }: { task: BrainNode; done: boolean; onToggle: () => void }) {
  return (
    <li className="group flex items-center gap-2.5 min-h-8 -mx-2 px-2 rounded-xs hover:bg-raised">
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={`${done ? 'Reopen' : 'Finish'} ${task.title}`}
        onClick={onToggle}
        className={cx(
          'hit-target [--hit-slop:4px] grid place-items-center size-4 shrink-0 rounded-xs border transition-colors duration-(--duration-micro)',
          done ? 'bg-accent/70 border-transparent text-void' : 'bg-inset border-soft hover:border-accent',
        )}
      >
        {done && <Check size={11} strokeWidth={2.5} aria-hidden />}
      </button>
      <button
        type="button"
        onClick={() => { openNode(task.id); }}
        className={cx('grow min-w-0 text-left text-sm truncate', done ? 'text-ink-faint line-through' : 'text-ink-hi')}
      >
        {task.title}
      </button>
      {done ? (
        <span className="tnum shrink-0 text-2xs text-ink-faint">{formatDate(task.completedAt ?? task.updatedAt)}</span>
      ) : (
        task.status === 'doing' || task.status === 'blocked' ? (
          <span className="shrink-0 text-2xs text-ink-faint">{task.status}</span>
        ) : null
      )}
    </li>
  );
}
