import type { CalendarDraft, CalendarEvent, CalendarMutation } from '@/core/desktop/calendarBridge';
import { draftFromEvent, whenLabel } from './time';

export interface CalendarCard {
  verb: string;
  title: string;
  rows: [string, string][];
}

function changed(before: string, after: string): string {
  return before === after ? after : `${before} → ${after}`;
}

function reminderLabel(value: number | null | undefined): string {
  return value === undefined ? 'Provider default' : value === null ? 'No reminder' : value === 0 ? 'At start' : `${String(value)} minutes before`;
}

export function draftRows(draft: CalendarDraft, previous?: CalendarEvent): [string, string][] {
  const old = previous ? draftFromEvent(previous) : null;
  return [
    ['when', changed(old ? whenLabel(old) : 'New event', whenLabel(draft))],
    ...(old?.location !== draft.location ? [['location', changed(old?.location || 'None', draft.location || 'None')] as [string, string]] : []),
    ...(old?.notes !== draft.notes ? [['notes', changed(old?.notes || 'None', draft.notes || 'None')] as [string, string]] : []),
    ...(old && old.recurrence !== draft.recurrence ? [['recurrence', changed(old.recurrence ?? 'None', draft.recurrence ?? 'None')] as [string, string]] : []),
    ...(!old && draft.recurrence ? [['repeats', draft.recurrence] as [string, string]] : []),
    ...((old ? old.reminderMinutes !== draft.reminderMinutes : draft.reminderMinutes !== undefined)
      ? [['reminder', changed(reminderLabel(old?.reminderMinutes), reminderLabel(draft.reminderMinutes))] as [string, string]]
      : []),
  ];
}

export function describeCalendarMutation(mutation: CalendarMutation, calendarName: string): CalendarCard {
  if (mutation.kind === 'create') {
    return {
      verb: `Create on ${mutation.draft.provider === 'google' ? 'Google' : 'Apple'} Calendar`,
      title: mutation.draft.title,
      rows: [['calendar', calendarName], ...draftRows(mutation.draft)],
    };
  }
  const event = mutation.event;
  const provider = event.provider === 'google' ? 'Google' : 'Apple';
  const repeat = event.recurrenceRule || event.recurringEventId ? ` · ${mutation.scope === 'this' ? 'this occurrence' : mutation.scope === 'future' ? 'this and future occurrences' : 'entire series'}` : '';
  if (mutation.kind === 'delete') {
    return {
      verb: `Delete from ${provider} Calendar${repeat}`,
      title: event.title,
      rows: [['calendar', event.calendarName], ['when', whenLabel(event)]],
    };
  }
  return {
    verb: `Update on ${provider} Calendar${repeat}`,
    title: event.title,
    rows: [['calendar', calendarName], ...draftRows(mutation.draft, event)],
  };
}
