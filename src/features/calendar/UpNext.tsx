import { format, formatDistanceStrict } from 'date-fns';
import { isBar, type CalendarEntry } from '@/features/calendar/lib/entries';
import { useNow } from '@/hooks/useNow';

/** The next timed thing today, or the one going on. Nothing is shown once the day is done. */
export function UpNext({ entries, onOpen }: { entries: readonly CalendarEntry[]; onOpen: (entry: CalendarEntry) => void }) {
  const now = useNow();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const next = entries
    .filter((entry) => !isBar(entry) && entry.end > now && entry.start < midnight)
    .sort((a, b) => a.start.getTime() - b.start.getTime())[0];
  if (!next) return null;
  const running = next.start <= now;
  return (
    <button type="button" onClick={() => { onOpen(next); }} className="press flex w-full flex-col rounded-sm border border-hair bg-raised/60 px-4 py-3 text-left hover:border-soft">
      <span className="text-2xs text-accent">{running ? `Now, until ${format(next.end, 'HH:mm')}` : `In ${formatDistanceStrict(next.start, now, { roundingMethod: 'ceil' })}`}</span>
      <span className="mt-1 line-clamp-2 font-display text-md leading-snug text-ink-hi">{next.title}</span>
      <span className="mt-1 flex items-center gap-1.5 text-2xs text-ink-lo"><span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: next.colorToken }} />{next.sourceLabel}</span>
    </button>
  );
}
