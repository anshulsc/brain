import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reviewArea, TREND_WEEKS } from '@/core/domain/area';
import type { BrainNode } from '@/types/node';
import type { BrainEvent } from '@/types/event';
import type { Edge } from '@/types/edge';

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
    areas: ['research'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: NOW as unknown as BrainNode['createdAt'],
    updatedAt: NOW as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

function edge(from: string, to: string): Edge {
  return {
    id: `${from}__relates_to__${to}`,
    from,
    to,
    rel: 'relates_to',
    weight: 1,
    confidence: 'explicit',
    createdAt: NOW as unknown as Edge['createdAt'],
  };
}

describe('reviewArea', () => {
  it('buckets nodes by state and excludes archived ones', () => {
    const nodes = [
      node({ id: 'a', status: 'active' }),
      node({ id: 'b', status: 'done' }),
      node({ id: 'c' }), // no status — waiting
      node({ id: 'd', archived: true, status: 'active' }),
      node({ id: 'e', areas: ['money'], status: 'active' }), // another area
    ];

    const review = reviewArea('research', nodes, [], []);
    expect(review.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c']);
    expect(review.active.map((n) => n.id)).toEqual(['a']);
    expect(review.done.map((n) => n.id)).toEqual(['b']);
    expect(review.waiting.map((n) => n.id)).toEqual(['c']);
  });

  it('counts neighbours by shared tag and by crossing edge', () => {
    const nodes = [
      node({ id: 'a', areas: ['research', 'career'] }),
      node({ id: 'b', areas: ['research'] }),
      node({ id: 'far', areas: ['health'] }),
    ];

    const review = reviewArea('research', nodes, [], [edge('b', 'far')]);
    const byArea = new Map(review.neighbours.map((n) => [n.area, n]));

    expect(byArea.get('career')?.shared).toBe(1);
    expect(byArea.get('career')?.via).toBe('1 tagged both');
    expect(byArea.get('health')?.via).toBe('1 linked');
    // The area never lists itself, however many of its own nodes are linked.
    expect(byArea.has('research')).toBe(false);
  });

  it('returns one trend bucket per week, zeroes included', () => {
    const old: BrainEvent = {
      id: 'e1',
      kind: 'mood',
      date: '2026-08-10',
      areas: ['research'],
      meta: {},
      at: NOW as unknown as BrainEvent['at'],
      createdAt: NOW as unknown as BrainEvent['createdAt'],
    };

    const review = reviewArea('research', [], [old], []);
    expect(review.trend).toHaveLength(TREND_WEEKS);
    expect(review.trend.at(-1)?.week).toBe('2026-08-10');
    expect(review.trend.at(-1)?.count).toBe(1);
    expect(review.trend[0]?.count).toBe(0);
  });

  it('reports how long the area has been quiet, and null when it is empty', () => {
    const stale = new Date('2026-08-01T12:00:00Z');
    const review = reviewArea(
      'research',
      [node({ updatedAt: stale as unknown as BrainNode['updatedAt'] })],
      [],
      [],
    );
    expect(review.quietFor).toBe(14);
    expect(reviewArea('research', [], [], []).quietFor).toBeNull();
  });
});
