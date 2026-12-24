import { describe, expect, it } from 'vitest';
import type { CalendarEntry } from '@/features/calendar/lib/entries';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';
import { WIDGET_DAYS, widgetGarden, widgetRange, widgetSnapshot } from './snapshot';

const node = (id: string, over: Partial<BrainNode>): BrainNode =>
  ({ id, type: 'note', title: id, areas: [], tags: [], fields: {}, archived: false, pinned: false, ...over }) as BrainNode;
const entry = (title: string, start: string, end: string, allDay = false, colorToken = '#4285f4'): CalendarEntry =>
  ({ key: title, title, start: new Date(start), end: new Date(end), allDay, colorToken, source: 'native' }) as CalendarEntry;
const build = (over: Partial<Parameters<typeof widgetSnapshot>[0]>) =>
  widgetSnapshot({ date: '2026-12-24', nodes: [], events: [], entries: [], garden: [], inbox: 0, ...over });

describe('what the widgets are given', () => {
  it('carries a week, so the widgets stay right while Brain is closed', () => {
    const { days } = build({});
    expect(days).toHaveLength(WIDGET_DAYS);
    expect([days[0]?.date, days[6]?.date]).toEqual(['2026-12-24', '2026-12-30']);
  });

  it('puts all-day items first and writes whole-second UTC times', () => {
    const { days } = build({ entries: [
      entry('Seminar', '2026-12-24T09:00:00Z', '2026-12-24T10:00:00Z'),
      entry('Holiday', '2026-12-24T00:00:00', '2026-12-26T00:00:00', true),
    ] });
    expect(days[0]?.items).toEqual([
      { title: 'Holiday', start: null, end: null, area: null, color: '#4285f4' },
      { title: 'Seminar', start: '2026-12-24T09:00:00Z', end: '2026-12-24T10:00:00Z', area: null, color: '#4285f4' },
    ]);
    expect(days[1]?.items.map((item) => item.title)).toEqual(['Holiday']);
    expect(days[2]?.items).toEqual([]);
  });

  it('ticks a habit only on the day it was done, and skips weekday habits at the weekend', () => {
    const { days } = build({
      nodes: [node('walk', { type: 'habit' }), node('work', { type: 'habit', fields: { cadence: 'weekdays' } }), node('old', { type: 'habit', archived: true })],
      events: [{ id: 't', kind: 'habit_tick', nodeId: 'walk', date: '2026-12-24' } as BrainEvent],
    });
    const done = (index: number) => days[index]?.habits.map((habit) => [habit.title, habit.done]);
    expect(done(0)).toEqual([['walk', true], ['work', false]]);
    expect(done(2)).toEqual([['walk', false]]);
    // Thursday back to Friday: the weekend was never due.
    expect(days[0]?.habits[1]?.week).toEqual([false, null, null, false, false, false, false]);
    expect(days[0]?.habits[0]).toMatchObject({ week: [false, false, false, false, false, false, true], streak: 1 });
  });

  it('shows pinned cards only', () => {
    expect(build({ nodes: [node('card', { pinned: true, summary: 'Read me' }), node('loose', {})] }).cards)
      .toEqual([{ title: 'card', summary: 'Read me' }]);
  });

  it('marks the busy days of the month, each colour once', () => {
    const { marks } = build({ entries: [
      entry('One', '2026-12-03T09:00:00', '2026-12-03T10:00:00'),
      entry('Two', '2026-12-03T11:00:00', '2026-12-03T12:00:00'),
      entry('Plain', '2026-12-31T11:00:00', '2026-12-31T12:00:00', false, 'var(--color-ink-faint)'),
    ] });
    expect(marks).toEqual([
      { date: '2026-12-03', tints: [{ area: null, color: '#4285f4' }] },
      { date: '2026-12-31', tints: [{ area: null, color: null }] },
    ]);
  });

  it('reads a week ahead even when the month ends first', () => {
    const { first, last } = widgetRange('2026-12-29');
    expect([first.getDate(), last.getMonth(), last.getDate()]).toEqual([1, 0, 4]);
  });

  it('stands every tree at zero and says which notes are new', () => {
    const planted = (id: string, area: string, day: string) =>
      node(id, { areas: [area], createdAt: { toDate: () => new Date(day) } } as unknown as Partial<BrainNode>);
    const garden = widgetGarden([
      planted('old', 'research', '2026-01-05'), planted('new', 'research', '2026-12-23'), planted('walk', 'health', '2026-02-01'),
    ], '2026-12-24');
    expect(garden.map(({ area, total, fresh }) => ({ area, total, fresh }))).toEqual([
      { area: 'research', total: 2, fresh: 1 }, { area: 'health', total: 1, fresh: 0 },
    ]);
    for (const tree of garden) {
      expect(tree.wood.slice(0, 2).map(Math.abs)).toEqual([0, 0]);
      expect([tree.wood.length % 7, tree.fruit.length]).toEqual([0, tree.total * 4]);
    }
  });
});
