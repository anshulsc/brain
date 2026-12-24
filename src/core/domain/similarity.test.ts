import { describe, expect, it } from 'vitest';

import {
  buildSimilarityIndex,
  findSimilarNodes,
  getCachedSimilarityIndex,
  similarNodesFor,
} from '@/core/domain/similarity';
import type { BrainNode } from '@/types/node';

const stamp = new Date('2026-08-16T12:00:00Z');

function makeNode(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'n1',
    type: 'note',
    title: 'Untitled',
    areas: ['research'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: stamp as unknown as BrainNode['createdAt'],
    updatedAt: stamp as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

describe('similarity engine', () => {
  it('ranks conceptually overlapping notes above unrelated ones even with zero shared tags', () => {
    const query = makeNode({
      id: 'q',
      title: 'Sandboxed Agent Execution',
      body: 'Use macOS seatbelt profiles with isolated git worktree directories and sqlite checkpoints.',
    });
    const related = makeNode({
      id: 'rel',
      title: 'Isolated Runner Architecture',
      body: 'Every worker receives a fresh worktree guarded by seatbelt rules and stores state in sqlite.',
    });
    const partial = makeNode({
      id: 'part',
      title: 'SQLite WAL tuning',
      body: 'Configure busy_timeout and write-ahead logging for local databases.',
    });
    const unrelated = makeNode({
      id: 'unrel',
      title: 'Sourdough Bread Hydration',
      body: 'Mix flour, starter, salt, and water then ferment overnight in a banneton.',
    });

    const results = similarNodesFor(
      query,
      [query, unrelated, partial, related],
      new Set([query.id]),
    );

    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results[0]?.node.id).toBe('rel');
    expect(results[0]?.sharedConcepts).toEqual(
      expect.arrayContaining(['seatbelt', 'worktree', 'sqlite']),
    );
    expect(results[0]?.reason).toContain('Shared concepts:');
    expect(results.some((r) => r.node.id === 'unrel')).toBe(false);
  });

  it('excludes already linked and archived nodes', () => {
    const a = makeNode({
      id: 'a',
      title: 'Attention scaling laws',
      body: 'transformer chinchilla compute',
    });
    const b = makeNode({
      id: 'b',
      title: 'Chinchilla compute optimal',
      body: 'transformer scaling laws',
    });
    const c = makeNode({
      id: 'c',
      title: 'Archived scaling note',
      body: 'transformer scaling laws chinchilla',
      archived: true,
    });

    const hits = similarNodesFor(a, [a, b, c], new Set(['a', 'b']));
    expect(hits).toEqual([]);
  });

  it('reuses the corpus index for the same query snapshot', () => {
    const corpus = [
      makeNode({ id: 'a', title: 'Local semantic search', body: 'tf-idf cosine similarity' }),
      makeNode({ id: 'b', title: 'Offline ranking', body: 'cosine similarity without a network' }),
    ];
    expect(getCachedSimilarityIndex(corpus)).toBe(getCachedSimilarityIndex(corpus));
  });

  it('queries 1,000 nodes in under 15 ms after indexing', () => {
    const topics = [
      'quantum entanglement decoherence superconducting qubits error correction',
      'distributed consensus raft paxos replication quorum log compaction',
      'compiler optimization llvm ssa register allocation loop vectorization',
      'transformer attention kvcache quantization speculative decoding throughput',
      'molecular biology crispr prime editing chromatin transcription factors',
      'financial portfolio covariance sharpe drawdown volatility hedging',
      'macos swift electron seatbelt ipc sandbox preload security',
      'typography editorial layout kerning baseline grid contrast accessibility',
      'endurance marathon lactate threshold cadence aerobic base recovery',
      'botany permaculture mycorrhizae compost nitrogen fixation soil',
    ];

    const corpus: BrainNode[] = Array.from({ length: 1000 }, (_, i) => {
      const topic = topics[i % topics.length] ?? topics[0] ?? '';
      return makeNode({
        id: `n-${String(i)}`,
        title: `Document ${String(i)} on ${topic.split(' ')[0] ?? 'topic'}`,
        body: `${topic} variant-${String(i % 25)} detail analysis notes`,
      });
    });

    const index = buildSimilarityIndex(corpus);

    const start = performance.now();
    const hits = findSimilarNodes(index, 'n-0', { exclude: new Set(['n-0']), limit: 5 });
    const elapsedMs = performance.now() - start;

    expect(hits).toHaveLength(5);
    expect(hits[0]?.score).toBeGreaterThan(0.5);
    expect(hits[0]?.sharedConcepts.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(15);
  });
});
