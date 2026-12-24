/**
 * The graph's physics, as a pure core.
 *
 * Everything d3-force needs to lay the graph out, with no DOM, no canvas and
 * no worker API in sight — so the exact same configuration runs in three
 * places: the layout Web Worker (the default), the main thread (reduced
 * motion or no Worker support), and the test suite, which steps it
 * synchronously. One definition means the three can never drift.
 */
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';

export const NODE_MIN = 3;
export const NODE_MAX = 11;

/** Degree-sized, with a square root so a hub of 30 does not dwarf everything. */
export function radiusOf(n: { degree: number }): number {
  return Math.min(NODE_MAX, NODE_MIN + Math.sqrt(n.degree) * 2.2);
}

/**
 * The physics reads identity, position and degree — titles, areas and types
 * never influence a force, so they never cross the worker boundary either.
 * `GraphNode` satisfies this shape; the worker receives a slimmer copy.
 */
export interface SimNode extends SimulationNodeDatum {
  id: string;
  degree: number;
}

export type SimLink = SimulationLinkDatum<SimNode>;

/**
 * Stop when settled rather than idling forever — DESIGN.md §5's "layout
 * freeze after settle", and the reason an open graph costs no battery. With
 * the default alphaMin (0.001), decay 0.028 lands below the cutoff after
 * ~244 ticks: comfortably inside §5's 1.5 s at 60 fps.
 */
const ALPHA_DECAY = 0.028;

export function buildSimulation(nodes: SimNode[], edges: SimLink[]): Simulation<SimNode, SimLink> {
  return (
    forceSimulation<SimNode>(nodes)
      .force(
        'link',
        forceLink<SimNode, SimLink>(edges)
          .id((d) => d.id)
          .distance(46)
          .strength(0.35),
      )
      // Repulsion scaled by degree: a hub needs room, a leaf does not.
      .force('charge', forceManyBody<SimNode>().strength((d) => -34 - d.degree * 9))
      .force('collide', forceCollide<SimNode>().radius((d) => radiusOf(d) + 5))
      .force('x', forceX(0).strength(0.035))
      .force('y', forceY(0).strength(0.035))
      .force('center', forceCenter(0, 0))
      .alphaDecay(ALPHA_DECAY)
  );
}

/**
 * The reduced-motion path: run the physics to rest in one synchronous burst.
 * `prefers-reduced-motion` cannot be honoured by a canvas animation with CSS,
 * so the layout is computed whole and arrives already still. The layout is
 * identical to the animated one; it simply takes no frames to get there.
 * 300 ticks is well past the 244 the real 145-node graph needed to settle.
 */
export function settleSync(sim: Simulation<SimNode, SimLink>): void {
  sim.stop();
  sim.tick(300);
}
