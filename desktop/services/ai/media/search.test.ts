import { describe, expect, it } from 'vitest';
import { BING, BRAVE, DUCKDUCKGO, onTopic, readEngine, searchInTurn } from './search.js';
import type { AiSearch } from '../../../../shared/ipc/ai.js';

const item = (title: string, link: string, description = 'A snippet'): string =>
  `<item><title>${title}</title><link>${link}</link><description>${description}</description></item>`;

describe('keyless engines', () => {
  it('build their requests without putting credentials anywhere', () => {
    for (const engine of [BRAVE, BING, DUCKDUCKGO]) {
      const url = new URL(engine.url('Kimi Code & Brain'));
      expect(url.protocol).toBe('https:');
      expect(url.searchParams.get('q')).toBe('Kimi Code & Brain');
      expect(url.username + url.password).toBe('');
    }
  });

  it('reads Brave result blocks', () => {
    const html = `<div class="snippet svelte-x" data-pos="0" data-type="web" data-keynav="true"><a href="https://iclr.cc/Conferences/2027/Dates" target="_self" class="svelte-y l1"><img src="https://imgs.search.brave.com/a"/><div class="title search-snippet-title line-clamp-1 svelte-y" title="2027 Dates">2027 Dates &amp; Deadlines</div></a><div class="generic-snippet svelte-z"><div class="content desktop-default-regular svelte-z"><!----><span class="t-secondary">1 week ago -</span> Deadline is <strong>Sep 25</strong>.<!----></div></div></div>`;
    expect(readEngine(BRAVE, html)).toEqual([
      { title: '2027 Dates & Deadlines', url: 'https://iclr.cc/Conferences/2027/Dates', description: '1 week ago - Deadline is Sep 25 .' },
    ]);
  });

  it('reads Bing feed items with XML entities and CDATA decoded', () => {
    expect(readEngine(BING, `<rss><channel>${item('Kimi &amp; Brain', 'https://example.com/?a=1&amp;b=2', '<![CDATA[Useful <b>search</b> snippet.]]>')}</channel></rss>`)).toEqual([
      { title: 'Kimi & Brain', url: 'https://example.com/?a=1&b=2', description: 'Useful search snippet.' },
    ]);
  });

  it('unwraps DuckDuckGo redirect links', () => {
    const html = `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpaper&amp;rut=abc">A <b>paper</b></a><a class="result__snippet" href="x">About it.</a>`;
    expect(readEngine(DUCKDUCKGO, html)).toEqual([{ title: 'A paper', url: 'https://example.com/paper', description: 'About it.' }]);
  });

  it('drops unusable, private and duplicate results and limits the list', () => {
    const results = Array.from({ length: 10 }, (_, index) => item(`Result ${String(index)}`, `https://example.com/${String(index)}`)).join('');
    const parsed = readEngine(BING, `<rss>${item('Bad', 'not a url')}${item('Private', 'http://localhost/x')}${item('Same', 'https://example.com/0')}${results}</rss>`);
    expect(parsed).toHaveLength(8);
    expect(parsed[0]?.title).toBe('Same');
    expect(parsed.every((source) => source.url.startsWith('https://example.com/'))).toBe(true);
  });
});

describe('search in turn', () => {
  const good: AiSearch = { answer: '', sources: [{ title: 'ICLR 2027 dates', url: 'https://iclr.cc/', description: 'Submission deadline' }] };
  const junk: AiSearch = { answer: '', sources: [{ title: 'Meme Soundboard', url: 'https://example.com/sounds' }] };

  it('judges whether results are about the query', () => {
    expect(onTopic('ICLR 2027 submission deadline', good.sources)).toBe(true);
    expect(onTopic('ICLR 2027 submission deadline', junk.sources)).toBe(false);
  });

  it('skips a rate-limited engine, an empty one and an off-topic one, and names the winner', async () => {
    const asked: string[] = [];
    const attempt = (name: string, run: () => Promise<AiSearch>) => ({ name, run: () => { asked.push(name); return run(); } });
    const found = await searchInTurn('ICLR 2027 submission deadline', [
      attempt('Brave', () => Promise.reject(new Error('The page answered 429.'))),
      attempt('Google', () => Promise.resolve({ answer: '', sources: [] })),
      attempt('Bing', () => Promise.resolve(junk)),
      attempt('DuckDuckGo', () => Promise.resolve(good)),
    ]);
    expect(found).toEqual({ ...good, engine: 'DuckDuckGo' });
    expect(asked).toEqual(['Brave', 'Google', 'Bing', 'DuckDuckGo']);
  });

  it('stops at the first engine that answers', async () => {
    let later = false;
    const found = await searchInTurn('ICLR deadline', [
      { name: 'Brave', run: () => Promise.resolve(good) },
      { name: 'Bing', run: () => { later = true; return Promise.resolve(good); } },
    ]);
    expect(found.engine).toBe('Brave');
    expect(later).toBe(false);
  });

  it('fails naming what every engine said', async () => {
    await expect(searchInTurn('ICLR deadline', [
      { name: 'Brave', run: () => Promise.reject(new Error('The page answered 429.')) },
      { name: 'Bing', run: () => Promise.resolve(junk) },
    ])).rejects.toThrow('Brave: The page answered 429.; Bing: results were unrelated');
  });
});
