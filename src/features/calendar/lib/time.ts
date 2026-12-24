import { addDays, addMonths, format, formatISO, startOfDay, startOfMonth, startOfWeek } from 'date-fns';
import type { CalendarDraft, CalendarEvent, CalendarRecurrence } from '@/core/desktop/calendarBridge';

/** Six weeks: every month fits, and every cell that is drawn is also read. */
export const MONTH_CELLS = 42;

export type CalendarView = 'week' | 'day' | 'month' | 'agenda';

export const eventDate = (event: Pick<CalendarEvent, 'start' | 'allDay'>): Date =>
  new Date(event.allDay ? `${event.start}T00:00:00` : event.start);

export const eventEndDate = (event: Pick<CalendarEvent, 'end' | 'allDay'>): Date =>
  new Date(event.allDay ? `${event.end}T00:00:00` : event.end);

export const dayKey = (date: Date): string => format(date, 'yyyy-MM-dd');

export function rangeFor(date: Date, view: CalendarView): { start: string; end: string } {
  const start = view === 'week'
    ? startOfWeek(date, { weekStartsOn: 1 })
    : view === 'month'
      ? startOfWeek(startOfMonth(date), { weekStartsOn: 1 })
      : startOfDay(date);
  const end = view === 'week'
    ? addDays(start, 7)
    : view === 'month'
      ? addDays(start, MONTH_CELLS)
      : view === 'agenda'
        ? addMonths(start, 3)
        : addDays(start, 1);
  return { start: formatISO(start), end: formatISO(end) };
}

export function shiftCursor(date: Date, view: CalendarView, direction: -1 | 1): Date {
  if (view === 'month') return addMonths(date, direction);
  if (view === 'agenda') return addMonths(date, direction * 3);
  return addDays(date, view === 'week' ? direction * 7 : direction);
}

export function rangeTitle(date: Date, view: CalendarView): string {
  if (view === 'day') return format(date, 'EEEE d MMMM yyyy');
  if (view === 'month') return format(date, 'MMMM yyyy');
  const start = view === 'agenda' ? date : startOfWeek(date, { weekStartsOn: 1 });
  const end = view === 'agenda' ? addMonths(date, 3) : addDays(start, 6);
  const month = start.getMonth() === end.getMonth() ? '' : ' MMMM';
  return `${format(start, start.getFullYear() === end.getFullYear() ? `d${month}` : 'd MMMM yyyy')} – ${format(end, 'd MMMM yyyy')}`;
}

export function newEventDraft(calendarId: string, provider: CalendarDraft['provider'], start: Date): CalendarDraft {
  return {
    provider,
    calendarId,
    title: '',
    notes: '',
    location: '',
    start: formatISO(start),
    end: formatISO(new Date(start.getTime() + 60 * 60 * 1000)),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    allDay: false,
    recurrence: null,
    keepRecurrence: false,
  };
}

function frequency(rule: string | null): CalendarRecurrence | null {
  if (!rule) return null;
  if (/INTERVAL=(?!1(?:;|$))\d+/.test(rule)) return null;
  const match = /FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/.exec(rule)?.[1];
  return match ? match.toLowerCase() as CalendarRecurrence : null;
}

export function draftFromEvent(event: CalendarEvent): CalendarDraft {
  return {
    provider: event.provider,
    calendarId: event.calendarId,
    title: event.title,
    notes: event.notes,
    location: event.location,
    start: event.start,
    end: event.end,
    timeZone: event.timeZone,
    allDay: event.allDay,
    recurrence: frequency(event.recurrenceRule),
    // A Google occurrence belongs to a series but does not carry the rule itself.
    keepRecurrence: event.recurrenceRule !== null || event.recurringEventId !== null,
    ...(event.reminderMinutes === undefined ? {} : { reminderMinutes: event.reminderMinutes }),
  };
}

/** `end` is the day after the last one. People are shown, and pick, the last day itself. */
export const lastDay = (end: string): string => dayKey(addDays(new Date(`${end}T12:00:00`), -1));
export const dayAfter = (last: string): string => dayKey(addDays(new Date(`${last}T12:00:00`), 1));

/** One sentence for when something happens, shared by the event and its review card. */
export function whenLabel({ start, end, allDay, timeZone }: Pick<CalendarEvent, 'start' | 'end' | 'allDay' | 'timeZone'>): string {
  const day = 'EEE d MMM yyyy';
  if (allDay) {
    const first = format(new Date(`${start}T12:00:00`), day);
    const last = format(new Date(`${lastDay(end)}T12:00:00`), day);
    return `${first === last ? first : `${first} – ${last}`} · All day`;
  }
  const from = new Date(start);
  const to = new Date(end);
  return `${format(from, `${day}, HH:mm`)} – ${format(to, dayKey(from) === dayKey(to) ? 'HH:mm' : `${day}, HH:mm`)} · ${timeZone}`;
}
