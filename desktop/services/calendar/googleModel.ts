import { eventKey, recurrenceRule } from './model.js';
import type { CalendarDraft, CalendarEvent, CalendarMutation, CalendarSource } from '../../../shared/ipc/calendar.js';

export function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function endpointDate(value: unknown, allDay: boolean): { value: string; timeZone: string } {
  const item = object(value);
  return {
    value: allDay ? string(item.date) : string(item.dateTime),
    timeZone: string(item.timeZone),
  };
}

export function googleReminder(value: unknown): number | null | undefined {
  const reminders = object(value);
  if (reminders.useDefault !== false) return undefined;
  const overrides = Array.isArray(reminders.overrides) ? reminders.overrides : [];
  const minutes = object(overrides[0]).minutes;
  return typeof minutes === 'number' ? minutes : null;
}

export function googleEvent(value: unknown, source: CalendarSource): CalendarEvent | null {
  const item = object(value);
  const id = string(item.id);
  if (!id || string(item.status) === 'cancelled') return null;
  const allDay = typeof object(item.start).date === 'string';
  const start = endpointDate(item.start, allDay);
  const end = endpointDate(item.end, allDay);
  if (!start.value || !end.value) return null;
  const recurrence = Array.isArray(item.recurrence) ? item.recurrence.map(string).filter(Boolean) : [];
  return {
    key: eventKey('google', source.id, id),
    id,
    calendarKey: source.key,
    calendarId: source.id,
    provider: 'google',
    calendarName: source.name,
    title: string(item.summary) || '(Untitled event)',
    notes: string(item.description),
    location: string(item.location),
    start: start.value,
    end: end.value,
    timeZone: start.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    allDay,
    recurrenceRule: recurrence.find((rule) => rule.startsWith('RRULE:')) ?? null,
    recurringEventId: string(item.recurringEventId) || null,
    readOnly: source.readOnly || item.locked === true,
    externalUrl: string(item.htmlLink) || null,
    revision: string(item.etag) || string(item.updated),
    ...(() => {
      const reminderMinutes = googleReminder(item.reminders);
      return reminderMinutes === undefined ? {} : { reminderMinutes };
    })(),
  };
}

export function googleEventBody(draft: CalendarDraft): Record<string, unknown> {
  return {
    summary: draft.title,
    description: draft.notes,
    location: draft.location,
    start: draft.allDay
      ? { date: draft.start }
      : { dateTime: draft.start, timeZone: draft.timeZone },
    end: draft.allDay
      ? { date: draft.end }
      : { dateTime: draft.end, timeZone: draft.timeZone },
    ...(draft.recurrence === null ? {} : { recurrence: recurrenceRule(draft.recurrence) }),
    ...(draft.reminderMinutes === undefined ? {} : {
      reminders: {
        useDefault: false,
        overrides: draft.reminderMinutes === null ? [] : [{ method: 'popup', minutes: draft.reminderMinutes }],
      },
    }),
  };
}

/** The day a time falls on in the event's own zone. */
function dayIn(timeZone: string, value: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(new Date(value));
}

/**
 * What an approved edit sends. Only fields the person changed are included, so extra
 * reminders and an existing repeat rule survive an unrelated edit.
 *
 * `parent` is given when the whole series is being edited. The draft describes one
 * occurrence, so its new date must never be written to the series: that would move the
 * start of the series and drop every earlier occurrence. The series keeps its own first
 * day and takes only the change in time and length.
 */
export function googleUpdateBody(
  { draft, event }: Extract<CalendarMutation, { kind: 'update' }>,
  parent: CalendarEvent | null,
): Record<string, unknown> {
  const body = googleEventBody(draft);
  if (draft.reminderMinutes === event.reminderMinutes) delete body.reminders;
  if (draft.keepRecurrence) delete body.recurrence;
  else if (draft.recurrence === null && (event.recurrenceRule !== null || parent)) body.recurrence = [];
  if (!parent) return body;

  if (draft.start === event.start && draft.end === event.end && draft.allDay === event.allDay) {
    delete body.start;
    delete body.end;
    return body;
  }
  const sameDay = draft.allDay
    ? draft.start === event.start
    : dayIn(event.timeZone, draft.start) === dayIn(event.timeZone, event.start);
  if (draft.allDay !== event.allDay || !sameDay) {
    throw new Error('Moving a whole Google series to another day is not supported here. Change the time only, edit this occurrence, or move the series in Google Calendar.');
  }
  const start = Date.parse(parent.start) + (Date.parse(draft.start) - Date.parse(event.start));
  const end = start + (Date.parse(draft.end) - Date.parse(draft.start));
  const write = (at: number): Record<string, string> => draft.allDay
    ? { date: new Date(at).toISOString().slice(0, 10) }
    : { dateTime: new Date(at).toISOString(), timeZone: draft.timeZone };
  return { ...body, start: write(start), end: write(end) };
}
