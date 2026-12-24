import { describe, expect, it } from 'vitest';

import { buildGraph, defaultRel, sharingEdges, suggestLinks } from '@/core/domain/graph';
import { recogniseLink, titleFromLink } from '@/core/domain/links';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';

/** A node with only the fields a test cares about; the rest are plausible. */
function node(id: string, over: Partial<BrainNode> = {}): BrainNode {
  return {
    id,
    type: 'note',
    title: id,
    areas: ['admin'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: new Date() as unknown as BrainNode['createdAt'],
    updatedAt: new Date() as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

const edge = (from: string, to: string, over: Partial<Edge> = {}): Edge => ({
  id: `${from}__relates_to__${to}`,
  from,
  to,
  rel: 'relates_to',
  weight: 1,
  confidence: 'explicit',
  createdAt: new Date() as unknown as Edge['createdAt'],
  ...over,
});

describe('buildGraph', () => {
  it('counts degree in both directions and finds the orphans', () => {
    const g = buildGraph(
      [node('a'), node('b'), node('c'), node('lonely')],
      [edge('a', 'b'), edge('c', 'a')],
    );
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    expect(byId.get('a')?.degree).toBe(2);
    expect(byId.get('b')?.degree).toBe(1);
    expect(byId.get('lonely')?.degree).toBe(0);
    expect(g.orphans.map((o) => o.id)).toEqual(['lonely']);
  });

  it('drops edges whose other end has been filtered out', () => {
    // This is the filtered-view case: hiding `b` must not leave a line to
    // nowhere, and must not count toward `a`'s degree either.
    const g = buildGraph([node('a')], [edge('a', 'b')]);
    expect(g.edges).toHaveLength(0);
    expect(g.nodes[0]?.degree).toBe(0);
    expect(g.orphans).toHaveLength(1);
  });

  it('records neighbours symmetrically regardless of edge direction', () => {
    const g = buildGraph([node('a'), node('b')], [edge('a', 'b', { rel: 'requires' })]);
    expect([...(g.neighbours.get('b') ?? [])]).toEqual(['a']);
    expect([...(g.neighbours.get('a') ?? [])]).toEqual(['b']);
  });

  it('marks outgoing shared nodes only when they have readers', () => {
    const g = buildGraph([
      node('shared', { readers: ['al', 'bo'], editors: ['al'] }),
      node('private'),
    ], []);
    expect(g.nodes.find(({ id }) => id === 'shared')).toMatchObject({ sharing: 'outgoing', shareCount: 2 });
    expect(g.nodes.find(({ id }) => id === 'private')?.sharing).toBeUndefined();
  });

  it('namespaces incoming nodes and derives only their known project links', () => {
    const own = node('n');
    const project = { ...node('p'), ownerUid: 'other' };
    const incoming = { ...node('n'), ownerUid: 'other', sharedVia: 'p' };
    const derived = sharingEdges([project, incoming]);
    const g = buildGraph([own, project, incoming], derived);
    expect(g.nodes.map(({ id }) => id)).toEqual(['n', 'other:p', 'other:n']);
    expect(derived).toHaveLength(1);
    expect(g.edges[0]).toMatchObject({ source: 'other:n', target: 'other:p' });
    expect(g.nodes.find(({ id }) => id === 'other:n')).toMatchObject({
      sharing: 'incoming',
      documentId: 'n',
      ownerUid: 'other',
      degree: 1,
    });
    expect(sharingEdges([project])).toEqual([]);
  });
});

describe('suggestLinks', () => {
  const me = node('me', {
    type: 'person',
    tags: ['ai-safety'],
    fields: { institution: 'Max Planck Institute', researchArea: 'AI Safety' },
  });

  it('proposes a shared institution and says so', () => {
    const other = node('them', {
      type: 'application',
      fields: { university: 'Max Planck Institute' },
    });
    const [top] = suggestLinks(me, [me, other], new Set(['me']));
    expect(top?.node.id).toBe('them');
    expect(top?.reason).toContain('Max Planck');
  });

  it('never proposes something already linked, or the node itself', () => {
    const other = node('them', { fields: { institution: 'Max Planck Institute' } });
    expect(suggestLinks(me, [me, other], new Set(['me', 'them']))).toHaveLength(0);
  });

  it('never proposes an archived node', () => {
    const other = node('them', {
      archived: true,
      fields: { institution: 'Max Planck Institute' },
    });
    expect(suggestLinks(me, [me, other], new Set(['me']))).toHaveLength(0);
  });

  it('does not propose on a shared area alone', () => {
    // Every node has an area; suggesting on that would propose the whole
    // database and the list would be worthless.
    const other = node('them', { areas: ['admin'] });
    expect(suggestLinks(me, [me, other], new Set(['me']))).toHaveLength(0);
  });

  it('ranks a shared institution above a single shared tag', () => {
    const strong = node('strong', { fields: { institution: 'Max Planck Institute' } });
    const weak = node('weak', { tags: ['ai-safety'] });
    const out = suggestLinks(me, [me, weak, strong], new Set(['me']));
    expect(out.map((s) => s.node.id)).toEqual(['strong', 'weak']);
  });

  it('honours the limit', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      node(`n${String(i)}`, { tags: ['ai-safety'] }),
    );
    expect(suggestLinks(me, [me, ...many], new Set(['me']))).toHaveLength(5);
  });
});

describe('defaultRel', () => {
  it('picks the relation the pair almost always means', () => {
    expect(defaultRel('person', 'application')).toBe('advises');
    expect(defaultRel('application', 'document')).toBe('requires');
    expect(defaultRel('paper', 'person')).toBe('authored_by');
    expect(defaultRel('task', 'project')).toBe('part_of');
  });

  it('falls back to relates_to for a pair with no convention', () => {
    expect(defaultRel('book', 'watch')).toBe('relates_to');
  });
});

describe('titleFromLink', () => {
  const title = (url: string): string => {
    const link = recogniseLink(url);
    if (!link) throw new Error(`not a link: ${url}`);
    return titleFromLink(link);
  };

  it('turns a slug into a sentence', () => {
    expect(title('https://astralcodexten.substack.com/p/the-case-against-hypnosis')).toBe(
      'The case against hypnosis',
    );
    expect(title('https://example.com/blog/why-rust-is-fast.html')).toBe('Why rust is fast');
  });

  it('keeps the canonical name where one exists', () => {
    expect(title('https://arxiv.org/abs/2401.01234')).toBe('arXiv:2401.01234');
    expect(title('https://github.com/octocat/hello-world')).toBe('octocat/hello-world');
    expect(title('https://x.com/karpathy/status/1')).toBe('@karpathy');
  });

  it('skips id-shaped path segments and finds the words', () => {
    expect(title('https://example.com/2024/03/14/the-real-title')).toBe('The real title');
    expect(title('https://example.com/posts/9f8e7d6c5b4a/a-good-read')).toBe('A good read');
  });

  it('names it after the source rather than inventing one when the path is opaque', () => {
    expect(title('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('YouTube · dQw4w9WgXcQ');
    expect(title('https://example.com')).toBe('example.com');
  });

  it('decodes escaped characters', () => {
    expect(title('https://example.com/caf%C3%A9-notes')).toBe('Café notes');
  });
});
