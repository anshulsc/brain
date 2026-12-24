import { useMemo } from 'react';
import { format, parseISO } from 'date-fns';

import { AREA_COLOR } from '@/core/domain/areas';
import {
  EVENT_WINDOW_DAYS,
  completionRate,
  indexTicks,
  isDue,
  isTicked,
  lastDays,
  streak,
} from '@/core/domain/events';
import { cx } from '@/core/utils/cx';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

/**
 * Ninety days of a habit, as dots.
 *
 * Hand-rolled rather than a chart library — this is a grid of divs, and ADR
 * 0001 §4 declined 116 kB of Recharts for exactly this kind of drawing. The
 * gym app renders the same shape the same way (ADR 0002 §F8).
 *
 * A day the habit was not due is drawn faintly rather than skipped: a
 * weekday-only habit should read as five-on-two-off, and a grid with holes in
 * it cannot show that.
 */
export function HabitHeatmap({
  habit,
  events,
}: {
  habit: BrainNode;
  events: readonly BrainEvent[];
}) {
  const index = useMemo(() => indexTicks(events), [events]);
  const days = useMemo(() => lastDays(EVENT_WINDOW_DAYS), []);
  const run = streak(index, habit);
  const rate = completionRate(index, habit, 30);
  const colour = AREA_COLOR[habit.areas[0] ?? 'admin'];

  // Columns are weeks, rows are weekdays — the shape everyone already reads.
  // The first column is padded so every row is the same weekday throughout.
  const firstDay = days[0];
  const pad = firstDay ? (parseISO(firstDay).getDay() + 6) % 7 : 0;
  const cells: (string | null)[] = [...Array.from({ length: pad }, () => null), ...days];

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
        <h3 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Last 90 days</h3>
        <p className="text-2xs text-ink-faint tnum">
          {run > 0 && `${String(run)} day streak · `}
          {rate === null ? 'never due' : `${String(Math.round(rate * 100))}% of the last 30`}
        </p>
      </div>

      <div
        className="grid grid-flow-col gap-[3px] overflow-x-auto pb-1"
        style={{ gridTemplateRows: 'repeat(7, 1fr)' }}
        role="img"
        aria-label={`${String(run)} day streak. ${
          rate === null ? '' : `${String(Math.round(rate * 100))} percent of the last thirty days.`
        }`}
      >
        {cells.map((date, i) => {
          if (!date) return <span key={`pad-${String(i)}`} aria-hidden />;
          const due = isDue(habit, parseISO(date));
          const on = isTicked(index, habit.id, date);
          return (
            <span
              key={date}
              title={`${format(parseISO(date), 'd MMM')}${on ? ' — done' : due ? '' : ' — not due'}`}
              className={cx('block size-[9px] rounded-[2px]', !on && (due ? 'bg-inset' : 'bg-raised/60'))}
              style={on ? { background: colour } : undefined}
            />
          );
        })}
      </div>
    </section>
  );
}
