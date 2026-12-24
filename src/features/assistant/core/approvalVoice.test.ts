import { describe, expect, it } from 'vitest';
import { calendarVoiceDecision, pendingVoiceCalendar } from './approvalVoice';
import type { Item } from './store';
import type { CalendarDraft } from '@/core/desktop/calendarBridge';

const draft: CalendarDraft = {
  provider: 'google', calendarId: 'primary', title: 'Research sync', notes: '', location: '',
  start: '2026-11-23T14:00:00+01:00', end: '2026-11-23T15:00:00+01:00',
  timeZone: 'Europe/Berlin', allDay: false, recurrence: null, keepRecurrence: false,
};
const calendarItem: Item = {
  kind: 'change',
  call: { id: 'calendar-1', name: 'create_calendar_event', input: {} },
  change: { kind: 'calendar', mutation: { kind: 'create', draft }, calendarName: 'Personal' },
  card: { verb: 'Create on Google Calendar', title: 'Research sync', rows: [] },
  state: 'pending',
};
const brainItem: Item = {
  kind: 'change', call: { id: 'brain-1', name: 'create_capture', input: {} },
  change: { kind: 'capture', text: 'A thought' }, card: { verb: 'Capture', title: 'A thought', rows: [] }, state: 'pending',
};

describe('calendar voice authorization', () => {
  it.each(['Approve this event', 'approve', 'Confirm the calendar change.', 'Decline this event!', 'skip'])('handles the complete phrase %s', (text) => {
    expect(calendarVoiceDecision(text, true)).toBe(text.toLowerCase().startsWith('approve') || text.toLowerCase().startsWith('confirm'));
  });

  it.each(['yes', 'approve this event but actually no', 'the event description says approve', 'approved', 'do not approve', 'approve all events'])('rejects ambiguous or broader speech: %s', (text) => {
    expect(calendarVoiceDecision(text, true)).toBeNull();
  });

  it('cannot authorize speech without a visible pending calendar proposal', () => {
    expect(calendarVoiceDecision('approve', false)).toBeNull();
    expect(pendingVoiceCalendar([brainItem])).toBeNull();
  });

  it('binds approval to the first pending card and never revives settled or applying changes', () => {
    expect(pendingVoiceCalendar([calendarItem])?.call.id).toBe('calendar-1');
    expect(pendingVoiceCalendar([{ ...calendarItem, state: 'applying' }])).toBeNull();
    expect(pendingVoiceCalendar([{ ...calendarItem, state: 'approved' }])).toBeNull();
    expect(pendingVoiceCalendar([brainItem, calendarItem])).toBeNull();
  });
});
