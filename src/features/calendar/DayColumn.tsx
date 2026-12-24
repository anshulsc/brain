import { useState, type CSSProperties, type DragEvent, type MouseEvent } from 'react';
import { format, isSameDay } from 'date-fns';
import { EntryButton } from '@/features/calendar/EntryButton';
import { BRAIN_TASK_DRAG, entryTime, isPlan, type CalendarEntry } from '@/features/calendar/lib/entries';
import { DAY_MINUTES, firstGap, layoutDay, type PlacedEntry } from '@/features/calendar/lib/layout';
import { cx } from '@/core/utils/cx';

const HALF_HOUR = 30;
const LINE_PX = 17;

const percent = (part: number, whole: number): string => `${String((part / whole) * 100)}%`;

function slotAt(event: MouseEvent<HTMLElement> | DragEvent<HTMLElement>): number {
  const box = event.currentTarget.getBoundingClientRect();
  const minutes = ((event.clientY - box.top) / box.height) * DAY_MINUTES;
  return Math.min(DAY_MINUTES - HALF_HOUR, Math.max(0, Math.floor(minutes / HALF_HOUR) * HALF_HOUR));
}

function at(day: Date, minutes: number): Date {
  const time = new Date(day);
  time.setHours(0, minutes, 0, 0);
  return time;
}

export function DayColumn({ day, entries, now, hour, onOpen, onCreate, onScheduleTask }: {
  day: Date;
  entries: readonly CalendarEntry[];
  now: Date;
  /** Height of an hour, in pixels. */
  hour: number;
  onOpen: (entry: CalendarEntry) => void;
  onCreate?: (at: Date) => void;
  onScheduleTask?: (taskId: string, at: Date) => void;
}) {
  // The half hour under the pointer, or under a task being dragged.
  const [slot, setSlot] = useState<number | null>(null);
  const bare = (event: MouseEvent<HTMLElement>): boolean => event.target === event.currentTarget;
  const blocks = layoutDay(entries.filter((entry) => !isPlan(entry)), day);

  return (
    <div
      className={cx('hours relative border-l border-hair/70', slot !== null && 'cursor-pointer')}
      onMouseMove={(event) => { setSlot(onCreate && bare(event) ? slotAt(event) : null); }}
      onMouseLeave={() => { setSlot(null); }}
      onClick={(event) => { if (bare(event)) onCreate?.(at(day, slotAt(event))); }}
      onDragOver={(event) => {
        if (!onScheduleTask || !event.dataTransfer.types.includes(BRAIN_TASK_DRAG)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setSlot(slotAt(event));
      }}
      onDragLeave={() => { setSlot(null); }}
      onDrop={(event) => {
        const taskId = event.dataTransfer.getData(BRAIN_TASK_DRAG);
        setSlot(null);
        if (!onScheduleTask || !taskId) return;
        event.preventDefault();
        onScheduleTask(taskId, at(day, slotAt(event)));
      }}
    >
      {layoutDay(entries.filter(isPlan), day).map((placed) => <PlanBand key={placed.entry.key} placed={placed} nameAt={firstGap(placed, blocks)} day={day} onOpen={onOpen} />)}
      {slot !== null && (
        <span aria-hidden className="pointer-events-none absolute inset-x-0.5 rounded-xs border border-dashed border-accent/60 bg-accent-soft/40 px-2 text-2xs leading-5 text-accent" style={{ top: percent(slot, DAY_MINUTES), height: percent(HALF_HOUR * 2, DAY_MINUTES) }}>
          {format(at(day, slot), 'HH:mm')}
        </span>
      )}
      {isSameDay(day, now) && (
        <span aria-hidden className="pointer-events-none absolute inset-x-0 z-[5] h-0.5 -translate-y-1/2 rounded-full bg-accent" style={{ top: percent(now.getHours() * 60 + now.getMinutes(), DAY_MINUTES) }} />
      )}
      {blocks.map((placed) => (
        <Block key={placed.entry.key} placed={placed} day={day} now={now} hour={hour} onOpen={onOpen} />
      ))}
    </div>
  );
}

/** Part of the weekly plan: ground for the events to stand on. Only its name takes a click. */
function PlanBand({ placed: { entry, top, height, column, columns }, nameAt, day, onOpen }: {
  placed: PlacedEntry;
  /** Minute of the day the name stands at, clear of events. */
  nameAt: number | null;
  day: Date;
  onOpen: (entry: CalendarEntry) => void;
}) {
  return (
    <div
      className="plan pointer-events-none absolute"
      style={{ '--entry': entry.colorToken, top: percent(top, DAY_MINUTES), height: percent(height, DAY_MINUTES), left: percent(column, columns), width: percent(1, columns) } as CSSProperties}
    >
      {nameAt !== null && <button type="button" style={{ top: percent(nameAt - top, height) }} onClick={() => { onOpen(entry); }} aria-label={`Weekly plan: ${entry.title}, ${format(day, 'EEEE')} ${entryTime(entry, day)}`} className="pointer-events-auto absolute left-0 flex max-w-full items-center gap-1.5 px-2 py-1 text-left text-2xs leading-4 text-ink-faint transition-colors duration-(--duration-micro) hover:text-ink-hi">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-(--entry) opacity-70" />
        <span className="truncate">{entry.title}</span>
      </button>}
    </div>
  );
}

function Block({ placed: { entry, top, height, column, columns }, day, now, hour, onOpen }: {
  placed: PlacedEntry;
  day: Date;
  now: Date;
  hour: number;
  onOpen: (entry: CalendarEntry) => void;
}) {
  // Whole lines only: half a line of text at the bottom edge looks like a mistake.
  const lines = Math.max(1, Math.floor(((height / 60) * hour - 8) / LINE_PX));
  const place = entry.source === 'native' && lines > 3 ? entry.event.location : '';
  const titleLines = lines === 1 ? 1 : Math.min(3, lines - (place ? 2 : 1));
  return (
    <EntryButton
      entry={entry}
      day={day}
      past={entry.end <= now}
      onOpen={onOpen}
      className={cx('absolute z-10 flex flex-col items-start leading-[17px]', lines === 1 ? 'justify-center' : 'pt-1')}
      style={{
        top: `calc(${percent(top, DAY_MINUTES)} + 1px)`,
        height: `calc(${percent(height, DAY_MINUTES)} - 2px)`,
        left: `calc(${percent(column, columns)} + 2px)`,
        width: `calc(${percent(1, columns)} - 4px)`,
      }}
    >
      <span className="w-full shrink-0 overflow-hidden break-words font-medium hyphens-auto [-webkit-box-orient:vertical] [display:-webkit-box]" style={{ WebkitLineClamp: titleLines }}>{entry.title}</span>
      {lines > 1 && <span className="w-full shrink-0 truncate text-2xs leading-[17px] text-ink-lo tabular-nums">{entryTime(entry, day)}</span>}
      {place && <span className="w-full shrink-0 truncate text-2xs leading-[17px] text-ink-lo">{place}</span>}
    </EntryButton>
  );
}
