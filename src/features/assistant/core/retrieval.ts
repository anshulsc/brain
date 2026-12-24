import { searchNodes, type Hit } from '@/core/domain/search';
import type { BrainNode } from '@/types/node';
import { publicFields, type Snapshot } from './tools';

interface Candidate {
  node: BrainNode;
  score: number;
  hits: { query: string; hit: Hit }[];
}

const cleanQueries = (queries: readonly string[]): string[] =>
  [...new Set(queries.map((query) => query.trim()).filter(Boolean))].slice(0, 4);

function evidence(candidate: Candidate): { query: string; text: string }[] {
  const seen = new Set<string>();
  return candidate.hits
    .sort((a, b) => a.hit.rank - b.hit.rank)
    .flatMap(({ query, hit }) => {
      const text =
        hit.context ||
        candidate.node.summary ||
        candidate.node.body?.replace(/\s+/g, ' ').trim().slice(0, 500) ||
        '';
      if (!text || seen.has(text)) return [];
      seen.add(text);
      return [{ query, text }];
    })
    .slice(0, 3);
}

/**
 * Fuse several focused lexical searches, then expand their best matches through the graph.
 * Excerpts, not whole nodes, keep the result useful inside a long conversation.
 */
export function deepRetrieve(
  snapshot: Snapshot,
  requestedQueries: readonly string[],
  allowPrivate: boolean,
  includeLinked = true,
  requestedLimit = 8,
): Record<string, unknown> {
  const queries = cleanQueries(requestedQueries);
  if (queries.length === 0) throw new Error('At least one non-empty retrieval query is required.');
  const pool = snapshot.nodes
    .filter((node) => !node.archived)
    .map((node) => ({
      ...node,
      fields: publicFields(node.fields, allowPrivate),
    }));
  const candidates = new Map<string, Candidate>();
  for (const query of queries) {
    for (const [index, hit] of searchNodes(pool, query, 10).entries()) {
      const candidate = candidates.get(hit.node.id) ?? { node: hit.node, score: 0, hits: [] };
      candidate.score += 1 / (index + 1);
      candidate.hits.push({ query, hit });
      candidates.set(hit.node.id, candidate);
    }
  }
  const ranked = [...candidates.values()].sort(
    (a, b) =>
      b.score - a.score ||
      Math.min(...a.hits.map(({ hit }) => hit.rank)) -
        Math.min(...b.hits.map(({ hit }) => hit.rank)) ||
      a.node.title.localeCompare(b.node.title),
  );
  const limit = Math.max(1, Math.min(10, requestedLimit));
  const direct = ranked.slice(0, limit);
  const directIds = new Set(direct.map(({ node }) => node.id));
  const matches = direct.map((candidate) => ({
    id: candidate.node.id,
    type: candidate.node.type,
    title: candidate.node.title,
    areas: candidate.node.areas,
    matched_queries: [...new Set(candidate.hits.map(({ query }) => query))],
    summary: candidate.node.summary,
    fields: candidate.node.fields,
    evidence: evidence(candidate),
  }));
  const related: Record<string, unknown>[] = [];
  if (includeLinked) {
    for (const edge of snapshot.edges) {
      const directId = directIds.has(edge.from)
        ? edge.from
        : directIds.has(edge.to)
          ? edge.to
          : null;
      const relatedId = directId === edge.from ? edge.to : edge.from;
      if (!directId || directIds.has(relatedId) || related.some((item) => item.id === relatedId))
        continue;
      const node = pool.find((candidate) => candidate.id === relatedId);
      if (!node) continue;
      related.push({
        id: node.id,
        type: node.type,
        title: node.title,
        summary: node.summary,
        via: { node_id: directId, relation: edge.rel },
      });
      if (related.length === 4) break;
    }
  }
  return {
    queries,
    total_matches: ranked.length,
    matches,
    related,
    retrieval: includeLinked
      ? 'multi-query lexical search plus one-hop graph expansion'
      : 'multi-query lexical search',
  };
}
