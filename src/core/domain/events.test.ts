import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  completionRate,
  dailyId,
  eventWindowStart,
  groupByDay,
  indexTicks,
  isDue,
  isTicked,
  lastDays,
  streak,
  tickId,
  valueFor,
  type EventWindow,
} from '@/core/domain/events';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

/** A Thursday, so weekday/weekend behaviour is exercised by walking backwards. */
const NOW = new Date('2026-08-13T09:00:00');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

function habit(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'h1',
    type: 'habit',
    title: 'Read 20 pages',
    areas: ['learning'],
    tags: [],
    fields: { cadence: 'daily' },
    pinned: false,
    archived: false,
    createdAt: NOW as unknown as BrainNode['createdAt'],
    updatedAt: NOW as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

const tick = (date: string, nodeId = 'h1'): BrainEvent =>
  ({
    id: tickId(nodeId, date),
    kind: 'habit_tick',
    date,
    nodeId,
    areas: ['learning'],
    meta: {},
  }) as unknown as BrainEvent;

describe('event windows', () => {
  it('keeps the 90-day default and derives longer ranges from the same day', () => {
    expect(eventWindowStart(undefined, NOW)).toBe('2026-05-15');
    expect(eventWindowStart(90, NOW)).toBe('2026-05-15');
    expect(eventWindowStart(365, NOW)).toBe('2025-08-13');
  });

  it('uses an unbounded query only for an explicit all-time selection', () => {
    const rangeStart: (window: EventWindow, from: Date) => string | undefined = eventWindowStart;
    expect(rangeStart('all', NOW)).toBeUndefined();
  });
});

describe('ids', () => {
  it('derives one id per habit per day, so a double tap cannot double-log', () => {
    expect(tickId('h1', '2026-08-13')).toBe(tickId('h1', '2026-08-13'));
    expect(tickId('h1', '2026-08-13')).not.toBe(tickId('h2', '2026-08-13'));
    expect(dailyId('sleep', '2026-08-13')).toBe('sleep_2026-08-13');
  });
});

describe('isDue', () => {
  it('is every day for a daily habit', () => {
    expect(isDue(habit(), new Date('2026-08-15'))).toBe(true); // Saturday
  });

  it('skips the weekend for a weekdays habit', () => {
    const h = habit({ fields: { cadence: 'weekdays' } });
    expect(isDue(h, new Date('2026-08-13'))).toBe(true); // Thursday
    expect(isDue(h, new Date('2026-08-15'))).toBe(false); // Saturday
    expect(isDue(h, new Date('2026-08-16'))).toBe(false); // Sunday
  });

  it('treats an unknown cadence as daily rather than dropping the habit', () => {
    expect(isDue(habit({ fields: {} }), new Date('2026-08-15'))).toBe(true);
  });
});

describe('streak', () => {
  it('counts back from today', () => {
    const index = indexTicks([tick('2026-08-13'), tick('2026-08-12'), tick('2026-08-11')]);
    expect(streak(index, habit())).toBe(3);
  });

  it('does not break just because today is not ticked yet', () => {
    // It is 9am. A run of three days is still a run of three days.
    const index = indexTicks([tick('2026-08-12'), tick('2026-08-11'), tick('2026-08-10')]);
    expect(streak(index, habit())).toBe(3);
  });

  it('breaks on a missed day', () => {
    const index = indexTicks([tick('2026-08-13'), tick('2026-08-11')]);
    expect(streak(index, habit())).toBe(1);
  });

  it('does not count a weekend against a weekdays habit', () => {
    const h = habit({ fields: { cadence: 'weekdays' } });
    // Thu, Wed, Tue, Mon, then the weekend, then Fri — one unbroken run.
    const index = indexTicks(
      ['2026-08-13', '2026-08-12', '2026-08-11', '2026-08-10', '2026-08-07'].map((d) => tick(d)),
    );
    expect(streak(index, h)).toBe(5);
  });

  it('is zero when nothing is ticked', () => {
    expect(streak(indexTicks([]), habit())).toBe(0);
  });

  it('ignores ticks belonging to another habit', () => {
    const index = indexTicks([tick('2026-08-13', 'other'), tick('2026-08-12', 'other')]);
    expect(streak(index, habit())).toBe(0);
  });
});

describe('completionRate', () => {
  it('is ticks over days due, not over calendar days', () => {
    const h = habit({ fields: { cadence: 'weekdays' } });
    const index = indexTicks(
      ['2026-08-13', '2026-08-12', '2026-08-11', '2026-08-10', '2026-08-07'].map((d) => tick(d)),
    );
    // 5 of the ~22 weekdays in the last 30 days.
    const rate = completionRate(index, h, 30);
    expect(rate).not.toBeNull();
    expect(rate).toBeGreaterThan(0.2);
    expect(rate).toBeLessThan(0.25);
  });

  it('is 1 when every due day is ticked', () => {
    const index = indexTicks(lastDays(7).map((d) => tick(d)));
    expect(completionRate(indexTicks([]), habit(), 7)).toBe(0);
    expect(completionRate(index, habit(), 7)).toBe(1);
  });
});

describe('groupByDay', () => {
  it('groups newest first and drops nothing', () => {
    const days = groupByDay([tick('2026-08-11'), tick('2026-08-13'), tick('2026-08-13', 'h2')]);
    expect(days.map((d) => d.date)).toEqual(['2026-08-13', '2026-08-11']);
    expect(days[0]?.events).toHaveLength(2);
  });

  it('returns nothing for nothing, rather than a row of empty days', () => {
    expect(groupByDay([])).toEqual([]);
  });
});

describe('lastDays', () => {
  it('is oldest first and ends today', () => {
    const days = lastDays(3);
    expect(days).toEqual(['2026-08-11', '2026-08-12', '2026-08-13']);
  });
});

describe('valueFor', () => {
  const events = [
    { id: 'a', kind: 'sleep', date: '2026-08-13', value: 7.5, areas: [], meta: {} },
    { id: 'b', kind: 'mood', date: '2026-08-13', value: 4, areas: [], meta: {} },
  ] as unknown as BrainEvent[];

  it('finds the value logged for that kind on that day', () => {
    expect(valueFor(events, 'sleep', '2026-08-13')).toBe(7.5);
    expect(valueFor(events, 'mood', '2026-08-13')).toBe(4);
  });

  it('is undefined for a day with nothing logged', () => {
    expect(valueFor(events, 'sleep', '2026-08-12')).toBeUndefined();
    expect(valueFor(events, 'water', '2026-08-13')).toBeUndefined();
  });
});

describe('isTicked', () => {
  it('is a lookup, not a scan', () => {
    const index = indexTicks([tick('2026-08-13')]);
    expect(isTicked(index, 'h1', '2026-08-13')).toBe(true);
    expect(isTicked(index, 'h1', '2026-08-12')).toBe(false);
    expect(isTicked(index, 'h2', '2026-08-13')).toBe(false);
  });
});
