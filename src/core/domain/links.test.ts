import { describe, expect, it } from 'vitest';

import { extractUrl, recogniseLink } from '@/core/domain/links';
import { fieldSpecsFor } from '@/core/data/fieldSpec';
import { NODE_TYPES } from '@/types/node';
import { FIELDS_BY_TYPE } from '@/core/data/schema';

/**
 * The recogniser is a table of regular expressions over other people's URL
 * schemes, which is exactly the kind of code that rots quietly. These are the
 * shapes that actually appear in the workbook plus the ones the owner asked
 * for by name — YouTube, Twitter/X, Substack.
 */
describe('recogniseLink', () => {
  const cases: [url: string, source: string | null, detail?: string][] = [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'YouTube', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ', 'YouTube', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/@veritasium', 'YouTube', '@veritasium'],
    ['https://twitter.com/karpathy/status/1', 'X', '@karpathy'],
    ['https://x.com/karpathy', 'X', '@karpathy'],
    ['https://astralcodexten.substack.com/p/a-post', 'Substack', 'astralcodexten'],
    ['https://arxiv.org/abs/2401.01234', 'arXiv', 'arXiv:2401.01234'],
    ['https://arxiv.org/pdf/2401.01234v2', 'arXiv', 'arXiv:2401.01234'],
    ['https://github.com/octocat/hello-world', 'GitHub', 'octocat/hello-world'],
    ['https://aclanthology.org/2023.acl-long.1/', 'ACL Anthology'],
    ['https://openreview.net/forum?id=abc', 'OpenReview'],
    ['https://www.nature.com/articles/x', 'Journal'],
    ['https://open.spotify.com/episode/abc', 'Spotify', 'episode'],
    ['https://www.reddit.com/r/MachineLearning/comments/x', 'Reddit', 'r/MachineLearning'],
    ['https://cs.stanford.edu/~someone', 'University', 'cs.stanford.edu'],
    ['https://www.cl.cam.ac.uk/~x', 'University', 'cl.cam.ac.uk'],
    ['https://example.com/some/page', null],
  ];

  for (const [url, source, detail] of cases) {
    it(`reads ${url}`, () => {
      const got = recogniseLink(url);
      expect(got).not.toBeNull();
      expect(got?.source?.label ?? null).toBe(source);
      if (detail !== undefined) expect(got?.detail).toBe(detail);
    });
  }

  it('rejects things that are not http urls', () => {
    for (const bad of ['', '   ', 'javascript:alert(1)', 'mailto:a@b.com', 'not a url at all']) {
      expect(recogniseLink(bad)).toBeNull();
    }
  });

  it('accepts a bare host and normalises it', () => {
    expect(recogniseLink('github.com/a/b')?.source?.label).toBe('GitHub');
  });

  it('strips tracking parameters but keeps meaningful ones', () => {
    const got = recogniseLink('https://example.com/p?utm_source=x&id=7&fbclid=z');
    expect(got?.clean).toBe('https://example.com/p?id=7');
  });

  it('suggests paper for an arXiv link and nothing for a plain page', () => {
    expect(recogniseLink('https://arxiv.org/abs/2401.01234')?.source?.nodeType).toBe('paper');
    expect(recogniseLink('https://example.com')?.source).toBeNull();
  });
});

describe('extractUrl', () => {
  it('pulls the first url out of a captured line', () => {
    expect(extractUrl('read this https://arxiv.org/abs/2401.01234 before friday')).toBe(
      'https://arxiv.org/abs/2401.01234',
    );
    expect(extractUrl('no link here')).toBeUndefined();
  });

  it('does not swallow a trailing bracket or quote', () => {
    expect(extractUrl('(see https://example.com/a)')).toBe('https://example.com/a');
  });
});

/**
 * The editor is generated from the Zod schemas. If the introspection breaks —
 * a Zod upgrade renaming `def`, say — every form silently loses its fields
 * rather than throwing, so this asserts the generated shape directly.
 */
describe('fieldSpecsFor', () => {
  it('produces one spec per declared field, for every node type', () => {
    for (const type of NODE_TYPES) {
      const declared = Object.keys(FIELDS_BY_TYPE[type].def.shape);
      const specs = fieldSpecsFor(type);
      expect(specs.map((s) => s.key)).toEqual(declared);
    }
  });

  it('picks the right control for each kind of field', () => {
    const person = new Map(fieldSpecsFor('person').map((s) => [s.key, s]));
    expect(person.get('institution')?.control).toBe('text');
    expect(person.get('homepage')?.control).toBe('url');
    expect(person.get('deadline')?.control).toBe('date');
    expect(person.get('replied')?.control).toBe('boolean');
    expect(person.get('requirements')?.control).toBe('tags');
    expect(person.get('fitScore')?.control).toBe('number');
    expect(person.get('fitScore')?.min).toBe(1);
    expect(person.get('fitScore')?.max).toBe(10);

    const habit = new Map(fieldSpecsFor('habit').map((s) => [s.key, s]));
    expect(habit.get('cadence')?.control).toBe('enum');
    expect(habit.get('cadence')?.options).toEqual(['daily', 'weekdays', 'weekly', 'custom']);
    // `cadence` is the one non-optional field in the whole set.
    expect(habit.get('cadence')?.required).toBe(true);
    expect(habit.get('target')?.required).toBe(false);
  });

  it('labels the awkward keys and humanises the rest', () => {
    const application = new Map(fieldSpecsFor('application').map((s) => [s.key, s]));
    expect(application.get('sopStatus')?.label).toBe('SOP');
    expect(application.get('university')?.label).toBe('University');
    expect(application.get('portalUrl')?.label).toBe('Application portal');
  });
});
