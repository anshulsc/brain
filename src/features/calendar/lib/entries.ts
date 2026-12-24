import { addDays, format, formatISO, startOfDay } from 'date-fns';
import type { CalendarDraft, CalendarEvent, CalendarSource } from '@/core/desktop/calendarBridge';
import type { BrainCalendarItem } from '@/core/domain/calendarOverlay';
import { dayKey, eventDate, eventEndDate } from '@/features/calendar/lib/time';
import type { BrainNode } from '@/types/node';

interface CalendarEntryBase {
  key: string;
  title: string;
  date: string;
  start: Date;
  end: Date;
  allDay: boolean;
  colorToken: string;
  sourceLabel: string;
}

export interface NativeCalendarEntry extends CalendarEntryBase {
  source: 'native';
  event: CalendarEvent;
}

export interface BrainCalendarEntry extends CalendarEntryBase {
  source: 'brain';
  item: BrainCalendarItem;
}

export type CalendarEntry = NativeCalendarEntry | BrainCalendarEntry;

export const BRAIN_TASK_DRAG = 'application/x-brain-task';

const BRAIN_NODE_LINK = /brain:\/\/node\/([A-Za-z0-9_-]{1,128})/;

export function linkedBrainNodeId(event: CalendarEvent): string | null {
  return BRAIN_NODE_LINK.exec(event.notes)?.[1] ?? null;
}

function brainStart(item: BrainCalendarItem): Date {
  return new Date(item.allDay ? `${item.date}T00:00:00` : item.startIso);
}

function brainEnd(item: BrainCalendarItem): Date {
  if (item.allDay) return startOfDay(addDays(new Date(`${item.date}T12:00:00`), 1));
  return new Date(item.endIso);
}

export function calendarEntries(
  events: readonly CalendarEvent[],
  items: readonly BrainCalendarItem[],
  calendars: readonly CalendarSource[] = [],
): CalendarEntry[] {
  const colors = new Map(calendars.map((calendar) => [calendar.key, calendar.color]));
  const linkedTasks = new Set(
    events.flatMap((event) => {
      const nodeId = linkedBrainNodeId(event);
      return event.allDay || !nodeId ? [] : [`${nodeId}:${dayKey(eventDate(event))}`];
    }),
  );
  const native: NativeCalendarEntry[] = events.map((event) => ({
    key: `native:${event.key}`,
    source: 'native',
    event,
    title: event.title,
    date: dayKey(eventDate(event)),
    start: eventDate(event),
    end: eventEndDate(event),
    allDay: event.allDay,
    colorToken: colors.get(event.calendarKey) ?? 'var(--color-ink-faint)',
    sourceLabel: `${event.calendarName} · ${event.provider === 'google' ? 'Google' : 'Apple'}`,
  }));
  const brain: BrainCalendarEntry[] = items
    .filter((item) => item.kind !== 'task' || !item.nodeId || !linkedTasks.has(`${item.nodeId}:${item.date}`))
    .map((item) => ({
      key: item.id,
      source: 'brain',
      item,
      title: item.title,
      date: item.date,
      start: brainStart(item),
      end: brainEnd(item),
      allDay: item.allDay,
      colorToken: item.colorToken,
      sourceLabel: item.kind === 'ritual'
        ? item.slot ?? 'Weekly ritual'
        : item.kind === 'session'
          ? 'Focus session'
          : item.kind === 'milestone'
            ? 'Project target'
            : item.kind === 'deadline'
              ? 'Application deadline'
              : 'Brain task',
    }));
  return [...native, ...brain].sort((a, b) =>
    a.date.localeCompare(b.date) ||
    Number(b.allDay) - Number(a.allDay) ||
    a.start.getTime() - b.start.getTime() ||
    a.title.localeCompare(b.title),
  );
}

export function entriesOnDay(entries: readonly CalendarEntry[], day: Date): CalendarEntry[] {
  const start = startOfDay(day).getTime();
  const end = startOfDay(addDays(day, 1)).getTime();
  return entries
    // An entry with no length still belongs to the moment it names, midnight included.
    .filter((entry) => entry.start.getTime() < end && (entry.end.getTime() > start || entry.start.getTime() >= start))
    // Whole days first, even beside something still running from the night before.
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.getTime() - b.start.getTime() || a.title.localeCompare(b.title));
}

/** A block of the weekly plan. It repeats every week, so it is the ground events stand on. */
export const isPlan = (entry: CalendarEntry): boolean =>
  entry.source === 'brain' && entry.item.kind === 'ritual';

/** Drawn as a bar across days instead of a block in one of them. */
export const isBar = (entry: CalendarEntry): boolean =>
  entry.allDay || entry.end.getTime() - entry.start.getTime() >= 86_400_000;

/** With a day, the part that falls on it: a night train reads "until 06:10" the next morning. */
export function entryTime(entry: CalendarEntry, day?: Date): string {
  if (entry.allDay) return 'All day';
  if (day) {
    const before = entry.start < startOfDay(day);
    const after = entry.end > startOfDay(addDays(day, 1));
    if (before) return after ? 'All day' : `until ${format(entry.end, 'HH:mm')}`;
    if (after) return `from ${format(entry.start, 'HH:mm')}`;
  }
  if (entry.start.getTime() === entry.end.getTime()) return format(entry.start, 'HH:mm');
  return `${format(entry.start, 'HH:mm')}–${format(entry.end, 'HH:mm')}`;
}

export function taskEventDraft(
  task: BrainNode,
  calendar: CalendarSource,
  at: Date,
): CalendarDraft {
  const start = new Date(at);
  start.setSeconds(0, 0);
  const estimate = task.fields.estimateMin;
  const duration = typeof estimate === 'number' && Number.isFinite(estimate)
    ? Math.min(480, Math.max(15, Math.round(estimate / 15) * 15))
    : 60;
  const notes = [task.summary?.trim(), `brain://node/${task.id}`].filter((part) => Boolean(part)).join('\n\n');
  return {
    provider: calendar.provider,
    calendarId: calendar.id,
    title: task.title,
    notes,
    location: '',
    start: formatISO(start),
    end: formatISO(new Date(start.getTime() + duration * 60_000)),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    allDay: false,
    recurrence: null,
    keepRecurrence: false,
  };
}
