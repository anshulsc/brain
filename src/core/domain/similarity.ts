/**
 * Local semantic similarity engine (FEAT-12).
 *
 * Pure TypeScript BM25-weighted TF-IDF cosine similarity over the Brain node
 * corpus. Uses an inverted index so nearest-neighbor lookup for a node among
 * 1,000+ nodes completes in a few milliseconds with zero network calls, zero
 * API cost, and complete web + desktop offline parity.
 */
import { asText } from '@/core/utils/text';
import type { BrainNode } from '@/types/node';

const STOPWORDS = new Set([
  'a',
  'about',
  'above',
  'after',
  'again',
  'against',
  'all',
  'also',
  'am',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'because',
  'been',
  'before',
  'being',
  'below',
  'between',
  'both',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'doing',
  'done',
  'down',
  'during',
  'each',
  'few',
  'for',
  'from',
  'further',
  'get',
  'got',
  'had',
  'has',
  'have',
  'having',
  'he',
  'her',
  'here',
  'hers',
  'herself',
  'him',
  'himself',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'itself',
  'just',
  'like',
  'make',
  'may',
  'me',
  'more',
  'most',
  'my',
  'myself',
  'need',
  'new',
  'no',
  'nor',
  'not',
  'now',
  'of',
  'off',
  'on',
  'once',
  'one',
  'only',
  'or',
  'other',
  'our',
  'ours',
  'out',
  'over',
  'own',
  'same',
  'see',
  'she',
  'should',
  'so',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'theirs',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'to',
  'too',
  'under',
  'until',
  'up',
  'use',
  'used',
  'using',
  'very',
  'want',
  'was',
  'way',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'whom',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'yours',
  'http',
  'https',
  'www',
  'com',
  'org',
  'net',
  'html',
  'note',
  'notes',
  'todo',
]);

const FIELD_BOOST = {
  title: 3.0,
  tags: 2.5,
  summary: 2.0,
  fields: 1.5,
  body: 1.0,
} as const;

const BM25_K1 = 1.2;
const BM25_B = 0.75;

export interface SimilarNode {
  node: BrainNode;
  /** Cosine similarity in [0, 1]. */
  score: number;
  /** Top shared conceptual terms ordered by joint TF-IDF contribution. */
  sharedConcepts: string[];
  /** Human-readable explanation suitable for SuggestedLinks. */
  reason: string;
}

interface PostingList {
  docIndices: Int32Array;
  weights: Float32Array;
}

interface DocVector {
  node: BrainNode;
  /** Term IDs paired with normalized TF-IDF weights. */
  termIds: Int32Array;
  weights: Float32Array;
}

export interface SimilarityIndex {
  readonly size: number;
  readonly docs: readonly DocVector[];
  readonly idToIdx: ReadonlyMap<string, number>;
  readonly vocab: readonly string[];
  readonly postings: readonly (PostingList | undefined)[];
}

/** Extract normalized domain tokens, dropping stopwords and single-char noise. */
export function extractConceptTokens(text: string): string[] {
  const lower = text.toLowerCase();
  const raw = lower.split(/[^\p{L}\p{N}_-]+/u);
  const out: string[] = [];
  for (const part of raw) {
    const clean = part.replace(/^[_-]+|[_-]+$/g, '');
    if (clean.length < 2) continue;
    if (/^\d+$/.test(clean)) continue;
    if (STOPWORDS.has(clean)) continue;
    out.push(clean);
  }
  return out;
}

function accumulateTokens(
  bag: Map<string, number>,
  text: string | undefined,
  boost: number,
): number {
  if (!text) return 0;
  const tokens = extractConceptTokens(text);
  for (const tok of tokens) {
    bag.set(tok, (bag.get(tok) ?? 0) + boost);
  }
  return tokens.length;
}

/**
 * Build a reusable BM25-TF-IDF inverted index over a Brain node corpus.
 * Designed to index 1,000 nodes in ~5–10 ms and answer per-node similarity
 * queries in ~1–2 ms.
 */
export function buildSimilarityIndex(nodes: readonly BrainNode[]): SimilarityIndex {
  const n = nodes.length;
  const termToId = new Map<string, number>();
  const vocab: string[] = [];
  const df: number[] = [];

  // Per-doc weighted term counts + token lengths.
  const bags: Map<number, number>[] = new Array<Map<number, number>>(n);
  const docLens = new Float32Array(n);
  const idToIdx = new Map<string, number>();

  let totalLen = 0;

  for (let i = 0; i < n; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    idToIdx.set(node.id, i);

    const rawBag = new Map<string, number>();
    let len = 0;
    len += accumulateTokens(rawBag, node.title, FIELD_BOOST.title);
    for (const tag of node.tags) {
      len += accumulateTokens(rawBag, tag, FIELD_BOOST.tags);
    }
    len += accumulateTokens(rawBag, node.summary, FIELD_BOOST.summary);
    for (const value of Object.values(node.fields)) {
      const text = asText(value);
      if (text) len += accumulateTokens(rawBag, text, FIELD_BOOST.fields);
    }
    len += accumulateTokens(rawBag, node.body, FIELD_BOOST.body);

    const docLen = Math.max(1, len);
    docLens[i] = docLen;
    totalLen += docLen;

    const idBag = new Map<number, number>();
    for (const [term, count] of rawBag) {
      let tid = termToId.get(term);
      if (tid === undefined) {
        tid = vocab.length;
        termToId.set(term, tid);
        vocab.push(term);
        df.push(0);
      }
      idBag.set(tid, count);
      df[tid] = (df[tid] ?? 0) + 1;
    }
    bags[i] = idBag;
  }

  const avgDocLen = n > 0 ? totalLen / n : 1;
  const numTerms = vocab.length;
  const idf = new Float32Array(numTerms);
  for (let tid = 0; tid < numTerms; tid += 1) {
    const d = df[tid] ?? 0;
    // Standard BM25+ smooth IDF so terms appearing in many docs stay non-negative.
    idf[tid] = Math.log((n - d + 0.5) / (d + 0.5) + 1);
  }

  const postingDocs: number[][] = Array.from({ length: numTerms }, () => []);
  const postingWeights: number[][] = Array.from({ length: numTerms }, () => []);
  const docs: DocVector[] = new Array<DocVector>(n);

  for (let i = 0; i < n; i += 1) {
    const node = nodes[i];
    const idBag = bags[i];
    if (!node || !idBag) continue;

    const size = idBag.size;
    const termIds = new Int32Array(size);
    const weights = new Float32Array(size);
    const dl = docLens[i] ?? 1;
    const normFactor = BM25_K1 * (1 - BM25_B + BM25_B * (dl / avgDocLen));

    let k = 0;
    let sumSq = 0;
    for (const [tid, tf] of idBag) {
      const termIdf = idf[tid] ?? 0;
      const w = termIdf * ((tf * (BM25_K1 + 1)) / (tf + normFactor));
      termIds[k] = tid;
      weights[k] = w;
      sumSq += w * w;
      k += 1;
    }

    const norm = Math.sqrt(sumSq);
    if (norm > 0) {
      const invNorm = 1 / norm;
      for (let j = 0; j < size; j += 1) {
        const nw = (weights[j] ?? 0) * invNorm;
        weights[j] = nw;
        const tid = termIds[j];
        if (tid !== undefined) {
          postingDocs[tid]?.push(i);
          postingWeights[tid]?.push(nw);
        }
      }
    }

    docs[i] = { node, termIds, weights };
  }

  return {
    size: n,
    docs,
    idToIdx,
    vocab,
    postings: postingDocs.map((docIndices, termId) => ({
      docIndices: Int32Array.from(docIndices),
      weights: Float32Array.from(postingWeights[termId] ?? []),
    })),
  };
}

export interface FindSimilarOptions {
  /** Node IDs to exclude (e.g. already-linked nodes). */
  exclude?: ReadonlySet<string>;
  /** Maximum results to return (default 5). */
  limit?: number;
  /** Minimum cosine similarity score in [0, 1] (default 0.01). */
  minScore?: number;
  /** Maximum shared concept terms returned per neighbor (default 4). */
  maxConcepts?: number;
  /** Include archived nodes (default false). */
  includeArchived?: boolean;
}

/**
 * Find the top conceptually similar neighbors for `nodeId` using the prebuilt
 * inverted index. Also extracts top shared concepts by joint cosine contribution.
 */
export function findSimilarNodes(
  index: SimilarityIndex,
  nodeId: string,
  options: FindSimilarOptions = {},
): SimilarNode[] {
  const { exclude, limit = 5, minScore = 0.01, maxConcepts = 4, includeArchived = false } = options;

  const queryIdx = index.idToIdx.get(nodeId);
  if (queryIdx === undefined) return [];
  const queryDoc = index.docs[queryIdx];
  if (!queryDoc || queryDoc.termIds.length === 0 || limit <= 0) return [];

  const scores = new Float64Array(index.size);

  for (let i = 0; i < queryDoc.termIds.length; i += 1) {
    const tid: number | undefined = queryDoc.termIds[i];
    const qw = queryDoc.weights[i];
    if (tid === undefined || qw === undefined || qw <= 0) continue;

    const list: PostingList | undefined = index.postings[tid];
    if (!list) continue;

    for (let p = 0; p < list.docIndices.length; p += 1) {
      const docIdx = list.docIndices[p];
      if (docIdx === undefined || docIdx === queryIdx) continue;
      const candidate = index.docs[docIdx]?.node;
      if (!candidate) continue;
      if (!includeArchived && candidate.archived) continue;
      if (exclude?.has(candidate.id)) continue;

      const prod = qw * (list.weights[p] ?? 0);
      scores[docIdx] = (scores[docIdx] ?? 0) + prod;
    }
  }

  const results: SimilarNode[] = [];
  const topCandidates: Array<[number, number]> = [];
  for (let docIdx = 0; docIdx < scores.length; docIdx += 1) {
    const rawScore = scores[docIdx] ?? 0;
    if (rawScore >= minScore) topCandidates.push([docIdx, rawScore]);
  }
  topCandidates.sort((left, right) => right[1] - left[1]);
  topCandidates.length = Math.min(topCandidates.length, limit);
  for (const [docIdx, rawScore] of topCandidates) {
    const targetDoc = index.docs[docIdx];
    if (!targetDoc) continue;
    const pairs: Array<{ tid: number; prod: number }> = [];
    for (let index = 0; index < queryDoc.termIds.length; index += 1) {
      const tid = queryDoc.termIds[index];
      if (tid === undefined) continue;
      const targetTermIndex = targetDoc.termIds.indexOf(tid);
      if (targetTermIndex < 0) continue;
      const prod = (queryDoc.weights[index] ?? 0) * (targetDoc.weights[targetTermIndex] ?? 0);
      if (prod > 0) pairs.push({ tid, prod });
    }
    pairs.sort((a, b) => b.prod - a.prod);
    const sharedConcepts = pairs
      .slice(0, maxConcepts)
      .map((entry) => index.vocab[entry.tid])
      .filter((term): term is string => typeof term === 'string' && term.length > 0);

    const score = Math.min(1, Number(rawScore.toFixed(4)));
    const reason =
      sharedConcepts.length > 0
        ? `Shared concepts: ${sharedConcepts.join(', ')}`
        : 'Similar content';

    results.push({
      node: targetDoc.node,
      score,
      sharedConcepts,
      reason,
    });
  }

  return results
    .sort((a, b) => b.score - a.score || a.node.title.localeCompare(b.node.title))
    .slice(0, limit);
}

/** WeakMap cache keyed by the readonly nodes array reference (e.g. TanStack Query
 *  snapshot) so repeated renders don't rebuild the corpus index. */
const indexCache = new WeakMap<readonly BrainNode[], SimilarityIndex>();

export function getCachedSimilarityIndex(nodes: readonly BrainNode[]): SimilarityIndex {
  const cached = indexCache.get(nodes);
  if (cached) return cached;
  const built = buildSimilarityIndex(nodes);
  indexCache.set(nodes, built);
  return built;
}

/** Convenience wrapper computing semantic neighbors with automatic WeakMap caching. */
export function similarNodesFor(
  node: BrainNode,
  all: readonly BrainNode[],
  linked: ReadonlySet<string>,
  limit = 5,
): SimilarNode[] {
  const index = getCachedSimilarityIndex(all);
  return findSimilarNodes(index, node.id, { exclude: linked, limit });
}
