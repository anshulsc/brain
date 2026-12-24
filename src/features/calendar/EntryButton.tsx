import type { CSSProperties, ReactNode } from 'react';
import { format } from 'date-fns';
import { entryTime, type CalendarEntry } from '@/features/calendar/lib/entries';
import { cx } from '@/core/utils/cx';

/** One entry, filled with its calendar's colour. Callers place it and choose what fits inside. */
export function EntryButton({ entry, day, past, onOpen, className, style, children }: {
  entry: CalendarEntry;
  /** The day it is drawn on, for entries that cross midnight. */
  day: Date;
  past: boolean;
  onOpen: (entry: CalendarEntry) => void;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={() => { onOpen(entry); }}
      title={`${entry.title}, ${entryTime(entry, day)}, ${entry.sourceLabel}`}
      aria-label={`${entry.title}, ${format(day, 'd MMMM yyyy')} ${entryTime(entry, day)}, ${entry.sourceLabel}`}
      className={cx('entry overflow-hidden rounded-xs pl-3 pr-1.5 text-left text-xs', entry.source === 'brain' && 'entry-plan', past && 'entry-past', className)}
      style={{ ...style, '--entry': entry.colorToken } as CSSProperties}
    >
      {children}
    </button>
  );
}
