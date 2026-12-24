import { addDays, format } from 'date-fns';
import { Empty } from '@/components/ui/Feedback';
import { entriesOnDay, entryTime, type CalendarEntry } from '@/features/calendar/lib/entries';
import type { CalendarViewProps } from '@/features/calendar/MonthView';
import { dayKey, rangeFor } from '@/features/calendar/lib/time';
import { useNow } from '@/hooks/useNow';
import { cx } from '@/core/utils/cx';

export function AgendaView({ cursor, entries, onOpen, onDay }: CalendarViewProps) {
  const now = useNow();
  // Walking the days shown, not the entries: a trip already under way starts at the first day here.
  const range = rangeFor(cursor, 'agenda');
  const end = new Date(range.end);
  const days: { day: Date; list: CalendarEntry[] }[] = [];
  for (let day = new Date(range.start); day < end; day = addDays(day, 1)) {
    const list = entriesOnDay(entries, day);
    if (list.length > 0) days.push({ day, list });
  }
  if (days.length === 0) return <Empty title="Nothing in the next three months." />;
  return (
    <div className="min-h-[480px] grow overflow-y-auto" role="region" aria-label="Calendar agenda" tabIndex={0}>
      {days.map(({ day, list }) => {
        const today = dayKey(day) === dayKey(now);
        return (
          <section key={dayKey(day)} className="grid border-t border-hair py-3 first:border-t-0 md:grid-cols-[132px_minmax(0,1fr)]">
            <header className="self-start md:sticky md:top-0">
              <button type="button" onClick={() => { onDay(day); }} aria-label={`Open ${format(day, 'EEEE d MMMM')}`} className="flex items-center gap-2.5 text-left">
                <span className={cx('grid size-11 place-items-center rounded-full font-display text-lg tabular-nums', today ? 'bg-accent text-void' : 'text-ink-hi')}>{format(day, 'd')}</span>
                <span className="text-xs leading-tight text-ink-lo">{today ? 'Today' : format(day, 'EEEE')}<span className="block text-2xs text-ink-faint">{format(day, 'MMMM')}</span></span>
              </button>
            </header>
            <ul className="flex flex-col">
              {list.map((entry) => {
                const place = entry.source === 'native' ? entry.event.location : '';
                return (
                  <li key={entry.key}>
                    <button type="button" onClick={() => { onOpen(entry); }} className={cx('grid w-full items-center gap-x-4 rounded-xs px-3 py-2 text-left transition-colors duration-(--duration-micro) hover:bg-raised sm:grid-cols-[96px_minmax(0,1fr)_auto]', entry.end <= now && 'opacity-70')}>
                      <span className="text-xs text-ink-lo tabular-nums">{entryTime(entry, day)}</span>
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span aria-hidden className="h-4 w-1 shrink-0 rounded-full" style={{ backgroundColor: entry.colorToken }} />
                        <span className="truncate text-sm text-ink-hi">{entry.title}{place && <span className="text-ink-faint">, {place}</span>}</span>
                      </span>
                      <span className="text-2xs text-ink-faint">{entry.sourceLabel}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
