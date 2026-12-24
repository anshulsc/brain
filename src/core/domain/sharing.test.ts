import { describe, expect, it } from 'vitest';

import { accessWork, roleOf } from '@/core/domain/sharing';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';

const node = (id: string, type: BrainNode['type'], extra: Partial<BrainNode> = {}): BrainNode =>
  ({ id, type, title: id, areas: ['craft'], tags: [], fields: {}, pinned: false, archived: false, ...extra }) as BrainNode;
const edge = (from: string, to: string): Edge =>
  ({ id: `${from}__about__${to}`, from, to, rel: 'about', weight: 1, confidence: 'explicit' }) as Edge;

describe('accessWork', () => {
  it('writes nothing when nothing is shared', () => {
    expect(accessWork([node('p', 'project'), node('n', 'note')], [edge('n', 'p')])).toEqual({
      patches: [],
      links: [],
    });
  });

  it('stamps a directly shared note with its readers and editors', () => {
    const work = accessWork([node('n', 'note', { shares: { bo: 'view', al: 'edit' } })], []);
    expect(work.patches).toEqual([{ id: 'n', readers: ['al', 'bo'], editors: ['al'], sharedVia: null }]);
  });

  it('carries a shared project to directly linked nodes in either edge direction', () => {
    const work = accessWork(
      [node('p', 'project', { shares: { al: 'edit' } }), node('n1', 'note'), node('n2', 'note'), node('loose', 'note')],
      [edge('n1', 'p'), edge('p', 'n2')],
    );
    expect(work.patches.map((patch) => patch.id)).toEqual(['p', 'n1', 'n2']);
    expect(work.patches[1]).toEqual({ id: 'n1', readers: ['al'], editors: ['al'], sharedVia: 'p' });
  });

  it('shares linked non-note nodes view-only without following links transitively', () => {
    const work = accessWork(
      [
        node('p', 'project', { shares: { al: 'edit' } }),
        node('task', 'task'),
        node('paper', 'paper'),
        node('downstream', 'note'),
        node('private', 'task'),
      ],
      [edge('task', 'p'), edge('p', 'paper'), edge('paper', 'downstream')],
    );
    expect(work.patches).toEqual([
      { id: 'p', readers: ['al'], editors: ['al'], sharedVia: null },
      { id: 'task', readers: ['al'], editors: null, sharedVia: 'p' },
      { id: 'paper', readers: ['al'], editors: null, sharedVia: 'p' },
    ]);
  });

  it('keeps the stronger role when a note is shared both ways', () => {
    const work = accessWork(
      [
        node('p', 'project', { shares: { al: 'view' }, readers: ['al'] }),
        node('n', 'note', { shares: { al: 'edit' } }),
      ],
      [edge('n', 'p')],
    );
    expect(work.patches).toEqual([{ id: 'n', readers: ['al'], editors: ['al'], sharedVia: 'p' }]);
  });

  it('withdraws access when the share or the link is gone', () => {
    const stale = { readers: ['al'], editors: ['al'], sharedVia: 'p' };
    const work = accessWork([node('p', 'project', { readers: ['al'] }), node('n', 'note', stale)], []);
    expect(work.patches).toEqual([
      { id: 'p', readers: null, editors: null, sharedVia: null },
      { id: 'n', readers: null, editors: null, sharedVia: null },
    ]);
  });

  it('is settled once the stored access matches', () => {
    const work = accessWork(
      [
        node('p', 'project', { shares: { al: 'view' }, readers: ['al'] }),
        node('n', 'note', { readers: ['al'], sharedVia: 'p' }),
      ],
      [edge('n', 'p')],
    );
    expect(work).toEqual({ patches: [], links: [] });
  });

  it('asks for the edge of a note a collaborator added, and keeps it shared meanwhile', () => {
    const project = node('p', 'project', { shares: { al: 'edit' }, readers: ['al'], editors: ['al'] });
    const added = node('n', 'note', { pendingLink: 'p', sharedVia: 'p', readers: ['al'], editors: ['al'] });
    expect(accessWork([project, added], [])).toEqual({ patches: [], links: [{ note: 'n', project: 'p' }] });
    expect(accessWork([project, added], [edge('n', 'p')]).links).toEqual([]);
  });
});

describe('roleOf', () => {
  it('reads the role from the derived lists', () => {
    const shared = node('n', 'note', { readers: ['al', 'bo'], editors: ['al'] });
    expect(roleOf(shared, 'al')).toBe('edit');
    expect(roleOf(shared, 'bo')).toBe('view');
    expect(roleOf(shared, 'cy')).toBeNull();
  });
});
