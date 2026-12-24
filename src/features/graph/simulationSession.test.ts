import { describe, expect, it } from 'vitest';

import { buildSimulation, type SimLink, type SimNode } from './simulation';
import { createSimSession, type WorkerOut } from './simulationSession';

/**
 * The worker's message protocol, tested as pure functions: the session core
 * is driven with a synchronous scheduler, so every test is deterministic and
 * nothing in the suite needs DOM, threads, or timers.
 *
 * Same phyllotaxis start as lib/graph.ts's model — coincident nodes have no
 * direction to repel along, and a random start would make the layout differ
 * run to run.
 */
function position(i: number): [number, number] {
  const radius = 12 * Math.sqrt(0.5 + i);
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
}

function simNode(i: number, degree = 0): SimNode {
  const [x, y] = position(i);
  return { id: `n${String(i)}`, degree, x, y };
}

/** A hub-and-chain graph: every tenth node is a hub, hubs chain together,
 *  everything links back one step. Deterministic and settle-prone. */
function graph(count: number): { nodes: SimNode[]; edges: SimLink[] } {
  const degree = new Array<number>(count).fill(0);
  const links: [number, number][] = [];
  for (let i = 1; i < count; i++) links.push([i - 1, i]);
  for (let i = 10; i < count; i += 10) links.push([0, i]);
  for (const [a, b] of links) {
    degree[a] = (degree[a] ?? 0) + 1;
    degree[b] = (degree[b] ?? 0) + 1;
  }
  return {
    nodes: Array.from({ length: count }, (_, i) => simNode(i, degree[i] ?? 0)),
    edges: links.map(([a, b]) => ({ source: `n${String(a)}`, target: `n${String(b)}` })),
  };
}

function harness() {
  const sent: WorkerOut[] = [];
  let pending: (() => void) | null = null;
  const session = createSimSession(
    (msg) => {
      sent.push(msg);
    },
    (step) => {
      pending = step;
      return () => {
        if (pending === step) pending = null;
      };
    },
  );

  const runFrame = () => {
    const p = pending;
    pending = null;
    if (p) p();
  };
  const frames = (n: number) => {
    for (let i = 0; i < n && pending; i++) runFrame();
  };
  /** Step until the loop goes quiet (settled) or the frame budget runs out. */
  const untilQuiet = (maxFrames = 2000) => {
    for (let i = 0; i < maxFrames && pending; i++) runFrame();
    if (pending) throw new Error('never settled');
  };

  return {
    session,
    sent,
    frames,
    untilQuiet,
    /** A dead loop is a settled loop: no step waiting to run. */
    isQuiet: () => pending === null,
  };
}

describe('settle-then-stop', () => {
  it('streams ticks, posts one final end, then goes completely quiet', () => {
    const h = harness();
    const { nodes, edges } = graph(60);
    h.session.handle({ type: 'start', gen: 1, nodes, edges });
    h.untilQuiet();

    const kinds = h.sent.map((m) => m.type);
    expect(kinds.at(-1)).toBe('end');
    expect(kinds.slice(0, -1).every((k) => k === 'tick')).toBe(true);
    // No per-frame chatter once settled: nothing is scheduled, and nothing
    // more arrives no matter how long we wait.
    expect(h.isQuiet()).toBe(true);
    const count = h.sent.length;
    h.frames(50);
    expect(h.sent).toHaveLength(count);
  });

  it('settles in about the tick count the alpha decay predicts', () => {
    // alphaDecay 0.028 against d3's default cutoff 0.001 lands below it at
    // tick ~244 — the number the 145-node graph was measured at. A wide band
    // guards the property, not the arithmetic.
    const h = harness();
    const { nodes, edges } = graph(145);
    h.session.handle({ type: 'start', gen: 1, nodes, edges });
    h.untilQuiet();
    expect(h.sent.length).toBeGreaterThan(220);
    expect(h.sent.length).toBeLessThan(290);
  });

  it('lays a 145-node graph out the same as a direct d3 run', () => {
    // The worker round-trip must not change the layout — only which thread
    // computes it. Stepping the session and stepping a raw simulation the
    // same number of times run the identical instruction sequence, so the
    // positions should agree to floating-point exactness.
    const h = harness();
    const a = graph(145);
    h.session.handle({ type: 'start', gen: 1, nodes: a.nodes, edges: a.edges });
    h.untilQuiet();

    const ticks = h.sent.length;
    const last = h.sent.at(-1);
    expect(last?.type).toBe('end');
    if (last?.type !== 'end') return;

    const b = graph(145);
    const direct = buildSimulation(b.nodes, b.edges);
    direct.tick(ticks);

    let worst = 0;
    for (let i = 0; i < 145; i++) {
      const n = b.nodes[i];
      const dx = Math.abs((n?.x ?? 0) - (last.positions[i * 2] ?? NaN));
      const dy = Math.abs((n?.y ?? 0) - (last.positions[i * 2 + 1] ?? NaN));
      worst = Math.max(worst, dx, dy);
    }
    expect(worst).toBeLessThan(1e-6);

    // And it is a layout, not a collapse: the settled graph spans real space.
    const xs = [...last.positions.filter((_, i) => i % 2 === 0)];
    const span = Math.max(...xs) - Math.min(...xs);
    expect(span).toBeGreaterThan(50);
  });
});

describe('drag', () => {
  const settle = () => {
    const h = harness();
    const { nodes, edges } = graph(40);
    const byId = new Map(nodes.map((n, i) => [n.id, i]));
    h.session.handle({ type: 'start', gen: 1, nodes, edges });
    h.untilQuiet();
    return { h, byId };
  };

  it('reheat resumes the loop, pins hold a node where the drag left it', () => {
    const { h, byId } = settle();
    const settled = h.sent.length;

    h.session.handle({ type: 'reheat', target: 0.2 });
    expect(h.isQuiet()).toBe(false);
    h.session.handle({ type: 'pin', id: 'n7', x: 500, y: -400 });
    h.frames(30);
    expect(h.sent.length).toBeGreaterThan(settled);

    const i = byId.get('n7') ?? -1;
    const last = h.sent.at(-1);
    expect(last?.positions[i * 2]).toBe(500);
    expect(last?.positions[i * 2 + 1]).toBe(-400);

    // Releasing the drag lets the loop decay to a second, final settle.
    h.session.handle({ type: 'reheat', target: 0 });
    h.untilQuiet();
    expect(h.sent.at(-1)?.type).toBe('end');
    expect(h.sent.length).toBeGreaterThan(settled + 30);
  });

  it('pin into a settled simulation does not animate it', () => {
    // Protocol rule: fixing a position never starts the loop on its own —
    // the main thread sends reheat first, exactly like the old
    // alphaTarget(0.2).restart(). A stray pin must not wake a quiet worker.
    const { h } = settle();
    const settled = h.sent.length;
    h.session.handle({ type: 'pin', id: 'n3', x: 100, y: 100 });
    expect(h.isQuiet()).toBe(true);
    expect(h.sent).toHaveLength(settled);
  });
});

describe('restart and teardown', () => {
  it('a new start replaces the run and stamps messages with the new gen', () => {
    const h = harness();
    const first = graph(60);
    h.session.handle({ type: 'start', gen: 1, nodes: first.nodes, edges: first.edges });
    h.frames(5);
    expect(h.sent.every((m) => m.gen === 1)).toBe(true);

    const second = graph(20);
    h.session.handle({ type: 'start', gen: 2, nodes: second.nodes, edges: second.edges });
    h.untilQuiet();
    const after = h.sent.slice(5);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((m) => m.gen === 2)).toBe(true);
    expect(after.at(-1)?.positions).toHaveLength(40);
  });

  it('unpinAll releases every fix and settles again', () => {
    const h = harness();
    const { nodes, edges } = graph(30);
    h.session.handle({ type: 'start', gen: 1, nodes, edges });
    h.session.handle({ type: 'reheat', target: 0.2 });
    h.session.handle({ type: 'pin', id: 'n1', x: 300, y: 300 });
    h.session.handle({ type: 'pin', id: 'n2', x: -300, y: -300 });
    h.frames(10);

    h.session.handle({ type: 'unpinAll' });
    h.untilQuiet();
    expect(h.sent.at(-1)?.type).toBe('end');
    expect(nodes.every((n) => n.fx === null && n.fy === null)).toBe(true);
  });

  it('stop kills the loop; nothing more is ever posted', () => {
    const h = harness();
    const { nodes, edges } = graph(30);
    h.session.handle({ type: 'start', gen: 1, nodes, edges });
    h.frames(5);
    h.session.handle({ type: 'stop' });
    const count = h.sent.length;
    h.frames(50);
    expect(h.sent).toHaveLength(count);
    h.session.dispose();
    expect(h.isQuiet()).toBe(true);
  });
});

describe('per-tick cost at scale', () => {
  it('a 2,000-node tick stays bounded', () => {
    // The structural guarantee is that this loop runs in the worker, not on
    // the main thread. What a measurement can add: the per-tick CPU itself is
    // nowhere near a frame budget (d3's many-body is quadtree-accelerated —
    // measured ~8 ms median at 2,000 nodes), so ticks are a bounded chore on
    // whichever thread hosts them. The bound is on the fastest sample, which
    // CPU contention in a parallel test run can only push up, never down.
    const { nodes, edges } = graph(2000);
    const sim = buildSimulation(nodes, edges);
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      sim.tick();
      samples.push(performance.now() - t0);
    }
    const fastest = samples.reduce((a, b) => Math.min(a, b), Infinity);
    expect(fastest).toBeLessThan(50);
    expect(nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
  });
});
