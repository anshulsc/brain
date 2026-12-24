import { addDays, format, isSameDay, startOfMonth, startOfWeek } from 'date-fns';
import { SpanBar } from '@/features/calendar/SpanBar';
import { isBar, type CalendarEntry } from '@/features/calendar/lib/entries';
import { layoutSpans } from '@/features/calendar/lib/layout';
import { dayKey, MONTH_CELLS } from '@/features/calendar/lib/time';
import { useNow } from '@/hooks/useNow';
import { cx } from '@/core/utils/cx';

export interface CalendarViewProps {
  cursor: Date;
  entries: readonly CalendarEntry[];
  onOpen: (entry: CalendarEntry) => void;
  onDay: (day: Date) => void;
}

/** Rows of entries that fit under the date before the rest becomes "+2 more". */
const LANES = 4;
const DAYS = [0, 1, 2, 3, 4, 5, 6];

export function MonthView({ cursor, entries, onOpen, onDay }: CalendarViewProps) {
  const start = startOfWeek(startOfMonth(cursor), { weekStartsOn: 1 });
  const weeks = Array.from({ length: MONTH_CELLS / 7 }, (_, week) => addDays(start, week * 7))
    // A sixth week that is all next month says nothing about this one.
    .filter((first, week) => week < 4 || first.getMonth() === cursor.getMonth());
  return (
    <div className="flex min-h-[480px] grow flex-col overflow-auto rounded-sm border border-hair bg-base" role="region" aria-label="Month calendar" tabIndex={0}>
      <div className="sticky top-0 z-20 grid min-w-[700px] shrink-0 grid-cols-7 border-b border-hair bg-(--color-base) py-2 text-center text-xs text-ink-lo">
        {DAYS.map((day) => <span key={day}>{format(addDays(start, day), 'EEE')}</span>)}
      </div>
      <div className="grid min-w-[700px] grow auto-rows-fr">
        {weeks.map((first) => <Week key={dayKey(first)} first={first} month={cursor.getMonth()} entries={entries} onOpen={onOpen} onDay={onDay} />)}
      </div>
    </div>
  );
}

function Week({ first, month, entries, onOpen, onDay }: Omit<CalendarViewProps, 'cursor'> & { first: Date; month: number }) {
  const now = useNow();
  const spans = layoutSpans(entries, first, 7);
  return (
    <div className="grid grid-cols-7 border-b border-hair last:border-b-0" style={{ gridTemplateRows: `34px repeat(${String(LANES)}, 24px) minmax(20px, 1fr)` }}>
      {DAYS.map((index) => {
        const day = addDays(first, index);
        const today = isSameDay(day, now);
        const hidden = spans.filter((span) => span.lane >= LANES && span.from <= index && span.to >= index).length;
        return (
          <div key={dayKey(day)} className="contents">
            <div aria-hidden className={cx('border-hair/70', index > 0 && 'border-l', day.getMonth() !== month && 'bg-void/50')} style={{ gridColumn: index + 1, gridRow: '1 / -1' }} />
            <button
              type="button"
              onClick={() => { onDay(day); }}
              aria-label={`Open ${format(day, 'EEEE d MMMM')}`}
              className={cx('z-10 ml-1 mt-1 grid size-7 place-items-center rounded-full text-xs tabular-nums transition-colors duration-(--duration-micro)', today ? 'bg-accent font-medium text-void' : cx('hover:bg-raised', day.getMonth() === month ? 'text-ink-hi' : 'text-ink-faint'))}
              style={{ gridColumn: index + 1, gridRow: 1 }}
            >
              {format(day, 'd')}
            </button>
            {hidden > 0 && <button type="button" onClick={() => { onDay(day); }} className="z-10 self-start px-2 text-left text-2xs leading-5 text-ink-lo hover:text-accent" style={{ gridColumn: index + 1, gridRow: LANES + 2 }}>{hidden} more</button>}
          </div>
        );
      })}
      {spans.filter((span) => span.lane < LANES).map((span) => isBar(span.entry) || span.to > span.from
        ? <SpanBar key={span.entry.key} span={span} first={first} now={now} columnOffset={0} rowOffset={1} onOpen={onOpen} />
        : (
          <button
            key={span.entry.key}
            type="button"
            onClick={() => { onOpen(span.entry); }}
            aria-label={`${span.entry.title}, ${format(span.entry.start, 'd MMMM yyyy, HH:mm')}, ${span.entry.sourceLabel}`}
            className={cx('z-10 mx-0.5 flex h-[22px] items-center gap-1.5 rounded-xs px-1.5 text-left text-xs transition-colors duration-(--duration-micro) hover:bg-raised', span.entry.end <= now ? 'text-ink-lo' : 'text-ink-hi')}
            style={{ gridColumn: span.from + 1, gridRow: span.lane + 2 }}
          >
            <span aria-hidden className={cx('size-2 shrink-0 rounded-full', span.entry.source === 'brain' && 'border-[1.5px] !bg-transparent')} style={{ backgroundColor: span.entry.colorToken, borderColor: span.entry.colorToken }} />
            <span className="min-w-0 grow truncate">{span.entry.title}</span>
            <span className="shrink-0 text-2xs text-ink-faint tabular-nums">{format(span.entry.start, 'HH:mm')}</span>
          </button>
        ))}
    </div>
  );
}
