import { describe, expect, it } from 'vitest';
import { calendarEntries, entriesOnDay } from './entries';
import { dayAfter, draftFromEvent, lastDay, MONTH_CELLS, rangeFor, whenLabel } from './time';
import type { CalendarEvent } from '@/core/desktop/calendarBridge';

const base: CalendarEvent = {
  key: 'google:primary:event', id: 'event', calendarKey: 'google:primary', calendarId: 'primary', provider: 'google',
  calendarName: 'Personal', title: 'Event', notes: '', location: '', start: '2026-11-24', end: '2026-11-26',
  timeZone: 'Europe/Berlin', allDay: true, recurrenceRule: null, recurringEventId: null,
  readOnly: false, externalUrl: null, revision: 'v1',
};
const day = (date: string) => new Date(`${date}T12:00:00`);
/** Through the same path the screen uses. */
const eventsOnDay = (events: CalendarEvent[], on: Date) => entriesOnDay(calendarEntries(events, []), on);

describe('calendar time ranges', () => {
  it('starts Agenda on the requested day, not the leading days of its month', () => {
    const range = rangeFor(day('2026-11-22'), 'agenda');
    expect(new Date(range.start).getFullYear()).toBe(2026);
    expect(new Date(range.start).getMonth()).toBe(10);
    expect(new Date(range.start).getDate()).toBe(22);
    expect(new Date(range.end).getMonth()).toBe(1);
  });

  it('renders an all-day event on each covered day and excludes its exclusive end', () => {
    expect(eventsOnDay([base], day('2026-11-23'))).toHaveLength(0);
    expect(eventsOnDay([base], day('2026-11-24'))).toHaveLength(1);
    expect(eventsOnDay([base], day('2026-11-25'))).toHaveLength(1);
    expect(eventsOnDay([base], day('2026-11-26'))).toHaveLength(0);
  });

  it('carries a timed event over midnight without including its exclusive end day', () => {
    const overnight = { ...base, allDay: false, start: '2026-11-23T23:30:00', end: '2026-11-24T00:30:00' };
    expect(eventsOnDay([overnight], day('2026-11-23'))).toHaveLength(1);
    expect(eventsOnDay([overnight], day('2026-11-24'))).toHaveLength(1);
    const ended = { ...overnight, end: '2026-11-24T00:00:00' };
    expect(eventsOnDay([ended], day('2026-11-24'))).toHaveLength(0);
  });

  it('shows a one-day all-day event on one day only', () => {
    const birthday = { ...base, start: '2026-12-24', end: '2026-12-25' };
    expect(['2026-12-23', '2026-12-24', '2026-12-25'].map((date) => eventsOnDay([birthday], day(date)).length)).toEqual([0, 1, 0]);
  });

  it('keeps an event with no length on its day, even at midnight', () => {
    const moment = { ...base, allDay: false, start: '2026-12-24T00:00:00', end: '2026-12-24T00:00:00' };
    expect(['2026-12-23', '2026-12-24', '2026-12-25'].map((date) => eventsOnDay([moment], day(date)).length)).toEqual([0, 1, 0]);
  });

  it('reads every day the month view draws', () => {
    // February 2027 starts on a Monday and has 28 days: the longest tail of next-month cells.
    const range = rangeFor(day('2027-02-10'), 'month');
    expect(range.start.slice(0, 10)).toBe('2027-02-01');
    expect(range.end.slice(0, 10)).toBe('2027-03-15');
    expect(MONTH_CELLS).toBe(42);
  });

  it('speaks of last days, not exclusive ends', () => {
    expect(lastDay('2026-12-25')).toBe('2026-12-24');
    expect(dayAfter('2026-12-31')).toBe('2027-01-01');
    expect(whenLabel({ ...base, start: '2026-12-24', end: '2026-12-25' })).toBe('Thu 24 Dec 2026 · All day');
    expect(whenLabel({ ...base, start: '2026-12-24', end: '2026-12-27' })).toBe('Thu 24 Dec 2026 – Sat 26 Dec 2026 · All day');
  });

  it('keeps the schedule of a Google occurrence, which carries no rule of its own', () => {
    expect(draftFromEvent({ ...base, recurringEventId: 'series' }).keepRecurrence).toBe(true);
    expect(draftFromEvent(base).keepRecurrence).toBe(false);
  });
});
