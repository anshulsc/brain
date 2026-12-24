/**
 * Unified local search engine (FEAT-12).
 *
 * Upgraded from single literal substring matching to multi-token BM25 + field
 * weighting + structured operators (`type:`, `area:`, `#tag`, `status:`,
 * `is:pinned|archived`) + `"exact phrases"` + `-exclusions` + typo tolerance
 * (Levenshtein ≤ 1 for tokens ≥ 5 chars) + highlighted snippet extraction.
 *
 * Zero external dependencies, works identically offline on web and desktop,
 * and preserves backward-compatible `Hit`, `CaptureHit`, `searchNodes`, and
 * `searchCaptures` signatures.
 */
import { asText } from '@/core/utils/text';
import type { BrainNode } from '@/types/node';
import type { Capture } from '@/types/event';

/** Lower is better. Wide gaps keep primary field tier ordering crisp while
 *  allowing BM25 score to refine ordering within each tier. */
const Rank = {
  TitleStart: 0,
  Title: 10,
  Tag: 20,
  Summary: 30,
  Field: 40,
  Body: 50,
  FilterOnly: 60,
} as const;

/** Field boost weights (FEAT-12 spec). */
const FIELD_WEIGHT = {
  title: 4.0,
  tags: 3.0,
  summary: 2.0,
  fields: 1.5,
  body: 1.0,
} as const;

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const FUZZY_MIN_LEN = 5;
const FUZZY_DISCOUNT = 0.55;

export interface Hit {
  node: BrainNode;
  rank: number;
  /** The line the match was found on, when it was not the title. Shown under
   *  the row so a body hit explains itself. */
  context?: string;
  /** BM25 relevance score (higher is better). */
  score?: number;
  /** Positive terms/phrases that contributed to this hit. */
  matchedTerms?: string[];
}

export interface CaptureHit {
  capture: Capture;
  rank: number;
  score?: number;
}

export interface ParsedSearchQuery {
  terms: string[];
  phrases: string[];
  excludeTerms: string[];
  excludePhrases: string[];
  types: string[];
  excludeTypes: string[];
  areas: string[];
  excludeAreas: string[];
  tags: string[];
  excludeTags: string[];
  statuses: string[];
  excludeStatuses: string[];
  pinned?: boolean;
  archived?: boolean;
}

function normalizeStatus(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function splitWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((w) => w.length > 0);
}

/** True when `a` and `b` are within Levenshtein distance ≤ 1 (O(min(|a|, |b|))). */
export function withinEditDistance1(a: string, b: string): boolean {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > 1) return false;
  if (a === b) return true;

  let i = 0;
  let j = 0;
  let edits = 0;

  while (i < lenA && j < lenB) {
    if (a.charCodeAt(i) === b.charCodeAt(j)) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (lenA > lenB) {
      i += 1;
    } else if (lenB > lenA) {
      j += 1;
    } else {
      i += 1;
      j += 1;
    }
  }
  return true;
}

function pushList(target: string[], raw: string, normalize?: (v: string) => string): void {
  for (const part of raw.split(',')) {
    const clean = normalize ? normalize(part) : part.trim().toLowerCase();
    if (clean) target.push(clean);
  }
}

/**
 * Parse a search string into structured operators, phrases, terms, and exclusions.
 * Supports: `"exact phrase"`, `-exclude`, `-"excluded phrase"`, `type:paper`,
 * `area:research`, `#tag`, `tag:foo`, `status:active`, `is:pinned`, `is:archived`.
 */
export function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  const parsed: ParsedSearchQuery = {
    terms: [],
    phrases: [],
    excludeTerms: [],
    excludePhrases: [],
    types: [],
    excludeTypes: [],
    areas: [],
    excludeAreas: [],
    tags: [],
    excludeTags: [],
    statuses: [],
    excludeStatuses: [],
  };

  const input = rawQuery.trim();
  if (!input) return parsed;

  let i = 0;
  const len = input.length;

  while (i < len) {
    while (i < len && /\s/.test(input[i] ?? '')) i += 1;
    if (i >= len) break;

    let negated = false;
    if (input[i] === '-' && i + 1 < len && !/\s/.test(input[i + 1] ?? '')) {
      negated = true;
      i += 1;
    }

    // Quoted phrase: "..." or -"..."
    if (input[i] === '"') {
      i += 1;
      const start = i;
      while (i < len && input[i] !== '"') i += 1;
      const phrase = input.slice(start, i).trim().toLowerCase();
      if (i < len && input[i] === '"') i += 1;
      if (phrase) {
        if (negated) parsed.excludePhrases.push(phrase);
        else parsed.phrases.push(phrase);
      }
      continue;
    }

    // Read raw token (supporting op:"quoted value")
    const start = i;
    while (i < len && !/\s/.test(input[i] ?? '')) {
      if (input[i] === '"') {
        i += 1;
        while (i < len && input[i] !== '"') i += 1;
        if (i < len && input[i] === '"') i += 1;
      } else {
        i += 1;
      }
    }
    const token = input.slice(start, i);
    if (!token) continue;

    // #tag shorthand
    if (token.startsWith('#') && token.length > 1) {
      const tag = token.slice(1).replace(/^"|"$/g, '').trim().toLowerCase();
      if (tag) {
        if (negated) parsed.excludeTags.push(tag);
        else parsed.tags.push(tag);
      }
      continue;
    }

    // key:value operator
    const colon = token.indexOf(':');
    if (colon > 0 && colon < token.length - 1) {
      const key = token.slice(0, colon).toLowerCase();
      const val = token
        .slice(colon + 1)
        .replace(/^"|"$/g, '')
        .trim();
      if (key === 'type' || key === 't') {
        pushList(negated ? parsed.excludeTypes : parsed.types, val);
        continue;
      }
      if (key === 'area' || key === 'a') {
        pushList(negated ? parsed.excludeAreas : parsed.areas, val);
        continue;
      }
      if (key === 'tag') {
        pushList(negated ? parsed.excludeTags : parsed.tags, val);
        continue;
      }
      if (key === 'status' || key === 's') {
        pushList(negated ? parsed.excludeStatuses : parsed.statuses, val, normalizeStatus);
        continue;
      }
      if (key === 'is') {
        const lower = val.toLowerCase();
        if (lower === 'pinned') parsed.pinned = !negated;
        else if (lower === 'archived') parsed.archived = !negated;
        continue;
      }
    }

    const clean = token.toLowerCase();
    if (clean) {
      if (negated) parsed.excludeTerms.push(clean);
      else parsed.terms.push(clean);
    }
  }

  return parsed;
}

function hasAnyCriteria(q: ParsedSearchQuery): boolean {
  return (
    q.terms.length > 0 ||
    q.phrases.length > 0 ||
    q.excludeTerms.length > 0 ||
    q.excludePhrases.length > 0 ||
    q.types.length > 0 ||
    q.excludeTypes.length > 0 ||
    q.areas.length > 0 ||
    q.excludeAreas.length > 0 ||
    q.tags.length > 0 ||
    q.excludeTags.length > 0 ||
    q.statuses.length > 0 ||
    q.excludeStatuses.length > 0 ||
    q.pinned !== undefined ||
    q.archived !== undefined
  );
}

interface FieldEntry {
  key: string;
  text: string;
  lower: string;
  words: string[];
}

interface IndexedNode {
  node: BrainNode;
  titleLower: string;
  titleWords: string[];
  tagsLower: string[];
  tagWords: string[];
  summaryLower: string;
  summaryWords: string[];
  fieldEntries: FieldEntry[];
  fieldWords: string[];
  bodyLower: string;
  bodyWords: string[];
  allTextLower: string;
  totalLen: number;
}

function indexNode(node: BrainNode): IndexedNode {
  const titleLower = node.title.toLowerCase();
  const titleWords = splitWords(titleLower);
  const tagsLower = node.tags.map((t) => t.toLowerCase());
  const tagWords = tagsLower.flatMap(splitWords);
  const summaryLower = (node.summary ?? '').toLowerCase();
  const summaryWords = summaryLower ? splitWords(summaryLower) : [];
  const fieldEntries: FieldEntry[] = [];
  const fieldWords: string[] = [];
  for (const [key, value] of Object.entries(node.fields)) {
    const text = asText(value);
    if (!text) continue;
    const lower = text.toLowerCase();
    const words = splitWords(lower);
    fieldEntries.push({ key, text, lower, words });
    for (const w of words) fieldWords.push(w);
  }
  const bodyLower = (node.body ?? '').toLowerCase();
  const bodyWords = bodyLower ? splitWords(bodyLower) : [];

  const parts = [
    titleLower,
    ...tagsLower,
    summaryLower,
    ...fieldEntries.map((f) => f.lower),
    bodyLower,
  ];
  const allTextLower = parts.filter(Boolean).join('\n');
  const totalLen =
    titleWords.length +
    tagWords.length +
    summaryWords.length +
    fieldWords.length +
    bodyWords.length;

  return {
    node,
    titleLower,
    titleWords,
    tagsLower,
    tagWords,
    summaryLower,
    summaryWords,
    fieldEntries,
    fieldWords,
    bodyLower,
    bodyWords,
    allTextLower,
    totalLen: Math.max(1, totalLen),
  };
}

function matchesFilters(node: BrainNode, q: ParsedSearchQuery): boolean {
  if (q.types.length > 0 && !q.types.includes(node.type.toLowerCase())) return false;
  if (q.excludeTypes.length > 0 && q.excludeTypes.includes(node.type.toLowerCase())) return false;

  if (q.areas.length > 0 && !node.areas.some((a) => q.areas.includes(a.toLowerCase())))
    return false;
  if (
    q.excludeAreas.length > 0 &&
    node.areas.some((a) => q.excludeAreas.includes(a.toLowerCase()))
  ) {
    return false;
  }

  const nodeTags = node.tags.map((t) => t.toLowerCase());
  for (const reqTag of q.tags) {
    if (!nodeTags.some((t) => t === reqTag || t.includes(reqTag))) return false;
  }
  for (const exTag of q.excludeTags) {
    if (nodeTags.some((t) => t === exTag || t.includes(exTag))) return false;
  }

  const nodeStatus = node.status ? normalizeStatus(node.status) : '';
  if (q.statuses.length > 0 && !q.statuses.some((s) => nodeStatus === s)) return false;
  if (q.excludeStatuses.length > 0 && q.excludeStatuses.some((s) => nodeStatus === s)) return false;

  if (q.pinned !== undefined && node.pinned !== q.pinned) return false;
  if (q.archived !== undefined && node.archived !== q.archived) return false;

  return true;
}

/** Count exact substring/word hits + optional fuzzy Levenshtein-1 hits in one field. */
function countFieldTermMatches(
  lowerText: string,
  words: readonly string[],
  term: string,
): { tf: number; exact: boolean; fuzzyWord?: string } {
  if (!lowerText) return { tf: 0, exact: false };

  let exactCount = 0;
  for (const w of words) {
    if (w === term || w.startsWith(term)) exactCount += 1;
  }
  if (exactCount > 0) return { tf: exactCount, exact: true };

  // Substring match (e.g. searching "scale" in "autoscale" or multi-char punctuation)
  if (lowerText.includes(term)) {
    let count = 0;
    let pos = 0;
    while (pos < lowerText.length) {
      const idx = lowerText.indexOf(term, pos);
      if (idx < 0) break;
      count += 1;
      pos = idx + term.length;
    }
    return { tf: Math.max(1, count), exact: true };
  }

  if (term.length >= FUZZY_MIN_LEN) {
    let fuzzyCount = 0;
    let fuzzyWord: string | undefined;
    for (const w of words) {
      if (w.length >= FUZZY_MIN_LEN - 1 && withinEditDistance1(term, w)) {
        fuzzyCount += 1;
        if (!fuzzyWord) fuzzyWord = w;
      }
    }
    if (fuzzyCount > 0) {
      return {
        tf: fuzzyCount * FUZZY_DISCOUNT,
        exact: false,
        ...(fuzzyWord ? { fuzzyWord } : {}),
      };
    }
  }

  return { tf: 0, exact: false };
}

function countPhraseOccurrences(lowerText: string, phrase: string): number {
  if (!lowerText || !phrase) return 0;
  let count = 0;
  let pos = 0;
  while (pos < lowerText.length) {
    const idx = lowerText.indexOf(phrase, pos);
    if (idx < 0) break;
    count += 1;
    pos = idx + phrase.length;
  }
  return count;
}

/** One line of text around the match, trimmed to something readable. */
function contextAround(text: string, needle: string, width = 80): string {
  const lower = text.toLowerCase();
  const at = lower.indexOf(needle.toLowerCase());
  if (at < 0) return '';
  const start = Math.max(0, at - Math.floor(width / 3));
  const slice = text
    .slice(start, start + width)
    .replace(/\s+/g, ' ')
    .trim();
  return `${start > 0 ? '…' : ''}${slice}${start + width < text.length ? '…' : ''}`;
}

function nodeContainsExactTermOrFuzzy(doc: IndexedNode, term: string): boolean {
  if (doc.allTextLower.includes(term)) return true;
  if (term.length < FUZZY_MIN_LEN) return false;
  return (
    doc.titleWords.some((w) => withinEditDistance1(term, w)) ||
    doc.tagWords.some((w) => withinEditDistance1(term, w)) ||
    doc.summaryWords.some((w) => withinEditDistance1(term, w)) ||
    doc.fieldWords.some((w) => withinEditDistance1(term, w)) ||
    doc.bodyWords.some((w) => withinEditDistance1(term, w))
  );
}

function bm25Component(tf: number, idf: number, docLen: number, avgDocLen: number): number {
  if (tf <= 0) return 0;
  const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (docLen / Math.max(1, avgDocLen)));
  return idf * ((tf * (BM25_K1 + 1)) / denom);
}

/**
 * Search Brain nodes with BM25 field-weighted ranking, multi-token AND matching,
 * quoted phrases, exclusions, structured operators (`type:`, `area:`, `#tag`,
 * `status:`), typo tolerance (Levenshtein ≤ 1 for ≥ 5-char tokens), and context
 * snippet extraction.
 */
export function searchNodes(nodes: readonly BrainNode[], query: string, limit = 12): Hit[] {
  const parsed = parseSearchQuery(query);
  if (!hasAnyCriteria(parsed) || nodes.length === 0) return [];

  // Filter by metadata operators first (cheap pass).
  const candidates: IndexedNode[] = [];
  for (const node of nodes) {
    if (!matchesFilters(node, parsed)) continue;
    const doc = indexNode(node);

    // Apply negative terms & negative phrases.
    let excluded = false;
    for (const ex of parsed.excludeTerms) {
      if (doc.allTextLower.includes(ex)) {
        excluded = true;
        break;
      }
    }
    if (excluded) continue;
    for (const exPhrase of parsed.excludePhrases) {
      if (doc.allTextLower.includes(exPhrase)) {
        excluded = true;
        break;
      }
    }
    if (excluded) continue;

    candidates.push(doc);
  }

  if (candidates.length === 0) return [];

  const textQueries = [...parsed.phrases, ...parsed.terms];

  // Operator-only query (e.g. `type:paper area:research #ml`)
  if (textQueries.length === 0) {
    const filterContext = parsed.tags.length > 0 ? `#${parsed.tags[0] ?? ''}` : undefined;
    return candidates
      .map((doc): Hit => ({
        node: doc.node,
        rank: parsed.tags.length > 0 ? Rank.Tag : Rank.FilterOnly,
        score: 1,
        ...(filterContext ? { context: filterContext } : {}),
      }))
      .sort((a, b) => a.rank - b.rank || a.node.title.length - b.node.title.length)
      .slice(0, limit);
  }

  // Compute document frequency across the indexed candidates for BM25 IDF.
  const totalDocs = Math.max(1, candidates.length);
  const avgDocLen = candidates.reduce((sum, doc) => sum + doc.totalLen, 0) / totalDocs;

  const df = new Map<string, number>();
  for (const term of parsed.terms) {
    let count = 0;
    for (const doc of candidates) {
      if (nodeContainsExactTermOrFuzzy(doc, term)) count += 1;
    }
    df.set(term, count);
  }
  for (const phrase of parsed.phrases) {
    let count = 0;
    for (const doc of candidates) {
      if (doc.allTextLower.includes(phrase)) count += 1;
    }
    df.set(phrase, count);
  }

  const hits: Hit[] = [];

  for (const doc of candidates) {
    let allMatched = true;
    let totalScore = 0;
    let bestTier: number = Rank.Body;
    let allInTitle = true;
    let allTitlePrefix = true;
    let nonTitleContext: { rank: number; text: string } | null = null;
    const matchedTerms: string[] = [];

    const considerContext = (rank: number, text: string): void => {
      if (!text) return;
      if (!nonTitleContext || rank < nonTitleContext.rank) {
        nonTitleContext = { rank, text };
      }
    };

    // Evaluate quoted phrases (exact substring AND requirement).
    for (const phrase of parsed.phrases) {
      const tTitle = countPhraseOccurrences(doc.titleLower, phrase);
      const tTag = doc.tagsLower.filter((t) => t.includes(phrase)).length;
      const tSummary = countPhraseOccurrences(doc.summaryLower, phrase);
      let tField = 0;
      let matchedField: FieldEntry | undefined;
      for (const f of doc.fieldEntries) {
        const c = countPhraseOccurrences(f.lower, phrase);
        if (c > 0) {
          tField += c;
          if (!matchedField) matchedField = f;
        }
      }
      const tBody = countPhraseOccurrences(doc.bodyLower, phrase);

      const weightedTf =
        tTitle * FIELD_WEIGHT.title +
        tTag * FIELD_WEIGHT.tags +
        tSummary * FIELD_WEIGHT.summary +
        tField * FIELD_WEIGHT.fields +
        tBody * FIELD_WEIGHT.body;

      if (weightedTf <= 0) {
        allMatched = false;
        break;
      }

      matchedTerms.push(phrase);
      const termDf = df.get(phrase) ?? 1;
      const idf = Math.log((totalDocs - termDf + 0.5) / (termDf + 0.5) + 1) + 0.5;
      totalScore += bm25Component(weightedTf, idf, doc.totalLen, avgDocLen) * 1.25;

      if (tTitle > 0) {
        const isPrefix = doc.titleLower.startsWith(phrase);
        if (!isPrefix) allTitlePrefix = false;
        bestTier = Math.min(bestTier, isPrefix ? Rank.TitleStart : Rank.Title);
      } else {
        allInTitle = false;
        allTitlePrefix = false;
        if (tTag > 0) {
          bestTier = Math.min(bestTier, Rank.Tag);
          const tag = doc.node.tags.find((t) => t.toLowerCase().includes(phrase));
          if (tag) considerContext(Rank.Tag, `#${tag}`);
        } else if (tSummary > 0) {
          bestTier = Math.min(bestTier, Rank.Summary);
          considerContext(Rank.Summary, contextAround(doc.node.summary ?? '', phrase));
        } else if (matchedField) {
          bestTier = Math.min(bestTier, Rank.Field);
          considerContext(Rank.Field, `${matchedField.key}: ${matchedField.text}`);
        } else if (tBody > 0) {
          bestTier = Math.min(bestTier, Rank.Body);
          considerContext(Rank.Body, contextAround(doc.node.body ?? '', phrase));
        }
      }
    }

    if (!allMatched) continue;

    // Evaluate individual terms (AND semantics with fuzzy fallback for >= 5 chars).
    for (const term of parsed.terms) {
      const mTitle = countFieldTermMatches(doc.titleLower, doc.titleWords, term);
      const mTag = countFieldTermMatches(doc.tagsLower.join(' '), doc.tagWords, term);
      const mSummary = countFieldTermMatches(doc.summaryLower, doc.summaryWords, term);
      let fieldTf = 0;
      let fieldExact = false;
      let matchedField: FieldEntry | undefined;
      for (const f of doc.fieldEntries) {
        const mf = countFieldTermMatches(f.lower, f.words, term);
        if (mf.tf > 0) {
          fieldTf += mf.tf;
          if (mf.exact) fieldExact = true;
          if (!matchedField) matchedField = f;
        }
      }
      const mBody = countFieldTermMatches(doc.bodyLower, doc.bodyWords, term);

      const weightedTf =
        mTitle.tf * FIELD_WEIGHT.title +
        mTag.tf * FIELD_WEIGHT.tags +
        mSummary.tf * FIELD_WEIGHT.summary +
        fieldTf * FIELD_WEIGHT.fields +
        mBody.tf * FIELD_WEIGHT.body;

      if (weightedTf <= 0) {
        allMatched = false;
        break;
      }

      matchedTerms.push(term);
      const termDf = df.get(term) ?? 1;
      const idf = Math.log((totalDocs - termDf + 0.5) / (termDf + 0.5) + 1) + 0.2;
      totalScore += bm25Component(weightedTf, idf, doc.totalLen, avgDocLen);

      if (mTitle.tf > 0) {
        const isPrefix = doc.titleLower.startsWith(term);
        if (!isPrefix) allTitlePrefix = false;
        const tier = isPrefix ? Rank.TitleStart : Rank.Title;
        bestTier = Math.min(bestTier, mTitle.exact ? tier : tier + 4);
      } else {
        allInTitle = false;
        allTitlePrefix = false;
        if (mTag.tf > 0) {
          bestTier = Math.min(bestTier, Rank.Tag);
          const tag = doc.node.tags.find(
            (t) =>
              t.toLowerCase().includes(term) ||
              (mTag.fuzzyWord ? t.toLowerCase().includes(mTag.fuzzyWord) : false),
          );
          if (tag) considerContext(Rank.Tag, `#${tag}`);
        } else if (mSummary.tf > 0) {
          bestTier = Math.min(bestTier, Rank.Summary);
          considerContext(
            Rank.Summary,
            contextAround(doc.node.summary ?? '', mSummary.fuzzyWord ?? term),
          );
        } else if (matchedField && fieldTf > 0) {
          bestTier = Math.min(bestTier, fieldExact ? Rank.Field : Rank.Field + 4);
          considerContext(Rank.Field, `${matchedField.key}: ${matchedField.text}`);
        } else if (mBody.tf > 0) {
          bestTier = Math.min(bestTier, Rank.Body);
          considerContext(Rank.Body, contextAround(doc.node.body ?? '', mBody.fuzzyWord ?? term));
        }
      }
    }

    if (!allMatched) continue;

    // Bonus for full title prefix match or all query terms in title.
    if (allTitlePrefix && doc.titleLower.startsWith(textQueries[0] ?? '')) {
      bestTier = Rank.TitleStart;
      totalScore += 2.0;
    } else if (allInTitle) {
      bestTier = Math.min(bestTier, Rank.Title);
      totalScore += 1.0;
    }

    const pickedContext: string | undefined = allInTitle
      ? undefined
      : (nonTitleContext as { rank: number; text: string } | null)?.text;

    hits.push({
      node: doc.node,
      rank: bestTier,
      score: Number(totalScore.toFixed(4)),
      matchedTerms,
      ...(pickedContext ? { context: pickedContext } : {}),
    });
  }

  return hits
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
      if (Math.abs(scoreDiff) > 0.001) return scoreDiff;
      return a.node.title.length - b.node.title.length;
    })
    .slice(0, limit);
}

/** Captures are searched too: supports multi-token AND, quoted phrases, and `-exclusions`
 *  while preserving prefix-first ordering for single-token queries. */
export function searchCaptures(
  captures: readonly Capture[],
  query: string,
  limit = 4,
): CaptureHit[] {
  const parsed = parseSearchQuery(query);
  const positives = [...parsed.phrases, ...parsed.terms];
  const negatives = [...parsed.excludePhrases, ...parsed.excludeTerms];
  if (positives.length === 0 && negatives.length === 0) return [];

  const hits: CaptureHit[] = [];

  for (const capture of captures) {
    const lower = capture.text.toLowerCase();
    const words = splitWords(lower);

    if (negatives.some((ex) => lower.includes(ex))) continue;

    let score = 0;
    let matched = true;
    for (const phrase of parsed.phrases) {
      if (!lower.includes(phrase)) {
        matched = false;
        break;
      }
      score += 2;
    }
    if (!matched) continue;

    for (const term of parsed.terms) {
      const m = countFieldTermMatches(lower, words, term);
      if (m.tf <= 0) {
        matched = false;
        break;
      }
      score += m.tf;
    }
    if (!matched) continue;

    const first = positives[0] ?? '';
    const isPrefix = first.length > 0 && lower.startsWith(first);
    hits.push({
      capture,
      rank: isPrefix ? Rank.TitleStart : Rank.Title,
      score,
    });
  }

  return hits
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
      if (Math.abs(scoreDiff) > 0.001) return scoreDiff;
      return a.capture.text.length - b.capture.text.length;
    })
    .slice(0, limit);
}
