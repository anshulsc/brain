import type { AiPage, AiSearch } from '@/core/desktop/aiBridge';

const MAX_QUERIES = 4;
const MAX_SOURCES = 12;
const SOURCE_TEXT_LIMIT = 3600;
const CHUNK_SIZE = 1000;
const STOP_WORDS = new Set([
  'about',
  'after',
  'also',
  'been',
  'before',
  'between',
  'could',
  'does',
  'from',
  'have',
  'into',
  'more',
  'most',
  'other',
  'should',
  'than',
  'that',
  'their',
  'there',
  'these',
  'they',
  'this',
  'through',
  'what',
  'when',
  'where',
  'which',
  'while',
  'with',
  'would',
]);

export interface SearchRecord {
  query: string;
  engine?: string;
  engine_answer?: string;
  source_count: number;
  error?: string;
}

export interface ResearchSource {
  id: string;
  title: string;
  url: string;
  description?: string;
  queries: string[];
  engines: string[];
}

export interface DeepSearchReport {
  queries: string[];
  searches: SearchRecord[];
  sources: ResearchSource[];
}

export interface SourceEvidence {
  source_id: string;
  title: string;
  url: string;
  text: string;
  truncated: boolean;
}

export interface DeepResearchReport extends DeepSearchReport {
  evidence: SourceEvidence[];
  read_errors: { source_id: string; error: string }[];
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function canonicalSourceUrl(value: string): string {
  const url = new URL(value);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || ['fbclid', 'gclid', 'mc_cid', 'mc_eid'].includes(key))
      url.searchParams.delete(key);
  }
  return url.toString().replace(/\/$/, '');
}

function queriesOf(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].slice(0, MAX_QUERIES);
}

/** Run distinct searches together, then merge their source lists without losing provenance. */
export async function deepWebSearch(
  queries: readonly string[],
  search: (query: string) => Promise<AiSearch>,
): Promise<DeepSearchReport> {
  const requested = queriesOf(queries);
  if (requested.length === 0) throw new Error('At least one non-empty search query is required.');
  const searches = await Promise.all(
    requested.map(async (query): Promise<{ query: string; found?: AiSearch; error?: string }> => {
      try {
        return { query, found: await search(query) };
      } catch (error) {
        return { query, error: errorText(error) };
      }
    }),
  );
  const merged = new Map<
    string,
    Omit<ResearchSource, 'id' | 'queries' | 'engines'> & {
      queries: Set<string>;
      engines: Set<string>;
    }
  >();
  for (const { query, found } of searches) {
    if (!found) continue;
    for (const source of found.sources) {
      const url = canonicalSourceUrl(source.url);
      const existing = merged.get(url);
      if (existing) {
        existing.queries.add(query);
        if (found.engine) existing.engines.add(found.engine);
        if (!existing.description && source.description) existing.description = source.description;
      } else {
        merged.set(url, {
          title: source.title,
          url,
          ...(source.description ? { description: source.description } : {}),
          queries: new Set([query]),
          engines: new Set(found.engine ? [found.engine] : []),
        });
      }
    }
  }
  const sources = [...merged.values()]
    .slice(0, MAX_SOURCES)
    .map((source, index): ResearchSource => ({
      id: `S${String(index + 1)}`,
      title: source.title,
      url: source.url,
      ...(source.description ? { description: source.description } : {}),
      queries: [...source.queries],
      engines: [...source.engines],
    }));
  return {
    queries: requested,
    searches: searches.map(({ query, found, error }): SearchRecord => ({
      query,
      ...(found?.engine ? { engine: found.engine } : {}),
      ...(found?.answer ? { engine_answer: found.answer.slice(0, 1600) } : {}),
      source_count: found?.sources.length ?? 0,
      ...(error ? { error } : {}),
    })),
    sources,
  };
}

function chunks(text: string): string[] {
  const passages: string[] = [];
  let current = '';
  const flush = (): void => {
    if (current) passages.push(current);
    current = '';
  };
  for (const raw of text.split(/\n+/)) {
    const clean = raw.trim();
    if (!clean) continue;
    if (clean.length > CHUNK_SIZE) {
      flush();
      for (let offset = 0; offset < clean.length; offset += CHUNK_SIZE) {
        passages.push(clean.slice(offset, offset + CHUNK_SIZE));
      }
    } else if (current.length + clean.length + 1 > CHUNK_SIZE) {
      flush();
      current = clean;
    } else {
      current = current ? `${current}\n${clean}` : clean;
    }
  }
  flush();
  return passages;
}

/** Keep the opening and the best query-matching passages, in their original order. */
export function evidenceExcerpt(text: string, question: string, limit = SOURCE_TEXT_LIMIT): string {
  if (text.length <= limit) return text;
  const parts = chunks(text);
  const terms = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(
    (term) => !STOP_WORDS.has(term),
  );
  const phrase = question.trim().toLowerCase();
  const ranked = parts
    .map((part, index) => {
      const lower = part.toLowerCase();
      const score =
        terms.filter((term) => lower.includes(term)).length +
        (phrase && lower.includes(phrase) ? terms.length + 1 : 0);
      return { index, score };
    })
    .filter(({ index, score }) => index !== 0 && score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const selected = [...new Set([0, ...ranked.slice(0, 4).map(({ index }) => index)])].sort(
    (a, b) => a - b,
  );
  let excerpt = '';
  for (const index of selected) {
    const part = parts[index] ?? '';
    const separator = excerpt ? '\n\n[…]\n\n' : '';
    const remaining = limit - excerpt.length - separator.length;
    if (remaining <= 0) break;
    excerpt += `${separator}${part.slice(0, remaining)}`;
    if (part.length > remaining) break;
  }
  return `${excerpt || text.slice(0, limit)}\n[…]`;
}

/** Cover each search angle first, then prefer different sites instead of one domain's result page. */
export function sourcesToRead(sources: readonly ResearchSource[], limit: number): ResearchSource[] {
  if (limit <= 0) return [];
  const perHost = new Map<string, number>();
  const selected: ResearchSource[] = [];
  const add = (source: ResearchSource): boolean => {
    const host = new URL(source.url).hostname;
    const count = perHost.get(host) ?? 0;
    if (count >= 2) return false;
    selected.push(source);
    perHost.set(host, count + 1);
    return selected.length === limit;
  };
  const queries = [...new Set(sources.flatMap((source) => source.queries))];
  for (const query of queries) {
    const candidates = sources.filter(
      (source) => source.queries.includes(query) && !selected.includes(source),
    );
    const freshHost = candidates.find((source) => !perHost.has(new URL(source.url).hostname));
    const candidate = freshHost ?? candidates[0];
    if (candidate && add(candidate)) return selected;
  }
  for (const source of sources) {
    if (selected.includes(source)) continue;
    if (add(source)) return selected;
  }
  for (const source of sources) {
    if (selected.includes(source)) continue;
    selected.push(source);
    if (selected.length === limit) break;
  }
  return selected;
}

export interface SourceComparisonReport {
  question: string;
  evidence: SourceEvidence[];
  read_errors: { source_id: string; url: string; error: string }[];
}

export async function compareSources(
  question: string,
  urls: readonly string[],
  read: (url: string) => Promise<AiPage>,
): Promise<SourceComparisonReport> {
  const sources = await Promise.all(urls.map(async (url, index) => {
    const sourceId = `S${String(index + 1)}`;
    try {
      const page = await read(url);
      const text = evidenceExcerpt(page.text, question);
      return {
        evidence: {
          source_id: sourceId,
          title: page.title || url,
          url: page.url || url,
          text,
          truncated: page.truncated || text.length < page.text.length,
        } satisfies SourceEvidence,
      };
    } catch (error) {
      return { read_error: { source_id: sourceId, url, error: errorText(error) } };
    }
  }));
  return {
    question,
    evidence: sources.flatMap((source) => source.evidence ? [source.evidence] : []),
    read_errors: sources.flatMap((source) => source.read_error ? [source.read_error] : []),
  };
}

/** Search broadly, read a bounded set of sources, and return evidence for the chatting model to synthesize. */
export async function deepResearch(
  question: string,
  queries: readonly string[],
  search: (query: string) => Promise<AiSearch>,
  read: (url: string) => Promise<AiPage>,
  readLimit = 4,
): Promise<DeepResearchReport> {
  const report = await deepWebSearch(queries, search);
  const selected = sourcesToRead(report.sources, Math.max(0, Math.min(5, readLimit)));
  const reads = await Promise.all(
    selected.map(async (source) => {
      try {
        const page = await read(source.url);
        const text = evidenceExcerpt(page.text, [question, ...source.queries].join(' '));
        return {
          evidence: {
            source_id: source.id,
            title: page.title || source.title,
            url: page.url || source.url,
            text,
            truncated: page.truncated || text.length < page.text.length,
          } satisfies SourceEvidence,
        };
      } catch (error) {
        return { read_error: { source_id: source.id, error: errorText(error) } };
      }
    }),
  );
  return {
    ...report,
    evidence: reads.flatMap((readResult) => (readResult.evidence ? [readResult.evidence] : [])),
    read_errors: reads.flatMap((readResult) =>
      readResult.read_error ? [readResult.read_error] : [],
    ),
  };
}
