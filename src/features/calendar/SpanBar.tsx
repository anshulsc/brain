import { addDays } from 'date-fns';
import { EntryButton } from '@/features/calendar/EntryButton';
import type { CalendarEntry } from '@/features/calendar/lib/entries';
import type { Span } from '@/features/calendar/lib/layout';
import { cx } from '@/core/utils/cx';

/** An entry that fills whole days, as one bar. Square ends say it goes on beyond the edge. */
export function SpanBar({ span, first, now, columnOffset, rowOffset, onOpen }: {
  span: Span;
  /** The day in the first column. */
  first: Date;
  now: Date;
  /** Grid lines before the first day and the first lane. */
  columnOffset: number;
  rowOffset: number;
  onOpen: (entry: CalendarEntry) => void;
}) {
  return (
    <EntryButton
      entry={span.entry}
      day={addDays(first, span.from)}
      past={span.entry.end <= now}
      onOpen={onOpen}
      className={cx('relative z-10 mx-0.5 my-px h-[22px] truncate font-medium leading-[22px]', span.before && 'ml-0 rounded-l-none', span.after && 'mr-0 rounded-r-none')}
      style={{ gridColumn: `${String(columnOffset + span.from + 1)} / span ${String(span.to - span.from + 1)}`, gridRow: rowOffset + span.lane + 1 }}
    >
      {span.entry.title}
    </EntryButton>
  );
}
