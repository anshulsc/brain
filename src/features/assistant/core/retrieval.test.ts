import { describe, expect, it } from 'vitest';
import { deepRetrieve } from './retrieval';
import type { Snapshot } from './tools';
import type { BrainNode } from '@/types/node';

const node = (over: Partial<BrainNode> & Pick<BrainNode, 'id' | 'title'>): BrainNode =>
  ({
    type: 'note',
    areas: ['research'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    ...over,
  }) as BrainNode;

const snapshot: Snapshot = {
  nodes: [
    node({
      id: 'context',
      title: 'Context engineering',
      body: 'Use the smallest high-signal set of tokens.',
    }),
    node({
      id: 'evals',
      title: 'Harness evaluations',
      summary: 'Measure feedback loops and task success.',
      fields: { status: 'active' },
    }),
    node({ id: 'linked', title: 'Agent design notes', summary: 'Related design observations.' }),
    node({
      id: 'private',
      title: 'A researcher',
      fields: { email: 'private@example.org', institution: 'Example University' },
    }),
    node({ id: 'old', title: 'Old context draft', archived: true }),
  ],
  edges: [
    {
      id: 'edge',
      from: 'context',
      to: 'linked',
      rel: 'relates_to',
      weight: 1,
      confidence: 'explicit',
      createdAt: new Date() as unknown as Snapshot['edges'][number]['createdAt'],
    },
  ],
  captures: [],
  events: [],
};

describe('deep Brain retrieval', () => {
  it('fuses query rankings, returns excerpts and expands one graph hop', () => {
    const report = deepRetrieve(snapshot, ['context', 'feedback'], false);
    const matches = report.matches as {
      id: string;
      matched_queries: string[];
      evidence: unknown[];
    }[];
    expect(report.total_matches).toBe(2);
    expect(matches.map(({ id }) => id)).toEqual(['context', 'evals']);
    expect(matches[1]?.evidence[0]).toEqual({
      query: 'feedback',
      text: 'Measure feedback loops and task success.',
    });
    expect(matches[1]?.matched_queries).toEqual(['feedback']);
    expect(report.related).toEqual([
      {
        id: 'linked',
        type: 'note',
        title: 'Agent design notes',
        summary: 'Related design observations.',
        via: { node_id: 'context', relation: 'relates_to' },
      },
    ]);
    expect(JSON.stringify(report)).not.toContain('private@example.org');
    expect(JSON.stringify(report)).not.toContain('Old context draft');
  });

  it('deduplicates queries and can skip graph expansion', () => {
    const report = deepRetrieve(snapshot, ['context', 'context'], false, false, 1);
    expect(report.queries).toEqual(['context']);
    expect(report.related).toEqual([]);
    expect(report.matches).toHaveLength(1);
  });

  it('returns no invented matches for an absent term', () => {
    expect(deepRetrieve(snapshot, ['nonexistent'], false)).toMatchObject({
      total_matches: 0,
      matches: [],
      related: [],
    });
  });

  it('rejects an empty query set', () => {
    expect(() => deepRetrieve(snapshot, [], false)).toThrow('At least one');
  });
});
