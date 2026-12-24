import { describe, expect, it } from 'vitest';
import { calendarKey } from './model.js';
import { googleEvent, googleEventBody, googleReminder } from './googleModel.js';
import type { CalendarDraft, CalendarSource } from '../../../shared/ipc/calendar.js';

const source: CalendarSource = {
  key: calendarKey('google', 'primary'), id: 'primary', provider: 'google', name: 'Personal',
  account: 'Google', color: '#4285f4', primary: true, readOnly: false, visible: true,
};
const draft: CalendarDraft = {
  provider: 'google', calendarId: 'primary', title: 'Deep work', notes: 'Paper draft', location: 'Library',
  start: '2026-11-23T08:00:00+01:00', end: '2026-11-23T10:00:00+01:00',
  timeZone: 'Europe/Berlin', allDay: false, recurrence: 'weekly', keepRecurrence: false,
};

describe('Google event conversion', () => {
  it('retains provider identity, time zone, ETag and recurrence', () => {
    const event = googleEvent({
      id: 'event-1', summary: 'Deep work', description: 'Paper draft', location: 'Library',
      start: { dateTime: draft.start, timeZone: 'Europe/Berlin' },
      end: { dateTime: draft.end, timeZone: 'Europe/Berlin' },
      recurrence: ['RRULE:FREQ=WEEKLY'], recurringEventId: 'series-1',
      htmlLink: 'https://calendar.google.com/event', etag: '"revision-3"',
    }, source);
    expect(event).toMatchObject({ key: 'google:primary:event-1', revision: '"revision-3"', recurrenceRule: 'RRULE:FREQ=WEEKLY', recurringEventId: 'series-1', timeZone: 'Europe/Berlin' });
    expect(googleEvent({ id: 'deleted', status: 'cancelled' }, source)).toBeNull();
  });

  it('keeps all-day dates as dates with an exclusive end', () => {
    const event = googleEvent({ id: 'day', summary: 'Conference', start: { date: '2026-11-24' }, end: { date: '2026-11-26' }, etag: 'v1' }, source);
    expect(event).toMatchObject({ allDay: true, start: '2026-11-24', end: '2026-11-26' });
    expect(event && !event.start.includes('T')).toBe(true);
  });

  it('serializes timed, all-day and recurrence fields without dropping time zones', () => {
    expect(googleEventBody(draft)).toMatchObject({
      start: { dateTime: draft.start, timeZone: 'Europe/Berlin' },
      recurrence: ['RRULE:FREQ=WEEKLY'],
    });
    expect(googleEventBody({ ...draft, allDay: true, start: '2026-11-24', end: '2026-11-25', recurrence: null })).toMatchObject({
      start: { date: '2026-11-24' }, end: { date: '2026-11-25' },
    });
    expect(googleEventBody({ ...draft, recurrence: null })).not.toHaveProperty('recurrence');
  });

  it('distinguishes provider default, no reminder and a custom popup', () => {
    expect(googleReminder({ useDefault: true })).toBeUndefined();
    expect(googleReminder({ useDefault: false, overrides: [] })).toBeNull();
    expect(googleReminder({ useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] })).toBe(15);
    expect(googleEventBody({ ...draft, reminderMinutes: null })).toMatchObject({ reminders: { useDefault: false, overrides: [] } });
    expect(googleEventBody({ ...draft, reminderMinutes: 15 })).toMatchObject({ reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] } });
    expect(googleEventBody(draft)).not.toHaveProperty('reminders');
  });

  it('preserves read-only source semantics', () => {
    expect(googleEvent({ id: 'locked', start: { dateTime: draft.start }, end: { dateTime: draft.end }, locked: true }, source)?.readOnly).toBe(true);
    expect(googleEvent({ id: 'readonly', start: { dateTime: draft.start }, end: { dateTime: draft.end } }, { ...source, readOnly: true })?.readOnly).toBe(true);
  });
});
