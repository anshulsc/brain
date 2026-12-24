import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  findStalled,
  isActive,
  isDone,
  monthOf,
  reviewPeriod,
  shiftPeriod,
  weekOf,
} from '@/core/domain/review';
import type { BrainNode } from '@/types/node';
import type { BrainEvent } from '@/types/event';

const NOW = new Date('2026-08-15T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function node(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'n1',
    type: 'task',
    title: 'Test task',
    areas: ['career'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: NOW as unknown as BrainNode['createdAt'],
    updatedAt: NOW as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

describe('weekOf & shiftPeriod', () => {
  it('calculates the week starting on Monday', () => {
    const week = weekOf(new Date('2026-08-15T12:00:00Z')); // Saturday
    expect(week.key).toBe('2026-08-10'); // Monday
  });

  it('shifts weeks accurately', () => {
    const week = weekOf(new Date('2026-08-15T12:00:00Z'));
    const prev = shiftPeriod(week, -1);
    expect(prev.key).toBe('2026-08-03');
  });
});

describe('isDone & isActive', () => {
  it('identifies done and active statuses', () => {
    expect(isDone(node({ status: 'done' }))).toBe(true);
    expect(isDone(node({ status: 'shipped' }))).toBe(true);
    expect(isDone(node({ status: 'active' }))).toBe(false);

    expect(isActive(node({ status: 'active' }))).toBe(true);
    expect(isActive(node({ status: 'doing' }))).toBe(true);
    expect(isActive(node({ status: 'done' }))).toBe(false);
  });
});

describe('findStalled', () => {
  it('flags active nodes untouched for more than 21 days', () => {
    const staleDate = new Date('2026-07-01T12:00:00Z');
    const stalledNode = node({
      id: 'stalled-1',
      title: 'Stalled Project',
      status: 'active',
      updatedAt: staleDate as unknown as BrainNode['updatedAt'],
    });

    const activeRecentNode = node({
      id: 'active-1',
      title: 'Active Project',
      status: 'active',
      updatedAt: NOW as unknown as BrainNode['updatedAt'],
    });

    const stalled = findStalled([stalledNode, activeRecentNode], []);
    expect(stalled.length).toBe(1);
    expect(stalled[0]?.node.id).toBe('stalled-1');
  });
});

describe('reviewPeriod', () => {
  it('produces a quiet review when no activity', () => {
    const week = weekOf(new Date('2026-08-15T12:00:00Z'));
    const review = reviewPeriod(week, [], []);
    expect(review.quiet).toBe(true);
    expect(review.habits.value).toBeNull();
  });

  it('calculates habit adherence and body averages', () => {
    const week = weekOf(new Date('2026-08-15T12:00:00Z'));
    const habitNode = node({
      id: 'h1',
      type: 'habit',
      title: 'Daily Meditation',
      fields: { cadence: 'daily' },
    });

    const events: BrainEvent[] = [
      {
        id: 't1',
        kind: 'habit_tick',
        date: '2026-08-10',
        nodeId: 'h1',
        areas: ['self'],
        meta: {},
        at: NOW as unknown as BrainEvent['at'],
        createdAt: NOW as unknown as BrainEvent['createdAt'],
      },
      {
        id: 's1',
        kind: 'sleep',
        date: '2026-08-10',
        value: 7.5,
        areas: ['health'],
        meta: {},
        at: NOW as unknown as BrainEvent['at'],
        createdAt: NOW as unknown as BrainEvent['createdAt'],
      },
      {
        id: 's2',
        kind: 'sleep',
        date: '2026-08-11',
        value: 8.0,
        areas: ['health'],
        meta: {},
        at: NOW as unknown as BrainEvent['at'],
        createdAt: NOW as unknown as BrainEvent['createdAt'],
      },
      {
        id: 's3',
        kind: 'sleep',
        date: '2026-08-12',
        value: 7.0,
        areas: ['health'],
        meta: {},
        at: NOW as unknown as BrainEvent['at'],
        createdAt: NOW as unknown as BrainEvent['createdAt'],
      },
      {
        id: 's4',
        kind: 'sleep',
        date: '2026-08-13',
        value: 7.5,
        areas: ['health'],
        meta: {},
        at: NOW as unknown as BrainEvent['at'],
        createdAt: NOW as unknown as BrainEvent['createdAt'],
      },
    ];

    const review = reviewPeriod(week, [habitNode], events);
    expect(review.quiet).toBe(false);
    expect(review.habits.value).not.toBeNull();

    const sleepStat = review.body.find((b) => b.label === 'Sleep');
    expect(sleepStat?.value).toBe('7.5h');
  });

  it('surfaces the week its reflection was written for, and no other', () => {
    const week = weekOf(new Date('2026-08-15T12:00:00Z'));
    const note = (id: string, date: string): BrainEvent => ({
      id,
      kind: 'reflection',
      date,
      areas: [],
      meta: {},
      note: `note for ${date}`,
      at: NOW as unknown as BrainEvent['at'],
      createdAt: NOW as unknown as BrainEvent['createdAt'],
    });

    // Both weeks' notes are in the window; only this week's may come back.
    const events = [note('reflection_2026-08-10', '2026-08-10'), note('reflection_2026-08-03', '2026-08-03')];

    expect(reviewPeriod(week, [], events).reflection?.note).toBe('note for 2026-08-10');
    expect(reviewPeriod(shiftPeriod(week, -1), [], events).reflection?.note).toBe('note for 2026-08-03');
    expect(reviewPeriod(shiftPeriod(week, -5), [], events).reflection).toBeNull();
  });

  it('does not load a week note into the month that contains it', () => {
    const august = monthOf(NOW);
    const weekNote: BrainEvent = {
      id: 'reflection_2026-08-10',
      kind: 'reflection',
      date: '2026-08-10',
      areas: [],
      meta: {},
      note: 'the week',
      at: NOW as unknown as BrainEvent['at'],
      createdAt: NOW as unknown as BrainEvent['createdAt'],
    };

    expect(august.key).toBe('2026-08');
    expect(reviewPeriod(august, [], [weekNote]).reflection).toBeNull();
  });

  it('flags a period that created most of the database as an import', () => {
    // The real migration landed 145 nodes at once and the first review read
    // "145 things new this week", which is true and says nothing.
    const many = Array.from({ length: 40 }, (_, i) => node({ id: `n${String(i)}` }));
    expect(reviewPeriod(weekOf(NOW), many, []).bulkImport).toBe(true);

    // A handful of new things among many old ones is just a normal week.
    const old = new Date('2025-01-01T12:00:00Z') as unknown as BrainNode['createdAt'];
    const mostlyOld = many.map((n, i) => (i < 3 ? n : { ...n, createdAt: old }));
    expect(reviewPeriod(weekOf(NOW), mostlyOld, []).bulkImport).toBe(false);

    // And a small database is never called an import, however new it is.
    expect(reviewPeriod(weekOf(NOW), many.slice(0, 5), []).bulkImport).toBe(false);
  });

  it('counts each node once in the area breakdown', () => {
    // Finished this week means also edited this week, so the node arrives in
    // two groups; counting it twice overstated every bar by up to double.
    const n = node({ id: 'both', status: 'done', areas: ['research', 'career'] });
    const byArea = new Map(reviewPeriod(weekOf(NOW), [n], []).byArea.map((a) => [a.area, a.count]));
    expect(byArea.get('research')).toBe(1);
    expect(byArea.get('career')).toBe(1);
  });

  it('sums timed sessions by the node\'s current areas', () => {
    const course = node({ id: 'c1', type: 'course', areas: ['learning', 'career'] });
    const session = (id: string, minutes: number): BrainEvent => ({
      id,
      kind: 'session',
      date: '2026-08-11',
      nodeId: 'c1',
      areas: ['research'], // stale: the node has since been re-tagged
      value: minutes,
      unit: 'min',
      meta: {},
      at: NOW as unknown as BrainEvent['at'],
      createdAt: NOW as unknown as BrainEvent['createdAt'],
    });

    const review = reviewPeriod(weekOf(NOW), [course], [session('s1', 90), session('s2', 35)]);
    const byArea = new Map(review.hoursByArea.map((a) => [a.area, a.minutes]));

    // Both areas of the node get the full time; halving an hour nobody worked
    // in halves would be worse.
    expect(byArea.get('learning')).toBe(125);
    expect(byArea.get('career')).toBe(125);
    // The event's own stale area does not win over the node's current ones.
    expect(byArea.has('research')).toBe(false);
    expect(review.hoursByArea[0]?.inputs).toHaveLength(2);
  });

  it('counts finished courses and books on months only', () => {
    const finished = (id: string, type: BrainNode['type']): BrainNode =>
      node({ id, type, title: id, status: type === 'course' ? 'completed' : 'read' });

    const nodes = [finished('c1', 'course'), finished('b1', 'book'), finished('b2', 'book')];

    const month = reviewPeriod(monthOf(NOW), nodes, []);
    expect(month.tallies.find((t) => t.label === 'Books')?.value).toBe('2');
    expect(month.tallies.find((t) => t.label === 'Courses')?.value).toBe('1');
    expect(month.tallies.find((t) => t.label === 'Books')?.inputs).toHaveLength(2);

    // A week gets the same shipped list, but not the monthly-log columns.
    expect(reviewPeriod(weekOf(NOW), nodes, []).tallies).toEqual([]);
  });
});

describe('monthOf', () => {
  it('spans the calendar month and steps by whole months', () => {
    const august = monthOf(new Date('2026-08-15T12:00:00Z'));
    expect(august.key).toBe('2026-08');
    expect(august.start.getDate()).toBe(1);
    expect(august.end.getDate()).toBe(31);

    // January is the step that catches naive 30-day arithmetic.
    const january = shiftPeriod(monthOf(new Date('2026-03-31T12:00:00Z')), -2);
    expect(january.key).toBe('2026-01');
    expect(january.end.getDate()).toBe(31);
  });
});
