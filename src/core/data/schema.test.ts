/**
 * Schema contract tests covering every node type, status vocabulary,
 * per-type field schema, edge, event, and capture document shape.
 */
import { describe, expect, it } from 'vitest';

import {
  captureSchema,
  cloudNotebookSchema,
  edgeSchema,
  eventSchema,
  FIELDS_BY_TYPE,
  memberSchema,
  nodeSchema,
} from '@/core/data/schema';
import { NODE_TYPES, STATUS_BY_TYPE, type NodeType } from '@/types/node';

const now = new Date('2026-11-27T12:00:00Z');

const SAMPLE_NODES: Record<NodeType, Record<string, unknown>> = {
  course: {
    id: 'n-course',
    type: 'course',
    title: 'Distributed Systems',
    areas: ['learning'],
    tags: ['systems'],
    status: 'doing',
    fields: { instructor: 'R. Morris', platform: 'MIT', totalLectures: 20, lecturesDone: 8 },
    pinned: false,
    archived: false,
  },
  task: {
    id: 'n-task',
    type: 'task',
    title: 'Ship open-source release',
    areas: ['craft'],
    tags: ['release'],
    status: 'todo',
    priority: 'high',
    fields: { estimateMin: 60, energy: 'high', recurs: 'weekly' },
    pinned: true,
    archived: false,
  },
  habit: {
    id: 'n-habit',
    type: 'habit',
    title: 'Morning walk',
    areas: ['health'],
    tags: ['daily'],
    fields: { cadence: 'daily', target: 30, unit: 'min' },
    pinned: false,
    archived: false,
  },
  idea: {
    id: 'n-idea',
    type: 'idea',
    title: 'Local SQLite storage adapter',
    areas: ['craft'],
    tags: ['architecture'],
    status: 'explore',
    fields: { effort: 'medium', potential: 'high' },
    pinned: false,
    archived: false,
  },
  book: {
    id: 'n-book',
    type: 'book',
    title: 'Designing Data-Intensive Applications',
    areas: ['learning'],
    tags: ['databases'],
    status: 'reading',
    rating: 5,
    progress: 0.4,
    fields: { author: 'Martin Kleppmann', totalPages: 616, pagesRead: 250 },
    pinned: false,
    archived: false,
  },
  watch: {
    id: 'n-watch',
    type: 'watch',
    title: 'The Art of Code',
    areas: ['culture'],
    tags: ['talk'],
    status: 'to_watch',
    fields: { kind: 'doc', platform: 'YouTube', year: 2020 },
    pinned: false,
    archived: false,
  },
  project: {
    id: 'n-project',
    type: 'project',
    title: 'Brain Open Source',
    areas: ['craft'],
    tags: ['oss'],
    status: 'active',
    fields: { kind: 'coding', nextAction: 'Finalize docs', targetAt: '2026-12-15' },
    pinned: true,
    archived: false,
  },
  note: {
    id: 'n-note',
    type: 'note',
    title: 'Architecture principles',
    areas: ['craft', 'learning'],
    tags: ['notes'],
    body: '# Principles\n\nKeep modules small.',
    fields: { actionNeeded: false, reviewPeriod: '2026-11' },
    pinned: false,
    archived: false,
  },
  person: {
    id: 'n-person',
    type: 'person',
    title: 'Ada Lovelace',
    areas: ['people', 'research'],
    tags: ['research'],
    fields: {
      institution: 'Example Institute',
      role: 'Principal Investigator',
      homepage: 'https://example.com/ada',
      replied: true,
      fitScore: 9,
      deadline: '2026-12-01',
      requirements: ['CV', 'Statement'],
    },
    pinned: false,
    archived: false,
  },
  application: {
    id: 'n-application',
    type: 'application',
    title: 'Example Fellowship',
    areas: ['career'],
    tags: ['fellowship'],
    status: 'preparing',
    fields: {
      university: 'Example University',
      program: 'Computer Science',
      deadline: '2026-12-15',
      feePaid: false,
      outcome: 'pending',
    },
    pinned: false,
    archived: false,
  },
  paper: {
    id: 'n-paper',
    type: 'paper',
    title: 'Attention Is All You Need',
    areas: ['research'],
    tags: ['ml'],
    status: 'read',
    url: 'https://arxiv.org/abs/1706.03762',
    fields: { authors: ['Vaswani et al.'], year: 2017, venue: 'NeurIPS', relevance: 'high' },
    pinned: false,
    archived: false,
  },
  document: {
    id: 'n-document',
    type: 'document',
    title: 'Research Statement',
    areas: ['career'],
    tags: ['writing'],
    status: 'drafting',
    fields: { version: 'v2', lastEditedAt: '2026-11-20' },
    pinned: false,
    archived: false,
  },
  link: {
    id: 'n-link',
    type: 'link',
    title: 'TypeScript Handbook',
    areas: ['learning'],
    tags: ['ts'],
    status: 'saved',
    url: 'https://www.typescriptlang.org/docs/',
    fields: { kind: 'article', platform: 'Web' },
    pinned: false,
    archived: false,
  },
  ritual: {
    id: 'n-ritual',
    type: 'ritual',
    title: 'Deep work block',
    areas: ['self'],
    tags: ['schedule'],
    fields: { day: 1, slot: 'morning', blockStart: '09:00', blockEnd: '11:00' },
    pinned: false,
    archived: false,
  },
  area: {
    id: 'n-area',
    type: 'area',
    title: 'Craft & Engineering',
    areas: ['craft'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
  },
};

const stamped = (o: Record<string, unknown>) => ({
  ...o,
  createdAt: now,
  updatedAt: now,
  at: now,
});

describe('node schemas across all declared node types', () => {
  it('covers every declared NodeType with valid base and per-type field schemas', () => {
    for (const type of NODE_TYPES) {
      const sample = SAMPLE_NODES[type];
      expect(nodeSchema.safeParse(stamped(sample)).success, `nodeSchema failed for ${type}`).toBe(true);
      expect(
        FIELDS_BY_TYPE[type].safeParse(sample.fields).success,
        `FIELDS_BY_TYPE failed for ${type}`,
      ).toBe(true);

      const vocab: readonly string[] = STATUS_BY_TYPE[type];
      if (typeof sample.status === 'string' && vocab.length > 0) {
        expect(vocab).toContain(sample.status);
      }
    }
  });

  it('rejects malformed nodes and out-of-range fields', () => {
    expect(nodeSchema.safeParse(stamped({ id: 'bad', type: 'note', title: '' })).success).toBe(false);
    expect(
      nodeSchema.safeParse(stamped({ ...SAMPLE_NODES.note, areas: [] })).success,
    ).toBe(false);
    expect(FIELDS_BY_TYPE.habit.safeParse({}).success).toBe(false);
    expect(FIELDS_BY_TYPE.person.safeParse({ fitScore: 15 }).success).toBe(false);
    expect(FIELDS_BY_TYPE.ritual.safeParse({ day: 9, slot: 'morning' }).success).toBe(false);
  });
});

describe('edge, event, capture, notebook, and member schemas', () => {
  it('validates edges, events, captures, cloud notebooks, and members', () => {
    expect(
      edgeSchema.safeParse(
        stamped({
          id: 'e1',
          from: 'n-task',
          to: 'n-project',
          rel: 'part_of',
          weight: 1,
          confidence: 'explicit',
        }),
      ).success,
    ).toBe(true);

    expect(
      eventSchema.safeParse(
        stamped({
          id: 'ev1',
          kind: 'habit_tick',
          date: '2026-11-27',
          nodeId: 'n-habit',
          areas: ['health'],
          meta: {},
        }),
      ).success,
    ).toBe(true);

    expect(
      captureSchema.safeParse(
        stamped({
          id: 'cap1',
          text: 'Quick capture idea',
          guessedType: 'idea',
          guessedAreas: ['craft'],
          triaged: false,
        }),
      ).success,
    ).toBe(true);

    expect(
      cloudNotebookSchema.safeParse(
        stamped({
          id: 'nb1',
          name: 'architecture-notes',
          content: '# Notes',
          readers: ['u1'],
          editors: ['u1'],
          revision: 1,
        }),
      ).success,
    ).toBe(true);

    expect(
      memberSchema.safeParse(
        stamped({
          id: 'u1',
          username: 'demo',
          active: true,
        }),
      ).success,
    ).toBe(true);
  });

  it('rejects invalid dates and malformed notebook names', () => {
    expect(
      eventSchema.safeParse(
        stamped({ id: 'ev-bad', kind: 'habit', date: '27-11-2026', areas: [], meta: {} }),
      ).success,
    ).toBe(false);
    expect(
      cloudNotebookSchema.safeParse(
        stamped({ id: 'nb-bad', name: 'Bad Name!', content: 'x', readers: [], editors: [], revision: 1 }),
      ).success,
    ).toBe(false);
  });
});
