import { useState } from 'react';
import { addDays, addMonths, format, isSameDay, isSameWeek, startOfMonth, startOfWeek } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton } from '@/components/ui/Button';
import { dayKey, MONTH_CELLS, type CalendarView } from '@/features/calendar/lib/time';
import { useNow } from '@/hooks/useNow';
import { cx } from '@/core/utils/cx';

/** A month to jump around in. Callers key it by the month shown, so it follows the main view. */
export function MiniMonth({ cursor, view, onPick }: { cursor: Date; view: CalendarView; onPick: (day: Date) => void }) {
  const now = useNow();
  const [month, setMonth] = useState(() => startOfMonth(cursor));
  const start = startOfWeek(month, { weekStartsOn: 1 });
  return (
    <section aria-label="Jump to a date">
      <div className="mb-1 flex items-center">
        <h2 className="grow font-display text-md text-ink-hi">{format(month, 'MMMM yyyy')}</h2>
        <IconButton size="sm" label="Earlier month" onClick={() => { setMonth((at) => addMonths(at, -1)); }}><ChevronLeft size={14} aria-hidden /></IconButton>
        <IconButton size="sm" label="Later month" onClick={() => { setMonth((at) => addMonths(at, 1)); }}><ChevronRight size={14} aria-hidden /></IconButton>
      </div>
      <div className="grid grid-cols-7 text-center text-2xs">
        {Array.from({ length: 7 }, (_, index) => <span key={index} aria-hidden className="py-1 text-ink-faint">{format(addDays(start, index), 'EEEEE')}</span>)}
        {Array.from({ length: MONTH_CELLS }, (_, index) => {
          const day = addDays(start, index);
          const today = isSameDay(day, now);
          const inWeek = view === 'week' && isSameWeek(day, cursor, { weekStartsOn: 1 });
          return (
            <button
              key={dayKey(day)}
              type="button"
              aria-label={format(day, 'EEEE d MMMM yyyy')}
              aria-pressed={view === 'day' ? isSameDay(day, cursor) : inWeek}
              onClick={() => { onPick(day); }}
              className={cx('group grid h-7 place-items-center', inWeek && 'bg-raised', inWeek && index % 7 === 0 && 'rounded-l-full', inWeek && index % 7 === 6 && 'rounded-r-full')}
            >
              <span className={cx('grid size-6 place-items-center rounded-full tabular-nums transition-colors duration-(--duration-micro)', today ? 'bg-accent font-medium text-void' : view === 'day' && isSameDay(day, cursor) ? 'bg-raised text-ink-hi' : cx('group-hover:bg-soft', day.getMonth() === month.getMonth() ? 'text-ink' : 'text-ink-faint'))}>{format(day, 'd')}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
