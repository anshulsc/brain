/**
 * Hit-testing for the canvas: a uniform bucket grid, no dependency.
 *
 * The brute-force version walked every node per pointer event — fine at 145
 * nodes, a guaranteed long-task ingredient at 5,000. Here each node lands in
 * one bucket keyed by its cell, and a query inspects at most the 3×3 cells
 * around the pointer. The bucket edge is the worst-case hit radius (largest
 * node plus the most zoomed-out touch slack), which is exactly what bounds
 * the search to nine buckets.
 *
 * ADR 0001's dependency table planned d3-quadtree for this job, but it was
 * never installed: the hand-rolled pan/zoom displaced d3-zoom, hit-testing
 * stayed brute force, and when the point search finally needed structure a
 * flat grid is the simpler fit — static per frame, rebuilt in one O(n) sweep
 * whenever positions move, and ~40 lines instead of a package.
 */
import type { GraphNode } from '@/core/domain/graph';

import { NODE_MAX, radiusOf } from './simulation';

/** Lowest zoom the view allows (ForceGraph clamps k to [0.2, 4]). */
const MIN_K = 0.2;

/** Bucket edge ≥ worst-case hit radius, so a query never spans beyond 3×3 cells. */
const CELL = NODE_MAX + 10 / MIN_K;

export interface HitGrid {
  /** Nearest node within its radius plus `slack` — identical semantics to the
   *  brute-force loop this replaced. */
  nearest: (wx: number, wy: number, slack: number) => GraphNode | null;
}

const cellKey = (cx: number, cy: number): number => (cx + 32768) * 65536 + (cy + 32768);

export function buildHitGrid(nodes: readonly GraphNode[]): HitGrid {
  const buckets = new Map<number, GraphNode[]>();
  for (const n of nodes) {
    const key = cellKey(Math.floor(n.x / CELL), Math.floor(n.y / CELL));
    const bucket = buckets.get(key);
    if (bucket) bucket.push(n);
    else buckets.set(key, [n]);
  }

  return {
    nearest(wx, wy, slack) {
      const reach = NODE_MAX + slack;
      const x0 = Math.floor((wx - reach) / CELL);
      const x1 = Math.floor((wx + reach) / CELL);
      const y0 = Math.floor((wy - reach) / CELL);
      const y1 = Math.floor((wy + reach) / CELL);

      let best: GraphNode | null = null;
      let bestDist = Infinity;
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          for (const n of buckets.get(cellKey(cx, cy)) ?? []) {
            const d = Math.hypot(n.x - wx, n.y - wy);
            if (d < radiusOf(n) + slack && d < bestDist) {
              best = n;
              bestDist = d;
            }
          }
        }
      }
      return best;
    },
  };
}
