import { describe, expect, it } from 'vitest';
import type { CalendarEvent, CalendarSource } from '@/core/desktop/calendarBridge';
import type { BrainCalendarItem } from '@/core/domain/calendarOverlay';
import { calendarEntries, entriesOnDay, entryTime, linkedBrainNodeId, taskEventDraft } from '@/features/calendar/lib/entries';
import type { BrainNode } from '@/types/node';

const event: CalendarEvent = {
  key: 'google:primary:event',
  id: 'event',
  calendarKey: 'google:primary',
  calendarId: 'primary',
  provider: 'google',
  calendarName: 'Personal',
  title: 'Native event',
  notes: '',
  location: '',
  start: '2026-11-28T09:00:00+01:00',
  end: '2026-11-28T10:00:00+01:00',
  timeZone: 'Europe/Berlin',
  allDay: false,
  recurrenceRule: null,
  recurringEventId: null,
  readOnly: false,
  externalUrl: null,
  revision: 'v1',
};

const brainItem: BrainCalendarItem = {
  id: 'task:task1:2026-11-28',
  nodeId: 'task1',
  nodeType: 'task',
  kind: 'task',
  title: 'Brain task',
  date: '2026-11-28',
  allDay: true,
  startIso: '2026-11-28',
  endIso: '2026-11-28',
  area: 'research',
  colorToken: 'var(--color-area-research)',
  completed: false,
};

const stamp = new Date('2026-01-01T12:00:00Z') as unknown as BrainNode['createdAt'];
const task: BrainNode = {
  id: 'task1',
  type: 'task',
  title: 'Write results',
  summary: 'One useful hour.',
  areas: ['research'],
  tags: [],
  fields: { estimateMin: 50 },
  pinned: false,
  archived: false,
  createdAt: stamp,
  updatedAt: stamp,
};

const calendar: CalendarSource = {
  key: 'google:primary',
  id: 'primary',
  provider: 'google',
  name: 'Personal',
  account: 'person@example.test',
  color: '#4285f4',
  primary: true,
  readOnly: false,
  visible: true,
};

describe('unified calendar entries', () => {
  it('merges native and Brain items in time order and finds multi-day coverage', () => {
    const overnight = { ...event, start: '2026-11-27T23:30:00', end: '2026-11-28T00:30:00' };
    const entries = calendarEntries([overnight], [brainItem]);
    expect(entries.map((entry) => entry.source)).toEqual(['native', 'brain']);
    expect(entriesOnDay(entries, new Date('2026-11-27T12:00:00'))).toHaveLength(1);
    expect(entriesOnDay(entries, new Date('2026-11-28T12:00:00'))).toHaveLength(2);
  });

  it('says which part of an overnight event falls on a day, and lists whole days first', () => {
    const night = { ...event, key: 'night', start: '2026-11-27T22:30:00', end: '2026-11-29T06:10:00' };
    const holiday = { ...event, key: 'holiday', allDay: true, start: '2026-11-29', end: '2026-11-30' };
    const entries = calendarEntries([night, holiday], []);
    const on = (day: string) => entriesOnDay(entries, new Date(`${day}T12:00:00`)).map((entry) => entryTime(entry, new Date(`${day}T12:00:00`)));
    expect(on('2026-11-27')).toEqual(['from 22:30']);
    expect(on('2026-11-28')).toEqual(['All day']);
    expect(on('2026-11-29')).toEqual(['All day', 'until 06:10']);
  });

  it('deduplicates a task once its linked native time-block is present', () => {
    const linked = { ...event, notes: 'Scheduled by Brain\n\nbrain://node/task1' };
    expect(linkedBrainNodeId(linked)).toBe('task1');
    const entries = calendarEntries([linked], [brainItem]);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.source).toBe('native');
  });

  it('builds an editable task time-block with estimate and durable node link', () => {
    const draft = taskEventDraft(task, calendar, new Date(2026, 10, 28, 9, 0));
    expect(draft.title).toBe('Write results');
    expect(draft.notes).toContain('brain://node/task1');
    expect(new Date(draft.end).getTime() - new Date(draft.start).getTime()).toBe(45 * 60_000);
    expect(new Date(draft.start).getHours()).toBe(9);
  });
});

describe('entry colours', () => {
  it('takes the colour of the calendar an event is in, and a quiet one when it has none', () => {
    const color = (calendars: CalendarSource[]) => calendarEntries([event], [], calendars)[0]?.colorToken;
    expect(color([calendar])).toBe('#4285f4');
    expect(color([{ ...calendar, color: null }])).toBe('var(--color-ink-faint)');
    expect(color([])).toBe('var(--color-ink-faint)');
  });
});
