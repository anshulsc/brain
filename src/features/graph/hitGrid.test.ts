import { describe, expect, it } from 'vitest';

import type { GraphNode } from '@/core/domain/graph';

import { buildHitGrid } from './hitGrid';
import { radiusOf } from './simulation';

function gnode(id: string, x: number, y: number, degree = 0): GraphNode {
  return {
    id,
    title: id,
    type: 'note',
    area: 'admin',
    areas: ['admin'],
    degree,
    x,
    y,
    vx: 0,
    vy: 0,
  };
}

/** The brute-force loop this replaced, kept here as the reference oracle. */
function bruteNearest(nodes: readonly GraphNode[], wx: number, wy: number, slack: number): GraphNode | null {
  let best: GraphNode | null = null;
  let bestDist = Infinity;
  for (const n of nodes) {
    const d = Math.hypot(n.x - wx, n.y - wy);
    if (d < radiusOf(n) + slack && d < bestDist) {
      best = n;
      bestDist = d;
    }
  }
  return best;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('hit grid', () => {
  it('finds a node within its radius plus slack, and nothing outside', () => {
    const grid = buildHitGrid([gnode('a', 0, 0), gnode('far', 500, 500)]);
    // radiusOf(degree 0) is 3; slack 12.5 (mid zoom): distance 9 hits.
    expect(grid.nearest(9, 0, 12.5)?.id).toBe('a');
    expect(grid.nearest(16, 0, 12.5)).toBeNull();
    expect(grid.nearest(480, 500, 12.5)).toBeNull();
  });

  it('picks the nearest when two nodes both reach the pointer', () => {
    const grid = buildHitGrid([gnode('near', 2, 0), gnode('farther', 6, 0)]);
    expect(grid.nearest(0, 0, 10)?.id).toBe('near');
  });

  it('handles negative coordinates and crowded cells', () => {
    const nodes = [gnode('a', -400, -300), gnode('b', -405, -298), gnode('c', -401, -305)];
    const grid = buildHitGrid(nodes);
    expect(grid.nearest(-404, -299, 10)?.id).toBe('b');
    expect(grid.nearest(400, 300, 10)).toBeNull();
  });

  it('still finds nodes when the slack is larger than a cell', () => {
    // Furthest-out zoom (k = 0.2) means 50 world units of slack — nearly a
    // whole bucket. The query must look past its own cell to honour it.
    const grid = buildHitGrid([gnode('a', 40, 0)]);
    expect(grid.nearest(0, 0, 50)?.id).toBe('a');
    expect(grid.nearest(0, 0, 30)).toBeNull();
  });

  it('agrees with the brute-force loop on random graphs', () => {
    const rand = mulberry32(20260926);
    const nodes = Array.from({ length: 600 }, (_, i) =>
      gnode(`n${String(i)}`, (rand() - 0.5) * 1600, (rand() - 0.5) * 1600, Math.floor(rand() * 12)),
    );
    const grid = buildHitGrid(nodes);
    for (let q = 0; q < 200; q++) {
      const wx = (rand() - 0.5) * 1700;
      const wy = (rand() - 0.5) * 1700;
      const slack = 10 / (0.2 + rand() * 3.8);
      expect(grid.nearest(wx, wy, slack)?.id ?? null).toBe(bruteNearest(nodes, wx, wy, slack)?.id ?? null);
    }
  });
});
