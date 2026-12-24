/**
 * Bidirectional [[Wikilinks]], backlinks & unlinked mentions engine (FEAT-13).
 *
 * Pure TypeScript, zero external dependencies. Parses `[[Target]]` and
 * `[[Target|Alias]]` (plus optional `#Heading`) strictly outside fenced and
 * inline code blocks, resolves targets by id or case-insensitive title,
 * computes idempotent `relates_to` edge diffs, and finds unlinked mentions
 * with surrounding context excerpts.
 */
import { edgeId, SYMMETRIC_RELS, type Edge, type EdgeRel } from '@/types/edge';
import type { BrainNode } from '@/types/node';

export interface ParsedWikilink {
  /** Raw matched markup, e.g. `[[Target|Alias]]`. */
  raw: string;
  /** Resolved target name (heading stripped), e.g. `Target`. */
  target: string;
  /** Optional display alias after `|`. */
  alias?: string;
  /** Optional heading fragment after `#`. */
  heading?: string;
  /** Start character offset in the original string. */
  start: number;
  /** Exclusive end character offset in the original string. */
  end: number;
}

export interface TextSpan {
  start: number;
  end: number;
}

/**
 * Identify character ranges inside fenced code blocks (``` / ~~~) and inline
 * code spans (`...`). Used to ignore code when scanning for wikilinks or
 * unlinked mentions.
 */
export function findCodeSpans(markdown: string): TextSpan[] {
  const spans: TextSpan[] = [];
  const len = markdown.length;
  let i = 0;
  let atLineStart = true;

  while (i < len) {
    // Check for fenced code block at the start of a line (up to 3 leading spaces).
    if (atLineStart) {
      let lead = i;
      let spaces = 0;
      while (lead < len && markdown[lead] === ' ' && spaces < 3) {
        lead += 1;
        spaces += 1;
      }
      const ch = markdown[lead];
      if (ch === '`' || ch === '~') {
        let fenceLen = 0;
        while (lead + fenceLen < len && markdown[lead + fenceLen] === ch) {
          fenceLen += 1;
        }
        if (fenceLen >= 3) {
          const fenceStart = i;
          // Move to end of opening fence line.
          let cursor = lead + fenceLen;
          while (cursor < len && markdown[cursor] !== '\n') cursor += 1;
          if (cursor < len) cursor += 1;

          // Scan line-by-line for matching closing fence.
          let closed = false;
          while (cursor < len) {
            const lineStart = cursor;
            let lSpaces = 0;
            while (cursor < len && markdown[cursor] === ' ' && lSpaces < 3) {
              cursor += 1;
              lSpaces += 1;
            }
            let closeLen = 0;
            while (cursor < len && markdown[cursor] === ch) {
              cursor += 1;
              closeLen += 1;
            }
            while (cursor < len && (markdown[cursor] === ' ' || markdown[cursor] === '\t' || markdown[cursor] === '\r')) {
              cursor += 1;
            }
            const lineEnded = cursor >= len || markdown[cursor] === '\n';
            if (closeLen >= fenceLen && lineEnded) {
              if (cursor < len && markdown[cursor] === '\n') cursor += 1;
              spans.push({ start: fenceStart, end: cursor });
              i = cursor;
              atLineStart = true;
              closed = true;
              break;
            }
            // Advance to next line.
            cursor = lineStart;
            while (cursor < len && markdown[cursor] !== '\n') cursor += 1;
            if (cursor < len) cursor += 1;
          }
          if (!closed) {
            spans.push({ start: fenceStart, end: len });
            return spans;
          }
          continue;
        }
      }
    }

    const ch = markdown[i];

    // Inline code span: `...`, ``...``, etc.
    if (ch === '`') {
      const spanStart = i;
      let ticks = 0;
      while (i < len && markdown[i] === '`') {
        i += 1;
        ticks += 1;
      }
      let search = i;
      let foundEnd = -1;
      while (search < len) {
        if (markdown[search] === '`') {
          let closeTicks = 0;
          while (search + closeTicks < len && markdown[search + closeTicks] === '`') {
            closeTicks += 1;
          }
          if (closeTicks === ticks) {
            foundEnd = search + closeTicks;
            break;
          }
          search += closeTicks;
        } else {
          search += 1;
        }
      }
      if (foundEnd > 0) {
        spans.push({ start: spanStart, end: foundEnd });
        atLineStart = markdown[foundEnd - 1] === '\n';
        i = foundEnd;
        continue;
      }
      atLineStart = false;
      continue;
    }

    atLineStart = ch === '\n';
    i += 1;
  }

  return spans;
}

function insideAnySpan(pos: number, spans: readonly TextSpan[]): boolean {
  for (const s of spans) {
    if (pos >= s.start && pos < s.end) return true;
    if (s.start > pos) break;
  }
  return false;
}

/**
 * Extract all `[[Target]]`, `[[Target|Alias]]`, and `[[Target#Heading|Alias]]`
 * wikilinks outside fenced and inline code blocks.
 */
export function parseWikilinks(markdown: string): ParsedWikilink[] {
  if (!markdown || !markdown.includes('[[')) return [];
  const codeSpans = findCodeSpans(markdown);
  const out: ParsedWikilink[] = [];

  const pattern = /\[\[([^\]\n]+)\]\]/g;
  let match: RegExpExecArray | null = pattern.exec(markdown);
  while (match !== null) {
    const start = match.index;
    const raw = match[0];
    const end = start + raw.length;

    if (!insideAnySpan(start, codeSpans)) {
      const inner = match[1] ?? '';
      const pipeIdx = inner.indexOf('|');
      const left = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : undefined;

      const hashIdx = left.indexOf('#');
      const target = (hashIdx >= 0 ? left.slice(0, hashIdx) : left).trim();
      const heading = hashIdx >= 0 ? left.slice(hashIdx + 1).trim() : undefined;

      if (target.length > 0) {
        out.push({
          raw,
          target,
          ...(alias ? { alias } : {}),
          ...(heading ? { heading } : {}),
          start,
          end,
        });
      }
    }

    match = pattern.exec(markdown);
  }

  return out;
}

/**
 * Resolve a wikilink target string against Brain nodes: exact ID first, then
 * case-insensitive exact trimmed title (preferring non-archived nodes).
 */
export function resolveWikilinkTarget(
  target: string,
  nodes: readonly BrainNode[],
): BrainNode | null {
  const clean = target.trim();
  if (!clean) return null;

  // 1. Exact ID match
  for (const node of nodes) {
    if (node.id === clean) return node;
  }

  // 2. Case-insensitive exact title match (non-archived wins over archived)
  const lower = clean.toLowerCase();
  let archivedFallback: BrainNode | null = null;
  for (const node of nodes) {
    if (node.title.trim().toLowerCase() === lower) {
      if (!node.archived) return node;
      if (!archivedFallback) archivedFallback = node;
    }
  }
  return archivedFallback;
}

export interface WikilinkEdgeSpec {
  id: string;
  from: string;
  to: string;
  rel: EdgeRel;
}

export interface WikilinkEdgeDiff {
  /** New edges to create (deduped and idempotent against existingEdges). */
  toCreate: WikilinkEdgeSpec[];
  /** Target node IDs that are already linked to `sourceId`. */
  existing: string[];
  /** Wikilinks whose target did not match any known node. */
  unresolved: ParsedWikilink[];
}

/**
 * Compute the idempotent diff of `relates_to` edges implied by `[[wikilinks]]`
 * in `markdown` for `sourceId`. Never duplicates an existing `relates_to` edge
 * in either direction and skips self-links.
 */
export function diffWikilinkEdges(
  sourceId: string,
  markdown: string,
  nodes: readonly BrainNode[],
  existingEdges: readonly Edge[],
  rel: EdgeRel = 'relates_to',
): WikilinkEdgeDiff {
  const links = parseWikilinks(markdown);
  const toCreate: WikilinkEdgeSpec[] = [];
  const existing: string[] = [];
  const unresolved: ParsedWikilink[] = [];

  const isSymmetric = SYMMETRIC_RELS.has(rel);
  const alreadyLinked = new Set<string>();
  for (const edge of existingEdges) {
    if (edge.rel !== rel) continue;
    if (edge.from === sourceId) alreadyLinked.add(edge.to);
    else if (isSymmetric && edge.to === sourceId) alreadyLinked.add(edge.from);
  }

  const seenTargets = new Set<string>();

  for (const link of links) {
    const resolved = resolveWikilinkTarget(link.target, nodes);
    if (!resolved) {
      unresolved.push(link);
      continue;
    }
    if (resolved.id === sourceId) continue;
    if (seenTargets.has(resolved.id)) continue;
    seenTargets.add(resolved.id);

    if (alreadyLinked.has(resolved.id)) {
      existing.push(resolved.id);
    } else {
      toCreate.push({
        id: edgeId(sourceId, rel, resolved.id),
        from: sourceId,
        to: resolved.id,
        rel,
      });
    }
  }

  return { toCreate, existing, unresolved };
}

/** Extract a clean surrounding context excerpt around `[start, end]`. */
function extractExcerpt(text: string, start: number, end: number, radius = 60): string {
  const previousBreak = text.lastIndexOf('\n\n', start);
  const nextBreak = text.indexOf('\n\n', end);
  const paragraphStart = previousBreak < 0 ? 0 : previousBreak + 2;
  const paragraphEnd = nextBreak < 0 ? text.length : nextBreak;
  const sliceStart = Math.max(paragraphStart, start - radius);
  const sliceEnd = Math.min(paragraphEnd, end + radius);
  const slice = text.slice(sliceStart, sliceEnd).replace(/\s+/g, ' ').trim();
  const prefix = sliceStart > paragraphStart ? '…' : '';
  const suffix = sliceEnd < paragraphEnd ? '…' : '';
  return `${prefix}${slice}${suffix}`;
}

export interface ExplicitBacklink {
  node: BrainNode;
  rel?: EdgeRel;
  excerpt?: string;
}

/**
 * Gather explicit backlinks pointing to `target` from edges and inline
 * `[[wikilinks]]`, paired with the surrounding context excerpt when the link
 * appears in the source node's body.
 */
export function findExplicitBacklinks(
  target: BrainNode,
  nodes: readonly BrainNode[],
  edges: readonly Edge[],
): ExplicitBacklink[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const result = new Map<string, ExplicitBacklink>();
  const targetTitleLower = target.title.trim().toLowerCase();

  for (const edge of edges) {
    let sourceId: string | null = null;
    if (edge.to === target.id) sourceId = edge.from;
    else if (SYMMETRIC_RELS.has(edge.rel) && edge.from === target.id) sourceId = edge.to;

    if (!sourceId || sourceId === target.id) continue;
    const source = byId.get(sourceId);
    if (!source || source.archived) continue;

    let excerpt: string | undefined;
    if (source.body) {
      const link = parseWikilinks(source.body).find(
        (w) => w.target === target.id || w.target.toLowerCase() === targetTitleLower,
      );
      if (link) excerpt = extractExcerpt(source.body, link.start, link.end);
    }
    result.set(source.id, {
      node: source,
      rel: edge.rel,
      ...(excerpt ? { excerpt } : {}),
    });
  }

  // Also detect inline wikilinks whose edge hasn't been synced yet.
  for (const source of nodes) {
    if (source.id === target.id || source.archived || !source.body || result.has(source.id)) {
      continue;
    }
    const link = parseWikilinks(source.body).find(
      (w) => w.target === target.id || w.target.toLowerCase() === targetTitleLower,
    );
    if (link) {
      result.set(source.id, {
        node: source,
        excerpt: extractExcerpt(source.body, link.start, link.end),
      });
    }
  }

  return [...result.values()].sort((a, b) => a.node.title.localeCompare(b.node.title));
}

export interface UnlinkedMention {
  node: BrainNode;
  /** Exact matched text slice in `node.body`. */
  matchText: string;
  /** Start character offset inside `node.body`. */
  start: number;
  /** Exclusive end character offset inside `node.body`. */
  end: number;
  /** Surrounding paragraph/sentence excerpt for the backlinks panel. */
  excerpt: string;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return true;
  const prev = text[index - 1] ?? '';
  const next = text[index] ?? '';
  return !(WORD_CHAR.test(prev) && WORD_CHAR.test(next));
}

/**
 * Find other non-archived nodes whose `body` mentions `target.title` in plain
 * text (outside code spans and outside existing `[[...]]` wikilinks), with a
 * surrounding context excerpt and exact offsets for 1-click conversion.
 */
export function findUnlinkedMentions(
  target: BrainNode,
  nodes: readonly BrainNode[],
  options: {
    /** Node IDs to skip (e.g. already linked nodes). Optional. */
    excludeIds?: ReadonlySet<string>;
    /** Minimum title length to scan for (default 3 to prevent noisy matches). */
    minTitleLength?: number;
    /** Maximum excerpt radius on each side (default 60 chars). */
    excerptRadius?: number;
  } = {},
): UnlinkedMention[] {
  const { excludeIds, minTitleLength = 3, excerptRadius = 60 } = options;
  const needle = target.title.trim();
  if (needle.length < minTitleLength) return [];
  const needleLower = needle.toLowerCase();

  const mentions: UnlinkedMention[] = [];

  for (const node of nodes) {
    if (node.id === target.id || node.archived) continue;
    if (excludeIds?.has(node.id)) continue;
    const body = node.body;
    if (!body) continue;

    const bodyLower = body.toLowerCase();
    if (!bodyLower.includes(needleLower)) continue;

    // Exclude both code blocks/spans and existing wikilink spans.
    const ignoredSpans: TextSpan[] = [
      ...findCodeSpans(body),
      ...parseWikilinks(body).map((w) => ({ start: w.start, end: w.end })),
    ].sort((a, b) => a.start - b.start);

    let searchFrom = 0;
    while (searchFrom < bodyLower.length) {
      const idx = bodyLower.indexOf(needleLower, searchFrom);
      if (idx < 0) break;
      const end = idx + needle.length;
      searchFrom = end;

      if (insideAnySpan(idx, ignoredSpans)) continue;
      if (!isWordBoundary(body, idx) || !isWordBoundary(body, end)) continue;

      mentions.push({
        node,
        matchText: body.slice(idx, end),
        start: idx,
        end,
        excerpt: extractExcerpt(body, idx, end, excerptRadius),
      });
      // Report the first clean unlinked mention per source node.
      break;
    }
  }

  return mentions.sort((a, b) => a.node.title.localeCompare(b.node.title));
}

/**
 * Convert a detected unlinked mention into an inline `[[wikilink]]`. Preserves
 * original casing via `[[Target|original]]` when the matched text differs from
 * `targetTitle`.
 */
export function convertMentionToWikilink(
  body: string,
  mention: Pick<UnlinkedMention, 'start' | 'end' | 'matchText'>,
  targetTitle: string,
): string {
  const actual = body.slice(mention.start, mention.end);
  if (actual !== mention.matchText) return body;
  const replacement =
    actual === targetTitle ? `[[${targetTitle}]]` : `[[${targetTitle}|${actual}]]`;
  return `${body.slice(0, mention.start)}${replacement}${body.slice(mention.end)}`;
}

export interface WikilinkTrigger extends TextSpan {
  query: string;
}

export function findWikilinkTrigger(markdown: string, cursor: number): WikilinkTrigger | null {
  if (cursor < 0 || cursor > markdown.length) return null;
  const beforeCursor = markdown.slice(0, cursor);
  const start = beforeCursor.lastIndexOf('[[');
  if (start < 0 || insideAnySpan(start, findCodeSpans(markdown))) return null;
  const query = beforeCursor.slice(start + 2);
  if (/[[\]|\n]/.test(query)) return null;
  const end = markdown.slice(cursor).startsWith(']]') ? cursor + 2 : cursor;
  return { start, end, query };
}

export function filterWikilinkTargets(
  nodes: readonly BrainNode[],
  query: string,
  limit = 8,
): BrainNode[] {
  const needle = query.trim().toLocaleLowerCase();
  return nodes
    .filter(
      (node) =>
        !node.archived &&
        (!needle ||
          node.title.toLocaleLowerCase().includes(needle) ||
          node.type.toLocaleLowerCase().includes(needle)),
    )
    .slice(0, limit);
}

export interface WikilinkCompletion {
  markdown: string;
  cursor: number;
}

export function completeWikilink(
  markdown: string,
  cursor: number,
  targetTitle: string,
): WikilinkCompletion | null {
  const trigger = findWikilinkTrigger(markdown, cursor);
  const title = targetTitle.trim();
  if (!trigger || !title) return null;
  const replacement = `[[${title}]]`;
  return {
    markdown: `${markdown.slice(0, trigger.start)}${replacement}${markdown.slice(trigger.end)}`,
    cursor: trigger.start + replacement.length,
  };
}
