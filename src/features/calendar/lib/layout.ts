import { differenceInCalendarDays, startOfDay } from 'date-fns';
import { isBar, type CalendarEntry } from './entries';

export const DAY_MINUTES = 24 * 60;
/** The shortest block that still shows its title, in minutes of grid height. Half an hour is
 *  the commonest length, so anything more would push the next event aside. */
export const MIN_BLOCK_MINUTES = 30;

export interface PlacedEntry {
  entry: CalendarEntry;
  /** Minutes on the clock face, so blocks stay beside their hour when the clocks change. */
  top: number;
  height: number;
  column: number;
  columns: number;
}

function clockMinutes(at: Date): number {
  return at.getHours() * 60 + at.getMinutes();
}

/** Places a day's timed entries. Entries that overlap share the width instead of covering each other. */
export function layoutDay(entries: readonly CalendarEntry[], day: Date): PlacedEntry[] {
  const from = startOfDay(day);
  const next = new Date(from);
  next.setDate(next.getDate() + 1);

  const blocks = entries
    .map((entry) => {
      const top = Math.min(entry.start <= from ? 0 : clockMinutes(entry.start), DAY_MINUTES - MIN_BLOCK_MINUTES);
      const end = entry.end >= next ? DAY_MINUTES : clockMinutes(entry.end);
      return { entry, top, height: Math.max(end - top, MIN_BLOCK_MINUTES), column: 0, columns: 1 };
    })
    .sort((a, b) => a.top - b.top || b.height - a.height);

  let group: PlacedEntry[] = [];
  let groupEnd = 0;
  const close = (): void => {
    const columns = Math.max(0, ...group.map((block) => block.column)) + 1;
    for (const block of group) block.columns = columns;
    group = [];
  };
  for (const block of blocks) {
    if (block.top >= groupEnd) close();
    const taken = new Set(group.filter((other) => other.top + other.height > block.top).map((other) => other.column));
    while (taken.has(block.column)) block.column += 1;
    group.push(block);
    groupEnd = Math.max(groupEnd, block.top + block.height);
  }
  close();
  return blocks;
}

/** Where in a plan block its name can stand clear of the day's events, or null if they fill it.
 *  On the half hour, so the line of an hour never runs through it. */
export function firstGap({ top, height }: PlacedEntry, blocks: readonly PlacedEntry[]): number | null {
  let at = top;
  for (const block of blocks) {
    if (block.top >= at + MIN_BLOCK_MINUTES) break;
    at = Math.max(at, Math.ceil((block.top + block.height) / MIN_BLOCK_MINUTES) * MIN_BLOCK_MINUTES);
  }
  return at + MIN_BLOCK_MINUTES <= top + height ? at : null;
}

export interface Span {
  entry: CalendarEntry;
  /** First and last column covered, both counted from 0. */
  from: number;
  to: number;
  lane: number;
  /** It began before the first day shown, or goes on after the last. */
  before: boolean;
  after: boolean;
}

/** Stacks entries across `count` days from `first`, so a trip is one bar instead of a card a day. */
export function layoutSpans(entries: readonly CalendarEntry[], first: Date, count: number): Span[] {
  const spans = entries.flatMap((entry): Span[] => {
    const start = differenceInCalendarDays(entry.start, first);
    // The end is exclusive, so midnight belongs to the day before it.
    const end = Math.max(start, differenceInCalendarDays(new Date(entry.end.getTime() - 1), first));
    if (end < 0 || start >= count) return [];
    return [{ entry, from: Math.max(0, start), to: Math.min(count - 1, end), lane: 0, before: start < 0, after: end >= count }];
  });
  spans.sort((a, b) =>
    a.from - b.from ||
    Number(isBar(b.entry)) - Number(isBar(a.entry)) ||
    // Holidays and trips before Brain's own plans.
    Number(b.entry.source === 'native') - Number(a.entry.source === 'native') ||
    (b.to - b.from) - (a.to - a.from) ||
    a.entry.start.getTime() - b.entry.start.getTime() ||
    a.entry.title.localeCompare(b.entry.title));
  const free: number[] = [];
  for (const span of spans) {
    while ((free[span.lane] ?? 0) > span.from) span.lane += 1;
    free[span.lane] = span.to + 1;
  }
  return spans;
}
