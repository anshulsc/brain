import { describe, expect, it, vi } from 'vitest';
import {
  canonicalSourceUrl,
  compareSources,
  deepResearch,
  deepWebSearch,
  evidenceExcerpt,
  sourcesToRead,
  type ResearchSource,
} from './research';
import type { AiSearch } from '@/core/desktop/aiBridge';

const found = (sources: AiSearch['sources'], answer = ''): AiSearch => ({
  engine: 'Test engine',
  answer,
  sources,
});
const source = (
  title: string,
  url: string,
  description = 'Useful snippet',
): AiSearch['sources'][number] => ({ title, url, description });

describe('deep web search', () => {
  it('runs complementary queries, deduplicates canonical sources and preserves provenance', async () => {
    const search = vi.fn((query: string) => {
      if (query === 'context engineering')
        return Promise.resolve(
          found(
            [
              source('Context guide', 'https://example.com/guide?utm_source=search#part'),
              source('Second guide', 'https://other.net/article'),
            ],
            'A secondary answer.',
          ),
        );
      return Promise.resolve(found([source('Context guide again', 'https://example.com/guide')]));
    });
    const report = await deepWebSearch(
      ['context engineering', 'agent evals', 'context engineering'],
      search,
    );

    expect(search.mock.calls.map(([query]) => query)).toEqual([
      'context engineering',
      'agent evals',
    ]);
    expect(report.sources).toEqual([
      {
        id: 'S1',
        title: 'Context guide',
        url: 'https://example.com/guide',
        description: 'Useful snippet',
        queries: ['context engineering', 'agent evals'],
        engines: ['Test engine'],
      },
      {
        id: 'S2',
        title: 'Second guide',
        url: 'https://other.net/article',
        description: 'Useful snippet',
        queries: ['context engineering'],
        engines: ['Test engine'],
      },
    ]);
    expect(report.searches[0]?.engine_answer).toBe('A secondary answer.');
  });

  it('keeps failures visible while returning evidence from searches that worked', async () => {
    const report = await deepWebSearch(['working', 'blocked'], (query) => {
      if (query === 'blocked') return Promise.reject(new Error('Rate limited.'));
      return Promise.resolve(found([source('Working result', 'https://example.com/working')]));
    });
    expect(report.sources).toHaveLength(1);
    expect(report.searches[1]).toMatchObject({
      query: 'blocked',
      source_count: 0,
      error: 'Rate limited.',
    });
  });

  it('returns an empty evidence list when every search fails', async () => {
    const report = await deepWebSearch(['nothing'], () => Promise.reject(new Error('Down.')));
    expect(report.sources).toEqual([]);
    expect(report.searches[0]?.error).toBe('Down.');
  });
});

describe('deep research evidence', () => {
  it('normalizes tracking URLs without dropping meaningful query strings', () => {
    expect(canonicalSourceUrl('https://example.com/paper?id=42&utm_medium=email#abstract')).toBe(
      'https://example.com/paper?id=42',
    );
  });

  it('keeps the opening and relevant later passages within the source budget', () => {
    const text = [
      'Opening context.',
      ...Array.from({ length: 8 }, () => 'General background. '.repeat(20)),
      'The evaluator measured citation accuracy and completeness. '.repeat(10),
    ].join('\n');
    const excerpt = evidenceExcerpt(text, 'How was citation accuracy evaluated?', 1200);
    expect(excerpt).toContain('Opening context.');
    expect(excerpt).toContain('citation accuracy');
    expect(excerpt.length).toBeLessThanOrEqual(1210);
  });

  it('spends reads across sites before returning to the same host', () => {
    const sources: ResearchSource[] = [
      { id: 'S1', title: 'One', url: 'https://a.com/1', queries: [], engines: [] },
      { id: 'S2', title: 'Two', url: 'https://a.com/2', queries: [], engines: [] },
      { id: 'S3', title: 'Three', url: 'https://a.com/3', queries: [], engines: [] },
      { id: 'S4', title: 'Four', url: 'https://b.com/4', queries: [], engines: [] },
    ];
    expect(sourcesToRead(sources, 3).map(({ id }) => id)).toEqual(['S1', 'S2', 'S4']);
  });

  it('covers every search angle before spending the budget on later results from the first angle', () => {
    const sources: ResearchSource[] = [
      { id: 'S1', title: 'First angle A', url: 'https://a.com/1', queries: ['first'], engines: [] },
      { id: 'S2', title: 'First angle B', url: 'https://b.com/2', queries: ['first'], engines: [] },
      { id: 'S3', title: 'Second angle', url: 'https://c.com/3', queries: ['second'], engines: [] },
    ];
    expect(sourcesToRead(sources, 2).map(({ id }) => id)).toEqual(['S1', 'S3']);
    expect(sourcesToRead(sources, 0)).toEqual([]);
  });

  it('reads selected sources and reports unread failures instead of hiding them', async () => {
    const report = await deepResearch(
      'What does the evidence say?',
      ['evidence'],
      () =>
        Promise.resolve(
          found([
            source('Readable', 'https://a.com/article'),
            source('Blocked', 'https://b.com/article'),
          ]),
        ),
      (url) => {
        if (url.includes('b.com')) return Promise.reject(new Error('403'));
        return Promise.resolve({
          url,
          title: 'Readable title',
          description: '',
          text: 'The actual source text.',
          truncated: false,
        });
      },
    );
    expect(report.evidence).toEqual([
      {
        source_id: 'S1',
        title: 'Readable title',
        url: 'https://a.com/article',
        text: 'The actual source text.',
        truncated: false,
      },
    ]);
    expect(report.read_errors).toEqual([{ source_id: 'S2', error: '403' }]);
  });
});


describe('source comparison', () => {
  it('labels supplied sources in stable order and keeps individual failures visible', async () => {
    const report = await compareSources(
      'Which method has stronger evidence?',
      ['https://a.com/method', 'https://b.com/blocked'],
      (url) => {
        if (url.includes('b.com')) return Promise.reject(new Error('403'));
        return Promise.resolve({
          url,
          title: 'Method A',
          description: '',
          text: 'Method A has controlled experimental evidence.',
          truncated: false,
        });
      },
    );
    expect(report.evidence).toEqual([{
      source_id: 'S1',
      title: 'Method A',
      url: 'https://a.com/method',
      text: 'Method A has controlled experimental evidence.',
      truncated: false,
    }]);
    expect(report.read_errors).toEqual([{
      source_id: 'S2',
      url: 'https://b.com/blocked',
      error: '403',
    }]);
  });
});
