import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EASE_FACTOR,
  MIN_EASE_FACTOR,
  buildRecallQueue,
  previewNextIntervals,
  readSpacedRepetitionState,
  reviewCard,
  writeSpacedRepetitionFields,
} from '@/core/domain/spacedRepetition';
import { FIELDS_BY_TYPE } from '@/core/data/schema';
import type { BrainNode } from '@/types/node';

const stamp = new Date('2026-08-16T12:00:00Z');

function makeNode(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'n1',
    type: 'paper',
    title: 'Untitled',
    areas: ['research'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: stamp as unknown as BrainNode['createdAt'],
    updatedAt: stamp as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

describe('spacedRepetition SM-2 scheduler', () => {
  it('progresses intervals on good/easy ratings and resets on lapse', () => {
    const first = reviewCard(null, 'good', '2026-08-01');
    expect(first.reps).toBe(1);
    expect(first.intervalDays).toBe(1);
    expect(first.easeFactor).toBe(DEFAULT_EASE_FACTOR);
    expect(first.nextReviewAt).toBe('2026-08-02');

    const second = reviewCard(first, 'good', '2026-08-02');
    expect(second.reps).toBe(2);
    expect(second.intervalDays).toBe(6);
    expect(second.nextReviewAt).toBe('2026-08-08');

    const third = reviewCard(second, 'good', '2026-08-08');
    expect(third.reps).toBe(3);
    expect(third.intervalDays).toBe(15); // round(6 * 2.5)
    expect(third.nextReviewAt).toBe('2026-08-23');

    const easy = reviewCard(third, 'easy', '2026-08-23');
    expect(easy.easeFactor).toBeGreaterThan(DEFAULT_EASE_FACTOR);
    expect(easy.intervalDays).toBeGreaterThan(Math.round(15 * 2.5));

    const lapsed = reviewCard(easy, 'again', '2026-09-01');
    expect(lapsed.reps).toBe(0);
    expect(lapsed.intervalDays).toBe(1);
    expect(lapsed.lapses).toBe(1);
    expect(lapsed.nextReviewAt).toBe('2026-09-02');
  });

  it('never drops ease factor below MIN_EASE_FACTOR', () => {
    let state = reviewCard(null, 'again', '2026-08-01');
    for (let i = 0; i < 20; i += 1) {
      state = reviewCard(state, 'again', '2026-08-02');
    }
    expect(state.easeFactor).toBe(MIN_EASE_FACTOR);
  });

  it('previews next intervals and roundtrips through node fields', () => {
    const preview = previewNextIntervals(null, '2026-08-01');
    expect(preview).toEqual({ again: 1, hard: 1, good: 1, easy: 4 });

    const reviewed = reviewCard(null, 'easy', '2026-08-01');
    const fields = writeSpacedRepetitionFields({ doi: '10.1234/test' }, reviewed);
    const n = makeNode({ fields });
    expect(readSpacedRepetitionState(n)).toEqual(reviewed);
    expect(n.fields.doi).toBe('10.1234/test');
  });

  it('rejects malformed persisted state and impossible review dates', () => {
    expect(
      readSpacedRepetitionState(
        makeNode({
          fields: { sr: { reps: 1.5, intervalDays: 1, easeFactor: 2.5, lapses: 0, nextReviewAt: '2026-08-20' } },
        }),
      ),
    ).toBeNull();
    expect(
      readSpacedRepetitionState(
        makeNode({
          fields: { sr: { reps: 1, intervalDays: 1, easeFactor: 2.5, lapses: 0, nextReviewAt: '2026-02-30' } },
        }),
      ),
    ).toBeNull();
    expect(() => reviewCard(null, 'good', '2026-02-30')).toThrow(/Invalid calendar date/);
  });

  it('survives all eligible per-type write validators and rejects invalid persisted fields', () => {
    const reviewed = reviewCard(null, 'good', '2026-08-01');
    const fields = writeSpacedRepetitionFields({}, reviewed);
    for (const type of ['paper', 'book', 'note', 'idea'] as const) {
      const result = FIELDS_BY_TYPE[type].safeParse(fields);
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.sr).toEqual(reviewed);
    }
    expect(
      FIELDS_BY_TYPE.note.safeParse({ sr: { ...reviewed, intervalDays: 0 } }).success,
    ).toBe(false);
  });

  it('sorts due queue by overdue days descending, then priority, then ease, followed by capped new cards', () => {
    const today = '2026-08-20';
    const nodes: BrainNode[] = [
      makeNode({
        id: 'future',
        title: 'Future Paper',
        fields: { sr: { reps: 2, intervalDays: 6, easeFactor: 2.5, lapses: 0, nextReviewAt: '2026-08-25' } },
      }),
      makeNode({
        id: 'due-today-easy',
        title: 'Due Today Easy',
        fields: { sr: { reps: 2, intervalDays: 6, easeFactor: 2.6, lapses: 0, nextReviewAt: '2026-08-20' } },
      }),
      makeNode({
        id: 'due-today-hard',
        title: 'Due Today Hard',
        fields: { sr: { reps: 2, intervalDays: 6, easeFactor: 1.5, lapses: 2, nextReviewAt: '2026-08-20' } },
      }),
      makeNode({
        id: 'overdue',
        title: 'Overdue Paper',
        fields: { sr: { reps: 1, intervalDays: 1, easeFactor: 2.5, lapses: 0, nextReviewAt: '2026-08-15' } },
      }),
      makeNode({ id: 'new-1', type: 'note', title: 'Pinned Unseen', pinned: true }),
      makeNode({ id: 'new-2', type: 'idea', title: 'Regular Unseen' }),
      makeNode({ id: 'task-skip', type: 'task', title: 'Ineligible Task' }),
      makeNode({ id: 'arch-skip', type: 'paper', title: 'Archived Paper', archived: true }),
    ];

    const queue = buildRecallQueue(nodes, today, { includeNew: true, maxNew: 1 });
    expect(queue.map((q) => q.node.id)).toEqual([
      'overdue',
      'due-today-hard',
      'due-today-easy',
      'new-1',
    ]);
    expect(queue[0]?.overdueDays).toBe(5);
    expect(queue[3]?.isNew).toBe(true);
  });
});
