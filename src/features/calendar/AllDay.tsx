import { useState, type CSSProperties } from 'react';
import { addDays, format } from 'date-fns';
import { SpanBar } from '@/features/calendar/SpanBar';
import type { CalendarEntry } from '@/features/calendar/lib/entries';
import type { Span } from '@/features/calendar/lib/layout';

/** Rows shown before the rest folds away. A lone extra row is shown: "1 more" would take as much room. */
const ROWS = 3;

/** What lasts whole days, above the hours. */
export function AllDay({ spans, first, count, now, columns, onOpen }: {
  spans: readonly Span[];
  first: Date;
  count: number;
  now: Date;
  /** The same grid columns as the hours below, labels first. */
  columns: CSSProperties;
  onOpen: (entry: CalendarEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const lanes = Math.max(...spans.map((span) => span.lane)) + 1;
  const folds = lanes > ROWS + 1;
  const rows = folds && !open ? ROWS : lanes;
  return (
    <div className="grid max-h-[40vh] overflow-y-auto py-1.5" style={columns}>
      <span className="sticky left-0 z-20 bg-(--color-base) pr-2 text-right text-2xs leading-6 text-ink-faint" style={{ gridRow: 1, gridColumn: 1 }}>All day</span>
      {spans.filter((span) => span.lane < rows).map((span) => <SpanBar key={span.entry.key} span={span} first={first} now={now} columnOffset={1} rowOffset={0} onOpen={onOpen} />)}
      {folds && (open
        ? <button type="button" onClick={() => { setOpen(false); }} className="px-2 text-left text-2xs leading-6 text-ink-lo hover:text-accent" style={{ gridRow: rows + 1, gridColumn: `2 / span ${String(count)}` }}>Show less</button>
        : Array.from({ length: count }, (_, index) => {
            const hidden = spans.filter((span) => span.lane >= rows && span.from <= index && span.to >= index).length;
            return hidden > 0 && (
              <button key={index} type="button" aria-expanded={false} aria-label={`Show ${String(hidden)} more all-day items on ${format(addDays(first, index), 'EEEE')}`} onClick={() => { setOpen(true); }} className="px-2 text-left text-2xs leading-6 text-ink-lo hover:text-accent" style={{ gridRow: rows + 1, gridColumn: index + 2 }}>{hidden} more</button>
            );
          }))}
    </div>
  );
}
