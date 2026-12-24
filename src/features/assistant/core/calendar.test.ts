import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCalendarTool } from './calendar';
import type { CalendarDraft, CalendarEvent, CalendarMutation, CalendarSnapshot } from '@/core/desktop/calendarBridge';

const event: CalendarEvent = {
  key: 'google:primary:event-1', id: 'event-1', calendarKey: 'google:primary', calendarId: 'primary', provider: 'google',
  calendarName: 'Personal', title: 'Original', notes: 'Agenda', location: 'Office',
  start: '2026-11-23T14:00:00+01:00', end: '2026-11-23T15:00:00+01:00', timeZone: 'Europe/Berlin',
  allDay: false, recurrenceRule: 'RRULE:FREQ=WEEKLY', recurringEventId: 'series-1', readOnly: false,
  externalUrl: null, revision: 'etag-1',
};
const snapshot: CalendarSnapshot = {
  status: {
    google: { state: 'connected', detail: '', account: 'Google' },
    apple: { state: 'disconnected', detail: '', account: null },
  },
  calendars: [{ key: event.calendarKey, id: event.calendarId, provider: 'google', name: 'Personal', account: 'Google', color: '#4285f4', primary: true, readOnly: false, visible: true }],
  events: [event], syncedAt: '2026-11-22T12:00:00Z', warnings: [],
  range: { start: '2026-11-23T00:00:00Z', end: '2026-11-24T00:00:00Z' },
};

afterEach(() => { vi.unstubAllGlobals(); });

function install(preview = vi.fn((mutation: CalendarMutation) => Promise.resolve({ mutation, calendarName: 'Personal' }))) {
  vi.stubGlobal('window', {
    brainCalendar: {
      read: vi.fn(() => Promise.resolve(snapshot)),
      preview,
      apply: vi.fn(),
    },
  });
  return preview;
}

describe('assistant calendar tools', () => {
  it('uses events from a fresh read and builds an update proposal without direct apply access', async () => {
    const preview = install();
    expect(await runCalendarTool({ name: 'update_calendar_event', input: { event_key: event.key, title: 'Renamed' } })).toMatchObject({ kind: 'result', isError: true });
    expect(preview).not.toHaveBeenCalled();
    await runCalendarTool({ name: 'list_calendar_events', input: { start: snapshot.range.start, end: snapshot.range.end } });
    const result = await runCalendarTool({ name: 'update_calendar_event', input: { event_key: event.key, title: 'Renamed' } });
    expect(result).toMatchObject({ kind: 'change', change: { kind: 'calendar' } });
    expect(preview).toHaveBeenCalledTimes(1);
    const proposal = preview.mock.calls[0]?.[0];
    expect(proposal).toMatchObject({
      kind: 'update', scope: 'this',
      draft: { title: 'Renamed', notes: 'Agenda', location: 'Office', keepRecurrence: true, timeZone: 'Europe/Berlin' },
    });
  });

  it('normalizes creates into proposals and lets the main process validate them', async () => {
    const preview = install();
    const draft: CalendarDraft = {
      provider: 'apple', calendarId: 'iCloud', title: 'Walk', notes: '', location: '',
      start: '2026-11-23T16:00:00+01:00', end: '2026-11-23T16:30:00+01:00', timeZone: 'Europe/Berlin',
      allDay: false, recurrence: null, keepRecurrence: false,
    };
    const result = await runCalendarTool({ name: 'create_calendar_event', input: {
      provider: 'apple', calendar_id: 'iCloud', title: 'Walk', start: draft.start, end: draft.end, time_zone: 'Europe/Berlin', all_day: false,
    } });
    expect(result).toMatchObject({ kind: 'change', change: { kind: 'calendar', calendarName: 'Personal' } });
    expect(preview).toHaveBeenCalledWith({ kind: 'create', draft });
  });

  it('requires a fresh read before deletion and rejects an Apple entire-series scope', async () => {
    const preview = install();
    await runCalendarTool({ name: 'list_calendar_events', input: { start: snapshot.range.start, end: snapshot.range.end } });
    const result = await runCalendarTool({ name: 'delete_calendar_event', input: { event_key: event.key, scope: 'series' } });
    expect(result).toMatchObject({ kind: 'change', change: { kind: 'calendar' } });
    expect(preview).toHaveBeenCalledWith({ kind: 'delete', event, scope: 'series' });
    const apple = { ...event, provider: 'apple' as const };
    const appleSnapshot = { ...snapshot, events: [apple] };
    vi.stubGlobal('window', { brainCalendar: { read: vi.fn(() => Promise.resolve(appleSnapshot)), preview } });
    await runCalendarTool({ name: 'list_calendar_events', input: { start: snapshot.range.start, end: snapshot.range.end } });
    expect(await runCalendarTool({ name: 'delete_calendar_event', input: { event_key: event.key, scope: 'series' } })).toMatchObject({ kind: 'result', isError: true });
  });
});
