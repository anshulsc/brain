import { describe, expect, it } from 'vitest';
import { isCalendarDay, isCalendarDateTime, validateDraft, validateMutation, validateRange } from './model.js';
import type { CalendarDraft } from '../../../shared/ipc/calendar.js';

const draft: CalendarDraft = {
  provider: 'google', calendarId: 'primary', title: 'Research sync', notes: '', location: '',
  start: '2026-11-23T14:00:00+01:00', end: '2026-11-23T15:00:00+01:00',
  timeZone: 'Europe/Berlin', allDay: false, recurrence: null, keepRecurrence: false,
};

describe('calendar validation', () => {
  it('accepts timed and all-day drafts with ordered ends', () => {
    expect(validateDraft(draft)).toEqual(draft);
    const allDay = { ...draft, start: '2026-11-24', end: '2026-11-25', allDay: true };
    expect(validateDraft(allDay)).toEqual(allDay);
  });

  it('rejects impossible and reversed dates', () => {
    expect(isCalendarDay('2026-02-30')).toBe(false);
    expect(isCalendarDay('2026-11-24')).toBe(true);
    expect(isCalendarDateTime(draft.start)).toBe(true);
    expect(() => validateDraft({ ...draft, start: draft.end })).toThrow('ordered');
    expect(() => validateDraft({ ...draft, timeZone: 'Mars/Olympus' })).toThrow('IANA');
    expect(() => validateDraft({ ...draft, reminderMinutes: -1 })).toThrow('reminder');
    expect(validateDraft({ ...draft, reminderMinutes: 0 }).reminderMinutes).toBe(0);
  });

  it('bounds and validates provider ranges', () => {
    expect(validateRange({ start: draft.start, end: draft.end })).toEqual({ start: draft.start, end: draft.end });
    expect(() => validateRange({ start: draft.start, end: 'not-a-date' })).toThrow('ordered ISO');
    expect(() => validateRange({ start: '2020-01-01T00:00:00Z', end: '2022-01-01T00:00:00Z' })).toThrow('400 days');
  });

  it('rejects fabricated mutation shapes before any provider call', () => {
    expect(() => validateMutation({ kind: 'delete', event: {}, scope: 'series' })).toThrow();
    expect(() => validateMutation({ kind: 'create', draft: { ...draft, provider: 'other' } })).toThrow('Unknown calendar provider');
    expect(validateMutation({ kind: 'create', draft })).toEqual({ kind: 'create', draft });
  });

  it('writes times the Swift helper can read: whole seconds, offset kept', () => {
    expect(validateRange({ start: '2026-12-24T00:00:00.000Z', end: '2026-12-25T00:00+01:00' })).toEqual({
      start: '2026-12-24T00:00:00Z', end: '2026-12-25T00:00:00+01:00',
    });
    expect(validateDraft({ ...draft, start: '2026-11-23T14:00+01:00' }).start).toBe('2026-11-23T14:00:00+01:00');
  });

  it('accepts the long reminders Apple events can carry', () => {
    expect(validateDraft({ ...draft, reminderMinutes: 8 * 7 * 24 * 60 }).reminderMinutes).toBe(80_640);
  });
});
