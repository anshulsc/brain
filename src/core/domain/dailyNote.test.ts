import { describe, expect, it } from 'vitest';

import {
  dailyNoteId,
  mergeDailyNoteBody,
  synthesizeDailyNote,
} from '@/core/domain/dailyNote';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

const day = '2026-08-18'; // Tuesday
const dayStamp = new Date(2026, 7, 18, 14, 0, 0);
const prevStamp = new Date(2026, 7, 10, 14, 0, 0);

function makeNode(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'n1',
    type: 'note',
    title: 'Untitled',
    areas: ['research'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: prevStamp as unknown as BrainNode['createdAt'],
    updatedAt: prevStamp as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

function makeEvent(over: Partial<BrainEvent> = {}): BrainEvent {
  return {
    id: 'e1',
    kind: 'session',
    date: day,
    at: dayStamp as unknown as BrainEvent['at'],
    areas: ['craft'],
    meta: {},
    createdAt: dayStamp as unknown as BrainEvent['createdAt'],
    ...over,
  };
}

describe('dailyNote', () => {
  it('generates deterministic daily_YYYY-MM-DD ids and rejects malformed dates', () => {
    expect(dailyNoteId('2026-08-18')).toBe('daily_2026-08-18');
    expect(() => dailyNoteId('08/18/2026')).toThrow(/Invalid daily note date/);
    expect(() => dailyNoteId('2026-02-30')).toThrow(/Invalid daily note date/);
  });

  it('synthesizes habits, focus sessions, completed tasks, health, and touched nodes', () => {
    const nodes: BrainNode[] = [
      makeNode({ id: 'h-meditate', type: 'habit', title: 'Meditate', fields: { cadence: 'daily' } }),
      makeNode({ id: 'h-run', type: 'habit', title: 'Run', fields: { cadence: 'weekdays' } }),
      makeNode({
        id: 't-done',
        type: 'task',
        title: 'Ship search upgrade',
        areas: ['craft'],
        status: 'done',
        completedAt: dayStamp as unknown as NonNullable<BrainNode['completedAt']>,
        updatedAt: dayStamp as unknown as BrainNode['updatedAt'],
      }),
      makeNode({
        id: 'p-paper',
        type: 'paper',
        title: 'Chinchilla Scaling Laws',
        areas: ['research'],
        updatedAt: dayStamp as unknown as BrainNode['updatedAt'],
      }),
      makeNode({
        id: 'daily_2026-08-18',
        type: 'note',
        title: '2026-08-18',
        updatedAt: dayStamp as unknown as BrainNode['updatedAt'],
      }),
    ];

    const events: BrainEvent[] = [
      makeEvent({ id: 'tick_h-meditate_2026-08-18', kind: 'habit_tick', nodeId: 'h-meditate' }),
      makeEvent({ id: 's1', kind: 'session', nodeId: 'p-paper', value: 45, unit: 'min' }),
      makeEvent({ id: 's2', kind: 'session', nodeId: 'p-paper', value: 30, unit: 'min' }),
      makeEvent({ id: 'sleep_2026-08-18', kind: 'sleep', value: 7.5, unit: 'h' }),
    ];

    const draft = synthesizeDailyNote({ date: day, nodes, events });

    expect(draft.id).toBe('daily_2026-08-18');
    expect(draft.title).toBe('2026-08-18');
    expect(draft.tags).toEqual(['daily']);
    expect(draft.areas).toContain('self');
    expect(draft.areas).toContain('craft');
    expect(draft.stats).toEqual({
      habitsDone: 1,
      habitsDue: 2,
      focusMinutes: 75,
      tasksCompleted: 1,
      nodesTouched: 1,
    });
    expect(draft.body).toContain('- [x] [[Meditate]]');
    expect(draft.body).toContain('- [ ] [[Run]]');
    expect(draft.body).toContain('[[Chinchilla Scaling Laws]] — 1h 15m');
    expect(draft.body).toContain('- [x] [[Ship search upgrade]]');
    expect(draft.body).toContain('Sleep: 7.5h');
    expect(draft.body).not.toContain('[[2026-08-18]]');
  });

  it('merges refreshed summary without erasing handwritten journal prose', () => {
    const initial = synthesizeDailyNote({ date: day, nodes: [], events: [] });
    const edited = `${initial.body}Deeply productive afternoon on the graph engine.`;

    const refreshed = synthesizeDailyNote({
      date: day,
      nodes: [makeNode({ id: 'n2', title: 'Fresh Note', updatedAt: dayStamp as unknown as BrainNode['updatedAt'] })],
      events: [],
    });

    const merged = mergeDailyNoteBody(edited, refreshed.generatedSection);
    expect(merged).toContain('[[Fresh Note]]');
    expect(merged).toContain('Deeply productive afternoon on the graph engine.');
  });
});
