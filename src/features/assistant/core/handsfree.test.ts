import { describe, expect, it } from 'vitest';
import { isSleepCommand, projectHandsFree, type HandsFreeProjection } from './handsfree';
import type { Item } from './store';

const base: HandsFreeProjection = {
  active: true,
  voice: 'listening',
  level: 0.1,
  heard: '',
  output: '',
  error: null,
  awaiting: true,
  items: [],
};

const pending: Item = {
  kind: 'change',
  call: { id: 'call-1', name: 'create_capture', input: { text: 'A thought' } },
  change: { kind: 'capture', text: 'A thought' },
  card: { verb: 'Capture to inbox', title: 'A thought', rows: [] },
  state: 'pending',
};

describe('hands-free projection', () => {
  it('makes pending writes the prominent state', () => {
    const state = projectHandsFree({ ...base, voice: 'acting', items: [pending] });
    expect(state.status).toBe('approval');
    expect(state.approvals).toEqual([{ callId: 'call-1', verb: 'Capture to inbox', title: 'A thought', rows: [], preview: null, voice: false }]);
    expect(state.detail).toContain('Voice approval is intentionally off');
  });

  it('offers scoped voice decision only for the visible calendar proposal', () => {
    const item: Item = {
      ...pending,
      call: { id: 'calendar-1', name: 'create_calendar_event', input: {} },
      change: { kind: 'calendar', calendarName: 'Personal', mutation: { kind: 'create', draft: {
        provider: 'google', calendarId: 'primary', title: 'Sync', notes: '', location: '',
        start: '2026-11-23T14:00:00Z', end: '2026-11-23T15:00:00Z', timeZone: 'Europe/Berlin',
        allDay: false, recurrence: null, keepRecurrence: false,
      } } },
    };
    const state = projectHandsFree({ ...base, items: [item] });
    expect(state.approvals[0]?.voice).toBe(true);
    expect(state.detail).toContain('Approve this event');
  });

  it('does not resurrect a stopped session’s pending cards', () => {
    const state = projectHandsFree({ ...base, awaiting: false, items: [pending] });
    expect(state.approvals).toEqual([]);
    expect(state.status).toBe('listening');
  });

  it('shows real tool activity and the spoken reply', () => {
    const activity = projectHandsFree({ ...base, voice: 'acting', items: [{ kind: 'activity', note: 'Searched Research', isError: false }] });
    expect(activity.caption).toBe('Searched Research');
    const speaking = projectHandsFree({ ...base, voice: 'speaking', output: 'Saved the paper.' });
    expect(speaking.reply).toBe('Saved the paper.');
    const hearing = projectHandsFree({ ...base, heard: 'add a note' });
    expect(hearing.heard).toBe('add a note');
    expect(projectHandsFree({ ...base, voice: 'idle', heard: 'x', output: 'y' })).toMatchObject({ heard: '', reply: '' });
  });

  it('sleeps when the live session ends and surfaces errors', () => {
    expect(projectHandsFree({ ...base, voice: 'idle' })).toMatchObject({ active: false, status: 'idle' });
    expect(projectHandsFree({ ...base, error: 'No microphone' })).toMatchObject({ active: false, status: 'error', detail: 'No microphone' });
  });
});

describe('voice sleep commands', () => {
  it.each(['stop', 'Stop.', 'stop listening!', 'go to sleep'])('recognizes %s', (text) => {
    expect(isSleepCommand(text)).toBe(true);
  });

  it.each(['stop adding tags', 'do not stop', 'goodbye for now', '']) ('does not interrupt %s', (text) => {
    expect(isSleepCommand(text)).toBe(false);
  });
});
