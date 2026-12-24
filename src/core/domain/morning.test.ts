import { describe, expect, it } from 'vitest';

import { deckAreas, deckFrom, goalCardsTickId, readOn, readStreak } from '@/core/domain/morning';
import type { BrainNode } from '@/types/node';
import type { BrainEvent } from '@/types/event';

const node = (over: Partial<BrainNode> & { id: string; title: string }): BrainNode =>
  ({
    type: 'project',
    areas: ['career'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: null,
    updatedAt: null,
    ...over,
  }) as BrainNode;

const tick = (date: string): BrainEvent =>
  ({
    id: goalCardsTickId(date),
    kind: 'habit_tick',
    date,
    nodeId: 'habit_goal_cards',
    areas: [],
    meta: {},
  }) as unknown as BrainEvent;

describe('deckFrom', () => {
  it('takes the pinned nodes and leaves the rest', () => {
    const deck = deckFrom([
      node({ id: 'a', title: 'Pinned', pinned: true }),
      node({ id: 'b', title: 'Not pinned' }),
    ]);
    expect(deck.map((n) => n.id)).toEqual(['a']);
  });

  it('never shows an archived card, pinned or not', () => {
    const deck = deckFrom([node({ id: 'a', title: 'Old goal', pinned: true, archived: true })]);
    expect(deck).toEqual([]);
  });

  it('orders by priority, then title — the same order every morning', () => {
    const deck = deckFrom([
      node({ id: 'c', title: 'Zebra', pinned: true, priority: 'high' }),
      node({ id: 'd', title: 'Apple', pinned: true, priority: 'high' }),
      node({ id: 'e', title: 'Middle', pinned: true, priority: 'medium' }),
      node({ id: 'f', title: 'None' , pinned: true }),
      node({ id: 'g', title: 'Low', pinned: true, priority: 'low' }),
    ]);
    expect(deck.map((n) => n.id)).toEqual(['d', 'c', 'e', 'g', 'f']);
  });

  it('does not mutate the array it was given', () => {
    const nodes = [
      node({ id: 'a', title: 'B', pinned: true, priority: 'low' }),
      node({ id: 'b', title: 'A', pinned: true, priority: 'high' }),
    ];
    deckFrom(nodes);
    expect(nodes.map((n) => n.id)).toEqual(['a', 'b']);
  });
});

describe('readOn', () => {
  it('recognises the deterministic tick for the day', () => {
    expect(readOn([tick('2026-08-18')], '2026-08-18')).toBe(true);
    expect(readOn([tick('2026-08-17')], '2026-08-18')).toBe(false);
    expect(readOn([], '2026-08-18')).toBe(false);
  });
});

describe('deckAreas', () => {
  it('unions the deck areas, keeping each once', () => {
    expect(
      deckAreas([
        node({ id: 'a', title: 'A', areas: ['career', 'research'] }),
        node({ id: 'b', title: 'B', areas: ['research', 'health'] }),
      ]),
    ).toEqual(['career', 'research', 'health']);
  });

  it('is empty for an empty deck', () => {
    expect(deckAreas([])).toEqual([]);
  });
});

describe('readStreak', () => {
  const days = ['2026-08-18', '2026-08-17', '2026-08-16', '2026-08-15'];

  it('counts back from today when today is done', () => {
    expect(readStreak([tick('2026-08-18'), tick('2026-08-17')], days)).toBe(2);
  });

  it('keeps yesterday-and-back alive before you have read today', () => {
    // 7am, deck unread. Yesterday and the day before still count — saying "0"
    // here would be a lie about days that were kept.
    expect(readStreak([tick('2026-08-17'), tick('2026-08-16')], days)).toBe(2);
  });

  it('stops at the first missed morning', () => {
    expect(readStreak([tick('2026-08-18'), tick('2026-08-16')], days)).toBe(1);
  });

  it('is zero with nothing logged, and with no days to look at', () => {
    expect(readStreak([], days)).toBe(0);
    expect(readStreak([tick('2026-08-18')], [])).toBe(0);
  });

  it('ignores ticks belonging to other habits', () => {
    const other = { ...tick('2026-08-18'), id: 'tick_habit_gym_2026-08-18', nodeId: 'habit_gym' };
    expect(readStreak([other as BrainEvent], days)).toBe(0);
  });
});
