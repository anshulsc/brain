import type {
  CalendarDraft,
  CalendarEvent,
  CalendarMutation,
  CalendarProvider,
  CalendarRecurrence,
  CalendarWriteScope,
} from '../../../shared/ipc/calendar.js';

const PROVIDERS: readonly CalendarProvider[] = ['google', 'apple'];
const RECURRENCES: readonly CalendarRecurrence[] = ['daily', 'weekly', 'monthly', 'yearly'];
const SCOPES: readonly CalendarWriteScope[] = ['this', 'future', 'series'];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid calendar data.');
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string, limit = 20_000): string {
  if (typeof value !== 'string' || value.length > limit) throw new Error(`Invalid calendar ${name}.`);
  return value;
}

function required(value: unknown, name: string, limit = 500): string {
  const result = text(value, name, limit).trim();
  if (!result) throw new Error(`Calendar ${name} is required.`);
  return result;
}

function provider(value: unknown): CalendarProvider {
  if (!PROVIDERS.some((item) => item === value)) throw new Error('Unknown calendar provider.');
  return value as CalendarProvider;
}

export function calendarKey(providerName: CalendarProvider, id: string): string {
  return `${providerName}:${encodeURIComponent(id)}`;
}

export function eventKey(providerName: CalendarProvider, calendarId: string, eventId: string): string {
  return `${calendarKey(providerName, calendarId)}:${encodeURIComponent(eventId)}`;
}

export function isCalendarDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isCalendarDateTime(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(new Date(value).getTime());
}

/** The one written form of a time: whole seconds, offset kept. The Swift helper reads no other. */
function timed(value: string): string {
  return value.replace(/T(\d{2}:\d{2})(:\d{2})?(?:\.\d+)?(?=Z|[+-])/, (_, clock: string, seconds: string | undefined) => `T${clock}${seconds ?? ':00'}`);
}

/** The instant a stored start or end names. All-day dates begin at local midnight. */
export function calendarInstant(value: string, allDay: boolean): number {
  return allDay ? new Date(`${value}T00:00:00`).getTime() : Date.parse(value);
}

export function validateRange(value: unknown): { start: string; end: string } {
  const item = record(value);
  const start = text(item.start, 'range start', 40);
  const end = text(item.end, 'range end', 40);
  if (!isCalendarDateTime(start) || !isCalendarDateTime(end) || Date.parse(start) >= Date.parse(end)) {
    throw new Error('Calendar range must contain ordered ISO timestamps.');
  }
  if (Date.parse(end) - Date.parse(start) > 400 * 24 * 60 * 60 * 1000) {
    throw new Error('Calendar range cannot exceed 400 days.');
  }
  return { start: timed(start), end: timed(end) };
}

export function validateDraft(value: unknown): CalendarDraft {
  const item = record(value);
  const allDay = item.allDay;
  if (typeof allDay !== 'boolean') throw new Error('Calendar all-day must be a boolean.');
  const start = required(item.start, 'start', 40);
  const end = required(item.end, 'end', 40);
  const validDates = allDay
    ? isCalendarDay(start) && isCalendarDay(end) && start < end
    : isCalendarDateTime(start) && isCalendarDateTime(end) && Date.parse(start) < Date.parse(end);
  if (!validDates) throw new Error('Calendar start and end are invalid or not ordered.');
  const timeZone = required(item.timeZone, 'time zone', 100);
  try {
    new Intl.DateTimeFormat('en', { timeZone }).format();
  } catch {
    throw new Error('Calendar time zone must be an IANA time zone.');
  }
  const recurrence = item.recurrence;
  if (recurrence !== null && !RECURRENCES.some((item) => item === recurrence)) {
    throw new Error('Unknown calendar recurrence.');
  }
  return {
    provider: provider(item.provider),
    calendarId: required(item.calendarId, 'calendar id', 1000),
    title: required(item.title, 'title', 1000),
    notes: text(item.notes, 'notes'),
    location: text(item.location, 'location', 2000),
    start: allDay ? start : timed(start),
    end: allDay ? end : timed(end),
    timeZone,
    allDay,
    recurrence: recurrence as CalendarRecurrence | null,
    keepRecurrence: item.keepRecurrence === true,
    ...(item.reminderMinutes === undefined ? {} : { reminderMinutes: item.reminderMinutes === null ? null : reminder(item.reminderMinutes) }),
  };
}

// Google stops at four weeks and says so itself; Apple events carry longer ones.
const MAX_REMINDER_MINUTES = 366 * 24 * 60;

function reminder(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_REMINDER_MINUTES) throw new Error('Calendar reminder must be whole minutes, up to a year.');
  return value;
}

export function validateEvent(value: unknown): CalendarEvent {
  const item = record(value);
  const providerName = provider(item.provider);
  const recurringEventId = item.recurringEventId;
  const recurrenceRule = item.recurrenceRule;
  const externalUrl = item.externalUrl;
  return {
    key: required(item.key, 'event key', 2200),
    id: required(item.id, 'event id', 1000),
    calendarKey: required(item.calendarKey, 'calendar key', 1200),
    calendarId: required(item.calendarId, 'calendar id', 1000),
    provider: providerName,
    calendarName: required(item.calendarName, 'calendar name', 1000),
    title: text(item.title, 'title', 1000),
    notes: text(item.notes, 'notes'),
    location: text(item.location, 'location', 2000),
    start: required(item.start, 'start', 40),
    end: required(item.end, 'end', 40),
    timeZone: required(item.timeZone, 'time zone', 100),
    allDay: item.allDay === true,
    recurrenceRule: recurrenceRule === null ? null : text(recurrenceRule, 'recurrence', 2000),
    recurringEventId: recurringEventId === null ? null : text(recurringEventId, 'recurring id', 1000),
    readOnly: item.readOnly === true,
    externalUrl: externalUrl === null ? null : text(externalUrl, 'external URL', 3000),
    revision: required(item.revision, 'revision', 2000),
    ...(item.reminderMinutes === undefined ? {} : { reminderMinutes: item.reminderMinutes === null ? null : reminder(item.reminderMinutes) }),
  };
}

function scope(value: unknown): CalendarWriteScope {
  if (!SCOPES.some((item) => item === value)) throw new Error('Unknown recurring-event scope.');
  return value as CalendarWriteScope;
}

export function validateMutation(value: unknown): CalendarMutation {
  const item = record(value);
  if (item.kind === 'create') return { kind: 'create', draft: validateDraft(item.draft) };
  if (item.kind === 'update') {
    return { kind: 'update', event: validateEvent(item.event), draft: validateDraft(item.draft), scope: scope(item.scope) };
  }
  if (item.kind === 'delete') {
    return { kind: 'delete', event: validateEvent(item.event), scope: scope(item.scope) };
  }
  throw new Error('Unknown calendar mutation.');
}

export function recurrenceRule(recurrence: CalendarRecurrence | null): string[] | undefined {
  return recurrence === null ? undefined : [`RRULE:FREQ=${recurrence.toUpperCase()}`];
}

export function calendarError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Provider colours reach CSS, so only a plain hex value passes. */
export function hexColor(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}
