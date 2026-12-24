/**
 * The worker side of the graph, as a message protocol with no Worker API in
 * it — `simulation.worker.ts` is a fifteen-line wiring of this to `self`, and
 * the tests drive it with a synchronous scheduler. That is also why the tick
 * loop is driven by hand (`sim.tick()` on a scheduler) rather than by d3's
 * own timer: a driven loop can be stepped deterministically in a test, and it
 * makes "who is allowed to schedule the next frame" an explicit rule of the
 * protocol rather than a side effect hidden in a library.
 *
 * The contract:
 *
 *  - `start` replaces the simulation wholesale and begins ticking. A stale
 *    in-flight `tick` from the previous run is recognisable by its older
 *    `gen` and is dropped by the receiver.
 *  - While unsettled, one `tick` (or a final `end`) is posted per step —
 *    positions as a flat `[x0, y0, x1, y1, …]`, in node order. Position is
 *    the only thing the renderer misses; everything else is static per run.
 *  - `end` means settled: alpha fell below d3's cutoff, so the loop is dead
 *    and nothing more is posted. Not one message per frame of an idle graph.
 *  - `pin` writes a drag fix (fx/fy) but deliberately does NOT start the
 *    loop — the main thread sends `reheat` first when a drag begins, exactly
 *    like the old `alphaTarget(0.2).restart()`, so pinning into a settled
 *    simulation never silently animates.
 *  - `reheat` mirrors `alphaTarget`: a positive target restarts the loop,
 *    zero just lets a running loop decay to the next `end`.
 *  - `unpinAll` releases every fx/fy and restarts from alpha 0.7 (the old
 *    "reset view").
 *  - `stop` kills the loop and drops the simulation.
 */
import type { Simulation } from 'd3-force';

import { buildSimulation, type SimLink, type SimNode } from './simulation';

export interface StartMsg {
  type: 'start';
  gen: number;
  nodes: SimNode[];
  edges: SimLink[];
}
export interface PinMsg {
  type: 'pin';
  id: string;
  x: number;
  y: number;
}
export interface ReheatMsg {
  type: 'reheat';
  target: number;
}
export interface UnpinAllMsg {
  type: 'unpinAll';
}
export interface StopMsg {
  type: 'stop';
}
export type WorkerIn = StartMsg | PinMsg | ReheatMsg | UnpinAllMsg | StopMsg;

export interface TickMsg {
  type: 'tick';
  gen: number;
  positions: Float64Array<ArrayBuffer>;
}
export interface EndMsg {
  type: 'end';
  gen: number;
  positions: Float64Array<ArrayBuffer>;
}
export type WorkerOut = TickMsg | EndMsg;

export type CancelStep = () => void;

/** d3's own timer falls back to ~24 ms setTimeout inside a worker; stepping
 *  ourselves at 16 ms keeps pace with the paint loop the ticks feed. */
const TICK_MS = 16;

const defaultSchedule = (step: () => void): CancelStep => {
  const t = setTimeout(step, TICK_MS);
  return () => {
    clearTimeout(t);
  };
};

export interface SimSession {
  handle: (msg: WorkerIn) => void;
  dispose: () => void;
}

export function createSimSession(
  post: (msg: WorkerOut) => void,
  scheduleStep: (step: () => void) => CancelStep = defaultSchedule,
): SimSession {
  let sim: Simulation<SimNode, SimLink> | null = null;
  let nodes: SimNode[] = [];
  let gen = 0;
  let cancel: CancelStep | null = null;

  const stopLoop = () => {
    cancel?.();
    cancel = null;
  };

  const emit = (kind: 'tick' | 'end') => {
    // Fresh buffer per frame: the worker transfers it, so reuse is impossible.
    const positions = new Float64Array(nodes.length * 2);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n) continue;
      positions[i * 2] = n.x ?? 0;
      positions[i * 2 + 1] = n.y ?? 0;
    }
    post({ type: kind, gen, positions });
  };

  const step = () => {
    cancel = null;
    if (!sim) return;
    sim.tick();
    if (sim.alpha() < sim.alphaMin()) {
      // Settled — the last word until something rehears. Cheaper than d3's
      // own 'end' event because the loop is ours to stop dead.
      emit('end');
      return;
    }
    emit('tick');
    cancel = scheduleStep(step);
  };

  const ensureRunning = () => {
    if (!cancel && sim) cancel = scheduleStep(step);
  };

  const handle = (msg: WorkerIn) => {
    switch (msg.type) {
      case 'start': {
        stopLoop();
        nodes = msg.nodes;
        gen = msg.gen;
        sim = buildSimulation(nodes, msg.edges);
        // forceSimulation auto-starts its own timer on construction; the loop
        // here is driven by hand so there is exactly one scheduler — kill
        // d3's before it ticks the same alpha down unmeasured.
        sim.stop();
        ensureRunning();
        break;
      }
      case 'pin': {
        const n = nodes.find((node) => node.id === msg.id);
        if (n) {
          n.fx = msg.x;
          n.fy = msg.y;
        }
        break;
      }
      case 'reheat': {
        if (!sim) break;
        sim.alphaTarget(msg.target);
        if (msg.target > 0) ensureRunning();
        break;
      }
      case 'unpinAll': {
        if (!sim) break;
        for (const n of nodes) {
          n.fx = null;
          n.fy = null;
        }
        sim.alphaTarget(0).alpha(0.7);
        ensureRunning();
        break;
      }
      case 'stop': {
        stopLoop();
        sim = null;
        nodes = [];
        break;
      }
    }
  };

  const dispose = () => {
    stopLoop();
    sim?.stop();
    sim = null;
    nodes = [];
  };

  return { handle, dispose };
}
