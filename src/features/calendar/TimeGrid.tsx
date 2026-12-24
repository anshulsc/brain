import { useEffect, useRef } from 'react';
import { addDays, differenceInCalendarDays, format, isSameDay, startOfDay, startOfWeek } from 'date-fns';
import { AllDay } from '@/features/calendar/AllDay';
import { DayColumn } from '@/features/calendar/DayColumn';
import { entriesOnDay, isBar, type CalendarEntry } from '@/features/calendar/lib/entries';
import { DAY_MINUTES, layoutSpans } from '@/features/calendar/lib/layout';
import { dayKey } from '@/features/calendar/lib/time';
import { useNow } from '@/hooks/useNow';
import { cx } from '@/core/utils/cx';

const HOUR = 52;
/** Width of the hour labels. */
const GUTTER = 56;
const HOURS = Array.from({ length: 23 }, (_, index) => index + 1);
/** Where the grid opens when today is not in it. */
const MORNING = 8;

export function TimeGrid({ view, cursor, entries, onOpen, onDay, ...actions }: {
  view: 'week' | 'day';
  cursor: Date;
  entries: readonly CalendarEntry[];
  onOpen: (entry: CalendarEntry) => void;
  onDay: (day: Date) => void;
  onCreate?: (at: Date) => void;
  onScheduleTask?: (taskId: string, at: Date) => void;
}) {
  const now = useNow();
  const count = view === 'day' ? 1 : 7;
  const first = view === 'day' ? startOfDay(cursor) : startOfWeek(cursor, { weekStartsOn: 1 });
  const days = Array.from({ length: count }, (_, index) => addDays(first, index));
  const columns = { gridTemplateColumns: `${String(GUTTER)}px repeat(${String(count)}, minmax(0, 1fr))` };
  const bars = layoutSpans(entries.filter(isBar), first, count);
  const minutes = now.getHours() * 60 + now.getMinutes();
  const showsNow = days.some((day) => isSameDay(day, now));

  // Midnight to breakfast is rarely what anyone came to see, so open two hours before now.
  const scroller = useRef<HTMLDivElement>(null);
  const firstKey = dayKey(first);
  useEffect(() => {
    const at = new Date();
    const start = new Date(`${firstKey}T00:00:00`);
    const today = differenceInCalendarDays(at, start);
    const shown = today >= 0 && today < count;
    const el = scroller.current;
    // On a phone a week is wider than the screen, so today comes to the left edge.
    el?.scrollTo({ top: ((shown ? at.getHours() : MORNING) - 2.25) * HOUR, left: shown ? ((el.scrollWidth - GUTTER) / count) * today : 0 });
  }, [firstKey, count]);

  return (
    <div ref={scroller} className="min-h-[480px] grow overflow-auto rounded-sm border border-hair bg-base max-xl:h-[72dvh]" role="region" aria-label={view === 'day' ? 'Day time grid' : 'Week time grid'} tabIndex={0}>
      <div className={count === 7 ? 'min-w-[760px]' : undefined}>
        {/* Solid, not `bg-base`: that is glass in the Mac app, and the hours scroll under this. */}
        <div className={cx('sticky top-0 z-30 bg-(--color-base)', (count > 1 || bars.length > 0) && 'border-b border-hair')}>
          {/* A single day is already the page's title. */}
          {count > 1 && <div className="grid" style={columns}>
            <span className="sticky left-0 z-10 bg-(--color-base)" />
            {days.map((day) => {
              const today = isSameDay(day, now);
              return (
                <button key={dayKey(day)} type="button" onClick={() => { onDay(day); }} aria-label={`Open ${format(day, 'EEEE d MMMM')}`} className="group flex items-center justify-center gap-1.5 py-2">
                  <span className={cx('text-xs', today ? 'text-accent' : 'text-ink-lo')}>{format(day, 'EEE')}</span>
                  <span className={cx('grid size-8 place-items-center rounded-full font-display text-md tabular-nums transition-colors duration-(--duration-micro)', today ? 'bg-accent text-void' : 'text-ink-hi group-hover:bg-raised')}>{format(day, 'd')}</span>
                </button>
              );
            })}
          </div>}
          {bars.length > 0 && <AllDay spans={bars} first={first} count={count} now={now} columns={columns} onOpen={onOpen} />}
        </div>

        <div className="relative grid" style={{ ...columns, height: HOUR * 24, '--hour': `${String(HOUR)}px` } as React.CSSProperties}>
          <div className="sticky left-0 z-20 bg-(--color-base) text-right font-mono text-2xs text-ink-faint">
            {/* The label under the clock would only repeat it. */}
            {HOURS.filter((hour) => !showsNow || Math.abs(hour * 60 - minutes) > 18).map((hour) => (
              <span key={hour} className="absolute right-2 -translate-y-1/2" style={{ top: hour * HOUR }}>{String(hour).padStart(2, '0')}:00</span>
            ))}
            {showsNow && <span className="absolute right-1 z-10 -translate-y-1/2 rounded-full bg-accent px-1.5 leading-[18px] text-void" style={{ top: `${String((minutes / DAY_MINUTES) * 100)}%` }}>{format(now, 'HH:mm')}</span>}
          </div>
          {days.map((day) => (
            <DayColumn key={dayKey(day)} day={day} entries={entriesOnDay(entries, day).filter((entry) => !isBar(entry))} now={now} hour={HOUR} onOpen={onOpen} {...actions} />
          ))}
          {showsNow && count > 1 && <span aria-hidden className="pointer-events-none absolute left-14 right-0 h-px bg-accent/25" style={{ top: `${String((minutes / DAY_MINUTES) * 100)}%` }} />}
        </div>
      </div>
    </div>
  );
}
