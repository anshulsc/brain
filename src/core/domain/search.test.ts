import { describe, expect, it } from 'vitest';

import {
  parseSearchQuery,
  searchCaptures,
  searchNodes,
  withinEditDistance1,
} from '@/core/domain/search';
import type { BrainNode } from '@/types/node';
import type { Capture } from '@/types/event';

const stamp = new Date('2026-08-16T12:00:00Z');

function node(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'n1',
    type: 'note',
    title: 'Test note',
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

describe('searchNodes', () => {
  it('ranks a title prefix above a title hit above a body hit', () => {
    const nodes = [
      node({ id: 'body', title: 'Unrelated', body: 'a long note mentioning transformers' }),
      node({ id: 'mid', title: 'On transformers and scale' }),
      node({ id: 'start', title: 'Transformers' }),
    ];

    expect(searchNodes(nodes, 'transformers').map((h) => h.node.id)).toEqual([
      'start',
      'mid',
      'body',
    ]);
  });

  it('reaches into typed fields — the thing titles alone could never answer', () => {
    const person = node({
      id: 'p1',
      type: 'person',
      title: 'Matthias Bethge',
      fields: { institution: 'University of Tübingen' },
    });

    const [hit] = searchNodes([person], 'tübingen');
    expect(hit?.node.id).toBe('p1');
    expect(hit?.context).toBe('institution: University of Tübingen');
  });

  it('explains a body hit with the text around it, and a title hit with nothing', () => {
    const nodes = [
      node({ id: 'b', title: 'Reading list', body: 'x'.repeat(60) + ' scaling laws matter' }),
      node({ id: 't', title: 'Scaling laws' }),
    ];

    const hits = searchNodes(nodes, 'scaling');
    expect(hits.find((h) => h.node.id === 't')?.context).toBeUndefined();

    const body = hits.find((h) => h.node.id === 'b')?.context ?? '';
    expect(body).toContain('scaling laws');
    expect(body.startsWith('…')).toBe(true);
  });

  it('is case-insensitive and returns nothing for an empty query', () => {
    const nodes = [node({ title: 'PhD Applications' })];
    expect(searchNodes(nodes, 'PHD')).toHaveLength(1);
    expect(searchNodes(nodes, '   ')).toHaveLength(0);
  });

  it('reports each node once, at its best rank', () => {
    const both = node({ id: 'x', title: 'Zettelkasten', body: 'more on zettelkasten' });
    const hits = searchNodes([both], 'zettelkasten');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.context).toBeUndefined();
  });

  it('supports multi-token AND matching across title, tags, and body', () => {
    const nodes = [
      node({
        id: 'match',
        title: 'Seatbelt Isolation',
        tags: ['macos'],
        body: 'Sandboxed git worktree execution with sqlite persistence.',
      }),
      node({
        id: 'partial',
        title: 'Seatbelt Isolation',
        body: 'No database mentioned here.',
      }),
    ];

    const hits = searchNodes(nodes, 'seatbelt sqlite');
    expect(hits.map((h) => h.node.id)).toEqual(['match']);
    expect(hits[0]?.context).toContain('sqlite');
  });

  it('supports exact quoted phrases and -exclusions', () => {
    const nodes = [
      node({
        id: 'exact',
        title: 'Scaling laws for neural LMs',
        body: 'Chinchilla optimal compute.',
      }),
      node({ id: 'split', title: 'Scaling and other laws', body: 'Not adjacent words.' }),
      node({ id: 'draft', title: 'Scaling laws draft', body: 'work in progress draft' }),
    ];

    const phraseHits = searchNodes(nodes, '"scaling laws" -draft');
    expect(phraseHits.map((h) => h.node.id)).toEqual(['exact']);
  });

  it('supports type:, area:, #tag, and status: operators', () => {
    const nodes = [
      node({
        id: 'p1',
        type: 'paper',
        title: 'Attention Is All You Need',
        areas: ['research'],
        tags: ['transformers', 'nlp'],
        status: 'reading',
      }),
      node({
        id: 't1',
        type: 'task',
        title: 'Read Attention paper',
        areas: ['craft'],
        tags: ['transformers'],
        status: 'todo',
      }),
      node({
        id: 'p2',
        type: 'paper',
        title: 'Mamba State Space',
        areas: ['research'],
        tags: ['ssm'],
        status: 'read',
      }),
    ];

    expect(
      searchNodes(nodes, 'type:paper area:research #transformers status:reading').map(
        (h) => h.node.id,
      ),
    ).toEqual(['p1']);

    expect(searchNodes(nodes, 'type:paper -status:read').map((h) => h.node.id)).toEqual(['p1']);
    expect(searchNodes(nodes, 'area:craft status:todo attention').map((h) => h.node.id)).toEqual([
      't1',
    ]);
  });

  it('tolerates single-character typos for tokens of 5+ characters while preferring exact hits', () => {
    const nodes = [
      node({ id: 'fuzzy', title: 'Transformer Architecture', body: 'Attention layers.' }),
      node({ id: 'other', title: 'Cooking Recipes', body: 'Pasta sauce.' }),
    ];

    expect(withinEditDistance1('transfrmer', 'transformer')).toBe(true);
    expect(withinEditDistance1('abc', 'xyz')).toBe(false);

    const hits = searchNodes(nodes, 'transfrmer');
    expect(hits.map((h) => h.node.id)).toEqual(['fuzzy']);
  });

  it('parses combined query operators accurately', () => {
    const q = parseSearchQuery('type:paper area:research #ml "scaling laws" -draft status:to_read');
    expect(q.types).toEqual(['paper']);
    expect(q.areas).toEqual(['research']);
    expect(q.tags).toEqual(['ml']);
    expect(q.phrases).toEqual(['scaling laws']);
    expect(q.excludeTerms).toEqual(['draft']);
    expect(q.statuses).toEqual(['to_read']);
  });
});

describe('searchCaptures', () => {
  it('finds untriaged text, supports exclusions, and puts a prefix match first', () => {
    const capture = (id: string, text: string): Capture => ({
      id,
      text,
      triaged: false,
      createdAt: stamp as unknown as Capture['createdAt'],
    });

    const hits = searchCaptures(
      [
        capture('a', 'read the Chinchilla paper'),
        capture('b', 'Chinchilla scaling'),
        capture('c', 'Chinchilla skipped draft'),
      ],
      'chinchilla -draft',
    );
    expect(hits.map((h) => h.capture.id)).toEqual(['b', 'a']);
  });
});
