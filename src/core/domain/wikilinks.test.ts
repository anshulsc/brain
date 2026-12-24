import { describe, expect, it } from 'vitest';

import {
  completeWikilink,
  convertMentionToWikilink,
  diffWikilinkEdges,
  filterWikilinkTargets,
  findExplicitBacklinks,
  findUnlinkedMentions,
  findWikilinkTrigger,
  parseWikilinks,
  resolveWikilinkTarget,
} from '@/core/domain/wikilinks';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';

const stamp = new Date('2026-08-16T12:00:00Z');

function makeNode(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'n1',
    type: 'note',
    title: 'Test Note',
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

function makeEdge(over: Partial<Edge> = {}): Edge {
  return {
    id: 'a__relates_to__b',
    from: 'a',
    to: 'b',
    rel: 'relates_to',
    weight: 1,
    confidence: 'explicit',
    createdAt: stamp as unknown as Edge['createdAt'],
    ...over,
  };
}

describe('parseWikilinks', () => {
  it('parses plain, aliased, and heading wikilinks while ignoring fenced and inline code', () => {
    const md = [
      'See [[Seatbelt Sandbox]] and [[SQLite WAL|WAL mode]] plus [[Graph Model#Layout|graph layout]].',
      'Ignore inline `[[Inline Code]]` and ``[[Double Tick]]``.',
      '```ts',
      'const fake = "[[Fenced Backtick]]";',
      '```',
      '~~~markdown',
      '[[Fenced Tilde]]',
      '~~~',
      'After fence: [[Real Link]].',
    ].join('\n');

    const parsed = parseWikilinks(md);
    expect(parsed.map((w) => ({ target: w.target, alias: w.alias, heading: w.heading }))).toEqual([
      { target: 'Seatbelt Sandbox', alias: undefined, heading: undefined },
      { target: 'SQLite WAL', alias: 'WAL mode', heading: undefined },
      { target: 'Graph Model', alias: 'graph layout', heading: 'Layout' },
      { target: 'Real Link', alias: undefined, heading: undefined },
    ]);
  });

  it('ignores empty brackets and multiline brackets', () => {
    expect(parseWikilinks('[[]] [[   ]] [[|alias]] [[line1\nline2]]')).toEqual([]);
  });
});

describe('resolveWikilinkTarget & diffWikilinkEdges', () => {
  const nodes = [
    makeNode({ id: 'n-src', title: 'Architecture Overview' }),
    makeNode({ id: 'n-sb', title: 'Seatbelt Sandbox' }),
    makeNode({ id: 'n-wal', title: 'SQLite WAL' }),
    makeNode({ id: 'n-old', title: 'Seatbelt Sandbox', archived: true }),
  ];

  it('resolves by ID first and case-insensitive exact title preferring non-archived', () => {
    expect(resolveWikilinkTarget('n-wal', nodes)?.id).toBe('n-wal');
    expect(resolveWikilinkTarget('seatbelt sandbox', nodes)?.id).toBe('n-sb');
    expect(resolveWikilinkTarget('Missing Node', nodes)).toBeNull();
  });

  it('computes idempotent edge diffs across symmetric directions and dedupes duplicates', () => {
    const body =
      'Uses [[Seatbelt Sandbox]], [[seatbelt sandbox|SB]], [[n-wal]], [[Architecture Overview]], and [[Future Spec]].';

    const existingEdges: Edge[] = [
      // Existing symmetric edge stored in the reverse direction!
      makeEdge({ id: 'n-sb__relates_to__n-src', from: 'n-sb', to: 'n-src', rel: 'relates_to' }),
    ];

    const diff = diffWikilinkEdges('n-src', body, nodes, existingEdges);
    expect(diff.existing).toEqual(['n-sb']);
    expect(diff.toCreate).toEqual([
      { id: 'n-src__relates_to__n-wal', from: 'n-src', to: 'n-wal', rel: 'relates_to' },
    ]);
    expect(diff.unresolved.map((u) => u.target)).toEqual(['Future Spec']);
  });
});

describe('findExplicitBacklinks & findUnlinkedMentions', () => {
  it('finds unlinked mentions with word boundaries and converts them cleanly', () => {
    const target = makeNode({ id: 'n-chinchilla', title: 'Chinchilla' });
    const nodes = [
      target,
      makeNode({
        id: 'n-mention',
        title: 'Compute Optimal Training',
        body: 'Earlier experiments compared chinchilla scaling against GPT-3.',
      }),
      makeNode({
        id: 'n-linked',
        title: 'Already Linked',
        body: 'We already linked [[Chinchilla]] in this paragraph.',
      }),
      makeNode({
        id: 'n-code',
        title: 'Code Only',
        body: 'Run `chinchilla --dry-run` locally.',
      }),
      makeNode({
        id: 'n-subword',
        title: 'Subword Only',
        body: 'The word Chinchillas is plural and should not false-match.',
      }),
    ];

    const mentions = findUnlinkedMentions(target, nodes);
    expect(mentions).toHaveLength(1);
    expect(mentions[0]?.node.id).toBe('n-mention');
    expect(mentions[0]?.matchText).toBe('chinchilla');
    expect(mentions[0]?.excerpt).toContain('chinchilla scaling');

    const converted = convertMentionToWikilink(
      nodes[1]?.body ?? '',
      mentions[0] as NonNullable<(typeof mentions)[number]>,
      target.title,
    );
    expect(converted).toBe('Earlier experiments compared [[Chinchilla|chinchilla]] scaling against GPT-3.');

    const backlinks = findExplicitBacklinks(target, nodes, []);
    expect(backlinks.map((b) => b.node.id)).toEqual(['n-linked']);
    expect(backlinks[0]?.excerpt).toContain('[[Chinchilla]]');
  });

  it('keeps backlink excerpts within the paragraph containing the link', () => {
    const target = makeNode({ id: 'target', title: 'Target' });
    const source = makeNode({
      id: 'source',
      title: 'Source',
      body: 'An unrelated first paragraph.\n\nContext before [[Target]] and after.\n\nAnother paragraph.',
    });
    const backlinks = findExplicitBacklinks(target, [target, source], []);
    expect(backlinks[0]?.excerpt).toBe('Context before [[Target]] and after.');
  });

  it('does not rewrite the input when a mention offset is stale', () => {
    const body = 'A newer draft moved Chinchilla somewhere else.';
    const stale = { start: 0, end: 10, matchText: 'Chinchilla' };
    expect(convertMentionToWikilink(body, stale, 'Chinchilla')).toBe(body);
  });
});

describe('wikilink autocomplete', () => {
  it('tracks an unfinished link at the cursor but excludes code and closed links', () => {
    const markdown = 'Before [[Sea\n`[[Code]]`\n';
    expect(findWikilinkTrigger(markdown, 12)).toEqual({ start: 7, end: 12, query: 'Sea' });
    expect(findWikilinkTrigger(markdown, 19)).toBeNull();
    expect(findWikilinkTrigger('Already [[Done]]', 16)).toBeNull();
    expect(findWikilinkTrigger('```\n[[Code', 10)).toBeNull();
  });

  it('filters titles and types case-insensitively, excluding archived nodes', () => {
    const nodes = [
      makeNode({ id: 'one', title: 'SQLite WAL', type: 'note' }),
      makeNode({ id: 'two', title: 'Research plan', type: 'project' }),
      makeNode({ id: 'old', title: 'SQLite old', archived: true }),
    ];
    expect(filterWikilinkTargets(nodes, 'sqlite').map((node) => node.id)).toEqual(['one']);
    expect(filterWikilinkTargets(nodes, 'PROJECT').map((node) => node.id)).toEqual(['two']);
  });

  it('replaces only the unfinished trigger and restores a stable caret', () => {
    const body = 'Use [[sql in this paragraph.';
    const completed = completeWikilink(body, 9, 'SQLite WAL');
    expect(completed).toEqual({ markdown: 'Use [[SQLite WAL]] in this paragraph.', cursor: 18 });
    expect(completeWikilink('[[sql]]', 5, 'SQLite WAL')).toEqual({
      markdown: '[[SQLite WAL]]',
      cursor: 14,
    });
    expect(completeWikilink('`[[sql`', 6, 'SQLite WAL')).toBeNull();
  });
});
