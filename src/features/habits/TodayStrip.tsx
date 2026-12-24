import { useMemo } from 'react';
import { Check, Flame } from 'lucide-react';

import { AreaDot } from '@/components/ui/Chip';
import { useDeleteEvent, useLogEvent } from '@/core/data/mutations';
import { indexTicks, isDue, isTicked, streak, tickId, today } from '@/core/domain/events';
import { haptic, toastError } from '@/core/state/toast';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

/**
 * Today's habits, one tap each.
 *
 * The tap is the whole feature. No dialog, no confirmation, no toast on
 * success — a habit that costs a modal to tick is a habit that stops being
 * ticked by Thursday. Tapping again un-ticks it, which is the only undo it
 * needs.
 *
 * The write is idempotent by construction: a tick's document id is derived from
 * the habit and the date (lib/events.ts), so a double tap on a slow connection
 * cannot produce two ticks for one day.
 */
export function TodayStrip({
  habits,
  events,
}: {
  habits: BrainNode[];
  events: readonly BrainEvent[];
}) {
  const log = useLogEvent();
  const remove = useDeleteEvent();
  const date = today();

  const index = useMemo(() => indexTicks(events), [events]);
  const due = useMemo(
    () => habits.filter((h) => isDue(h, new Date())),
    [habits],
  );

  if (due.length === 0) return null;

  const done = due.filter((h) => isTicked(index, h.id, date)).length;

  const toggle = (habit: BrainNode) => {
    const id = tickId(habit.id, date);
    haptic();
    if (isTicked(index, habit.id, date)) {
      remove.mutate(id, {
        onError: () => { toastError(`Could not un-tick ${habit.title}`); },
      });
      return;
    }
    log.mutate(
      { id, kind: 'habit_tick', date, nodeId: habit.id, areas: habit.areas, value: 1 },
      { onError: () => { toastError(`Could not tick ${habit.title}`); } },
    );
  };

  return (
    <section aria-labelledby="habits-h" className="flex flex-col gap-3">
      <div className="relative flex items-baseline justify-between gap-4 border-b border-hair pb-2">
        <h2 id="habits-h" className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
          Today
        </h2>
        <p className="tnum font-mono text-2xs text-ink-faint">
          {done}/{due.length}
        </p>
        {/* The rule under the heading fills as the day's habits are done. */}
        <span
          aria-hidden
          className="absolute inset-x-0 -bottom-px h-px origin-left bg-accent transition-transform duration-(--duration-route) ease-(--ease-out)"
          style={{ transform: `scaleX(${String(done / due.length)})` }}
        />
      </div>

      <ul className="flex flex-col">
        {due.map((habit) => {
          const on = isTicked(index, habit.id, date);
          const run = streak(index, habit);
          return (
            <li key={habit.id} className="border-b border-hair last:border-0">
              <div className="flex items-center gap-3 min-h-9">
                {/* The tick target is the row, not a 16px box — this has to work
                    with a thumb (CLAUDE.md §Code and UI, mobile is not a scaled-down
                    desktop). */}
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => { toggle(habit); }}
                  className="flex items-center gap-3 grow min-w-0 py-1.5 -mx-2 px-2 rounded-xs text-left hover:bg-raised press"
                >
                  <span
                    aria-hidden
                    className={cx(
                      'grid place-items-center size-[18px] shrink-0 rounded-xs border',
                      'transition-colors duration-(--duration-micro)',
                      on ? 'bg-accent border-accent text-void' : 'bg-inset border-hair',
                    )}
                  >
                    <Check size={12} strokeWidth={2.5} className="tick" data-on={on ? '' : undefined} />
                  </span>
                  {habit.areas[0] && <AreaDot area={habit.areas[0]} size={5} />}
                  <span
                    className={cx(
                      'truncate text-sm min-w-0 line-through transition-colors duration-(--duration-std)',
                      on ? 'text-ink-faint decoration-ink-faint/40' : 'text-ink-hi decoration-transparent',
                    )}
                  >
                    {habit.title}
                  </span>
                </button>

                {run > 1 && (
                  <span
                    className="shrink-0 inline-flex items-center gap-1 text-2xs text-ink-lo tnum"
                    title={`${String(run)} days running`}
                  >
                    <Flame size={11} strokeWidth={1.5} aria-hidden />
                    {run}
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => { openNode(habit.id); }}
                  aria-label={`Open ${habit.title}`}
                  className="shrink-0 text-2xs text-ink-faint hover:text-accent transition-colors duration-(--duration-micro) px-1"
                >
                  →
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
