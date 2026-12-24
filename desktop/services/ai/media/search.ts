import { safeExternalUrl } from '../../../main/security.js';
import { decodeEntities, isPublicHost } from './page.js';
import type { AiSearch } from '../../../../shared/ipc/ai.js';

type Source = AiSearch['sources'][number];

const RESULT_LIMIT = 8;

/** A public results page that needs no key or cookies, and how to read it. */
export interface WebEngine {
  name: string;
  accept: string;
  url: (query: string) => string;
  /** Raw title/link/snippet triples, markup still in them. */
  results: (body: string) => { title: string; link: string; description: string }[];
}

const plain = (markup: string): string =>
  decodeEntities(markup.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const first = (text: string, pattern: RegExp): string => pattern.exec(text)?.[1] ?? '';

function address(base: string, parameters: Record<string, string>): string {
  const url = new URL(base);
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  return url.toString();
}

export const BRAVE: WebEngine = {
  name: 'Brave',
  accept: 'text/html',
  url: (query) => address('https://search.brave.com/search', { q: query, source: 'web' }),
  results: (body) => body.split('data-type="web"').slice(1).map((block) => ({
    title: first(block, /search-snippet-title[^>]*>([\s\S]*?)<\/div>/),
    link: first(block, /<a\b[^>]*href="(https?:[^"]+)"/),
    description: first(block, /generic-snippet[\s\S]*?class="content[^>]*>([\s\S]*?)<\/div>/),
  })),
};

export const BING: WebEngine = {
  name: 'Bing',
  accept: 'application/rss+xml, application/xml, text/xml',
  url: (query) => address('https://www.bing.com/search', { format: 'rss', q: query, setlang: 'en' }),
  results: (body) => (body.match(/<item\b[^>]*>[\s\S]*?<\/item\s*>/gi) ?? []).map((item) => ({
    title: first(item, /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i),
    link: first(item, /<link\b[^>]*>([\s\S]*?)<\/link\s*>/i),
    description: first(item, /<description\b[^>]*>([\s\S]*?)<\/description\s*>/i),
  })),
};

export const DUCKDUCKGO: WebEngine = {
  name: 'DuckDuckGo',
  accept: 'text/html',
  url: (query) => address('https://html.duckduckgo.com/html/', { q: query }),
  results: (body) => body.split('class="result__a"').slice(1).map((block) => {
    // Results link through a redirect that carries the real address in `uddg`.
    const href = plain(first(`class="result__a"${block}`, /class="result__a"[^>]*href="([^"]+)"/));
    const target = /^(?:https?:)?\/\/duckduckgo\.com\/l\//.test(href)
      ? (new URL(href, 'https://duckduckgo.com').searchParams.get('uddg') ?? '')
      : href;
    return {
      title: first(block, /^[^>]*>([\s\S]*?)<\/a>/),
      link: target,
      description: first(block, /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/),
    };
  }),
};

/** The engine's results as sources: public, deduplicated, markup stripped, capped. */
export function readEngine(engine: WebEngine, body: string): Source[] {
  const seen = new Set<string>();
  return engine.results(body).flatMap(({ title, link, description }) => {
    const url = safeExternalUrl(plain(link));
    const name = plain(title);
    if (!name || !url || !isPublicHost(new URL(url).hostname) || seen.has(url)) return [];
    seen.add(url);
    const snippet = plain(description);
    return [{ title: name, url, ...(snippet ? { description: snippet } : {}) }];
  }).slice(0, RESULT_LIMIT);
}

/**
 * Whether results are about the query at all. An engine that is throttling or guessing
 * hands back a full page of unrelated links (Bing's feed does this often), which is worse
 * than no answer: at least half of the query's words must appear somewhere in them.
 */
export function onTopic(query: string, sources: readonly Source[]): boolean {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])];
  if (words.length === 0) return sources.length > 0;
  const text = sources.map((source) => `${source.title} ${source.url} ${source.description ?? ''}`).join(' ').toLowerCase();
  return words.filter((word) => text.includes(word)).length * 2 >= words.length;
}

export interface SearchAttempt {
  name: string;
  run: () => Promise<AiSearch>;
}

/**
 * Ask each engine in turn and return the first usable answer. An engine that is rate
 * limited, blocked, down or off-topic is skipped; only when every one fails does the
 * search fail, naming what each said.
 */
export async function searchInTurn(query: string, attempts: readonly SearchAttempt[]): Promise<AiSearch> {
  const failures: string[] = [];
  for (const attempt of attempts) {
    try {
      const found = await attempt.run();
      if (found.answer || (found.sources.length > 0 && onTopic(query, found.sources))) return { ...found, engine: attempt.name };
      failures.push(`${attempt.name}: ${found.sources.length > 0 ? 'results were unrelated' : 'no readable results'}`);
    } catch (error) {
      failures.push(`${attempt.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`The web search failed on every engine. ${failures.join('; ')}.`);
}
