import { describe, expect, it } from 'vitest';
import { enumerateCalendarDays, getUnscheduledTasks, projectCalendarOverlay } from '@/core/domain/calendarOverlay';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

const stamp = new Date('2026-08-16T12:00:00Z');
const timestamp = (date: Date): NonNullable<BrainNode['dueAt']> => date as unknown as NonNullable<BrainNode['dueAt']>;

function makeNode(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'n1',
    type: 'task',
    title: 'Untitled',
    areas: ['research'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: timestamp(stamp),
    updatedAt: timestamp(stamp),
    ...over,
  };
}

function session(over: Partial<BrainEvent> = {}): BrainEvent {
  return {
    id: 'ev1',
    kind: 'session',
    date: '2026-03-11',
    at: timestamp(new Date(2026, 2, 11, 13, 30)),
    nodeId: 'proj1',
    areas: ['craft'],
    value: 55,
    unit: 'min',
    meta: {},
    createdAt: timestamp(stamp),
    ...over,
  };
}

describe('projectCalendarOverlay', () => {
  it('projects live dated nodes, recurring rituals, and timed focus sessions', () => {
    const nodes = [
      makeNode({ id: 't1', title: 'Finish ablation table', status: 'todo', dueAt: timestamp(new Date(2026, 2, 10, 12)) }),
      makeNode({ id: 'app1', type: 'application', title: 'ETH Zurich PhD', areas: ['career'], status: 'preparing', fields: { university: 'ETH Zurich', deadline: '2026-03-12' } }),
      makeNode({ id: 'proj1', type: 'project', title: 'Brain v0.11.0', areas: ['craft'], status: 'active', fields: { targetAt: '2026-03-14' } }),
      makeNode({ id: 'rit1', type: 'ritual', title: 'Deep Literature Reading', areas: ['learning'], fields: { day: 0, slot: 'morning', blockStart: '09:00', blockEnd: '11:00' } }),
    ];

    const items = projectCalendarOverlay(nodes, { start: '2026-03-08', end: '2026-03-17' }, { events: [session()] });
    expect(items.map((item) => `${item.kind}:${item.date}:${item.title}`)).toEqual([
      'ritual:2026-03-09:Deep Literature Reading',
      'task:2026-03-10:Finish ablation table',
      'session:2026-03-11:Brain v0.11.0',
      'deadline:2026-03-12:ETH Zurich PhD',
      'milestone:2026-03-14:Brain v0.11.0',
      'ritual:2026-03-16:Deep Literature Reading',
    ]);
    expect(items[0]).toMatchObject({
      allDay: false,
      startTime: '09:00',
      endTime: '11:00',
      colorToken: 'var(--color-area-learning)',
    });
    expect(items[2]).toMatchObject({ startTime: '13:30', endTime: '14:25', allDay: false });
  });

  it('uses an exclusive end boundary like the native calendar bridge', () => {
    const nodes = [
      makeNode({ id: 'due', dueAt: timestamp(new Date(2026, 2, 10, 9)) }),
      makeNode({ id: 'monday', type: 'ritual', fields: { day: 0, slot: 'morning' } }),
    ];
    const items = projectCalendarOverlay(nodes, { start: '2026-03-09', end: '2026-03-10' });
    expect(items.map((item) => item.id)).toEqual(['ritual:monday:2026-03-09']);
  });

  it('carries late rituals into the next local day instead of producing a zero-length block', () => {
    const ritual = makeNode({ id: 'late', type: 'ritual', fields: { day: 0, slot: 'evening', blockStart: '23:30' } });
    const items = projectCalendarOverlay([ritual], { start: '2026-03-09', end: '2026-03-10' });
    expect(items[0]).toMatchObject({ startIso: '2026-03-09T23:30:00', endIso: '2026-03-10T00:30:00' });
  });

  it('puts a weekly plan block on its own weekday, at the hours its slot names', () => {
    const plan = (day: number, slot: string) => makeNode({ id: `r${String(day)}`, type: 'ritual', title: slot, fields: { day, slot } });
    const items = projectCalendarOverlay([plan(0, 'Focus Block 1 (9-12pm)'), plan(6, 'Wind Down (10-12am)'), plan(3, 'morning')], { start: '2026-12-21', end: '2026-12-28' });
    expect(items.map(({ startIso, endIso, allDay }) => [startIso, endIso, allDay])).toEqual([
      ['2026-12-21T09:00:00', '2026-12-21T12:00:00', false],
      ['2026-12-24', '2026-12-24', true],
      ['2026-12-27T22:00:00', '2026-12-28T00:00:00', false],
    ]);
  });

  it('excludes archived and completed nodes by default, including their sessions and unscheduled rail entries', () => {
    const nodes = [
      makeNode({ id: 'archived-task', archived: true, dueAt: timestamp(new Date(2026, 2, 10, 9)) }),
      makeNode({ id: 'done-task', status: 'done', dueAt: timestamp(new Date(2026, 2, 10, 9)) }),
      makeNode({ id: 'archived-app', type: 'application', archived: true, fields: { university: 'Archive', deadline: '2026-03-10' } }),
      makeNode({ id: 'archived-project', type: 'project', archived: true, fields: { targetAt: '2026-03-10' } }),
      makeNode({ id: 'archived-ritual', type: 'ritual', archived: true, fields: { day: 1, slot: 'morning' } }),
      makeNode({ id: 'unscheduled-archive', archived: true }),
      makeNode({ id: 'unscheduled-done', status: 'done' }),
      makeNode({ id: 'live', title: 'Live task', priority: 'high' }),
    ];
    const events = [
      session({ id: 'archived-session', nodeId: 'archived-project', date: '2026-03-10' }),
      session({ id: 'live-session', nodeId: 'live', date: '2026-03-10' }),
    ];

    expect(projectCalendarOverlay(nodes, { start: '2026-03-09', end: '2026-03-11' }, { events }).map((item) => item.id)).toEqual(['session:live-session']);
    expect(getUnscheduledTasks(nodes).map((node) => node.id)).toEqual(['live']);
    expect(projectCalendarOverlay(nodes, { start: '2026-03-09', end: '2026-03-11' }, { filter: { includeCompleted: true, sessions: false } }).map((item) => item.id)).toEqual(['task:done-task:2026-03-10']);
  });

  it('keeps weekly ritual wall-clock time stable and dates unique across spring DST', () => {
    const previousZone = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const days = enumerateCalendarDays('2026-03-07', '2026-03-11');
      expect(days.map((day) => day.iso)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10']);
      const ritual = makeNode({ id: 'sunday', type: 'ritual', fields: { day: 6, slot: 'morning', blockStart: '09:00', blockEnd: '10:00' } });
      const items = projectCalendarOverlay([ritual], { start: '2026-03-07', end: '2026-03-10' });
      expect(items.map((item) => item.startIso)).toEqual(['2026-03-08T09:00:00']);
      expect(items[0]?.startTime).toBe('09:00');
    } finally {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    }
  });

  it('keeps local days unique across autumn DST and converts instant range boundaries in that zone', () => {
    const previousZone = process.env.TZ;
    process.env.TZ = 'Europe/Berlin';
    try {
      expect(enumerateCalendarDays('2026-10-24', '2026-10-28').map((day) => day.iso)).toEqual([
        '2026-10-24',
        '2026-10-25',
        '2026-10-26',
        '2026-10-27',
      ]);
      const task = makeNode({ id: 'instant', dueAt: timestamp(new Date('2026-10-25T23:30:00Z')) });
      const items = projectCalendarOverlay([task], {
        start: new Date('2026-10-25T22:00:00Z'),
        end: new Date('2026-10-26T23:00:00Z'),
      });
      expect(items.map((item) => item.date)).toEqual(['2026-10-26']);
    } finally {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    }
  });

  it('orders the unscheduled rail by priority and respects overlay group toggles', () => {
    const tasks = [
      makeNode({ id: 'low', title: 'Low', priority: 'low' }),
      makeNode({ id: 'high', title: 'High', priority: 'high' }),
      makeNode({ id: 'medium', title: 'Medium', priority: 'medium' }),
    ];
    expect(getUnscheduledTasks(tasks).map((task) => task.id)).toEqual(['high', 'medium', 'low']);
    const nodes = [
      makeNode({ id: 'due', dueAt: timestamp(new Date(2026, 2, 10, 9)) }),
      makeNode({ id: 'ritual', type: 'ritual', fields: { day: 1, slot: 'morning' } }),
    ];
    expect(projectCalendarOverlay(nodes, { start: '2026-03-09', end: '2026-03-11' }, { filter: { tasks: false, milestones: false } }).map((item) => item.kind)).toEqual(['ritual']);
  });
});
