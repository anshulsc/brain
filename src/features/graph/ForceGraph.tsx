import { useCallback, useEffect, useRef, useState } from 'react';
import type { Simulation } from 'd3-force';
import { Maximize2, Minus, Plus } from 'lucide-react';

import { IconButton } from '@/components/ui/Button';
import { resolvePalette, type Palette } from '@/core/domain/areas';
import type { GraphEdge, GraphModel, GraphNode } from '@/core/domain/graph';
import { useTheme } from '@/core/state/theme';
import { cx } from '@/core/utils/cx';
import { log } from '@/core/utils/log';

import { buildHitGrid, type HitGrid } from './hitGrid';
import { buildSimulation, radiusOf, settleSync, type SimLink, type SimNode } from './simulation';
import type { WorkerOut } from './simulationSession';

/**
 * The graph, on a canvas.
 *
 * Canvas rather than SVG because 2,000 nodes is 2,000 DOM elements and a style
 * recalculation every frame; here it is one element and a draw loop (ADR 0001
 * §3 — d3-force for the physics, our own painting).
 *
 * The physics runs in a Web Worker (`simulation.worker.ts`): the worker holds
 * a copy of the nodes, ticks d3-force and streams positions back; this thread
 * owns painting, pan/zoom, and hit-testing (a uniform bucket grid,
 * `hitGrid.ts`, in place of the old per-event brute-force loop). Layout ticks
 * are the app's main long-task risk as node count grows; keeping them off the
 * main thread is the point. The worker stops posting once the layout settles,
 * so an idle graph is silent on both threads.
 *
 * The worker owns a *copy* of the model's nodes, and so does the renderer.
 * d3-force works by mutating `x`/`y`/`vx`/`vy` in place, and the model is a
 * memoised value the route also reads — letting the physics write into it
 * would mean the "pure model" from lib/graph.ts silently carried simulation
 * coordinates, and every other consumer would see them.
 *
 * Drag impulses travel main→worker (`pin` messages), but the dragged node
 * also moves in this thread's copies immediately, in the same frame as the
 * pointer event — interaction latency is the thing being defended, so a node
 * never waits on a worker round-trip.
 *
 * Two main-thread fallbacks keep the physics local exactly as they were:
 * `prefers-reduced-motion` (one synchronous settle, no animation at all) and
 * environments without module workers.
 */
interface Props {
  model: GraphModel;
  /** Ids to keep at full strength; everything else dims. Empty = no dimming. */
  highlight: ReadonlySet<string>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
  /** At or below this many nodes, labels are always on. */
  labelThreshold?: number;
}

const DIM = 0.14;
const CLICK_SLOP = 3;

export function ForceGraph({
  model,
  highlight,
  selectedId,
  onSelect,
  onOpen,
  labelThreshold = 90,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  /** Main-thread simulation — the reduced-motion / no-worker fallback only. */
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const workerRef = useRef<Worker | null>(null);
  /** Worker construction threw once; don't retry every model change. */
  const workerDeadRef = useRef(false);
  /** Generation of the model last posted to the worker; stale ticks drop. */
  const genRef = useRef(0);
  const [hoverId, setHoverId] = useState<string | null>(null);

  /** The renderer's own mutable physics state. */
  const simNodes = useRef<GraphNode[]>([]);
  const simEdges = useRef<GraphEdge[]>([]);
  /** Hit-test index over `simNodes`; rebuilt whenever positions move. */
  const gridRef = useRef<HitGrid | null>(null);

  /** Pan and zoom. In a ref because they change every frame of a drag and must
   *  not each cost a React render. */
  const view = useRef({ x: 0, y: 0, k: 1 });
  const sizeRef = useRef({ w: 0, h: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchDist = useRef<number | null>(null);
  const drag = useRef<{
    start: [number, number];
    last: [number, number];
    node: GraphNode | null;
    moved: boolean;
  } | null>(null);
  const drawRef = useRef<() => void>(() => undefined);
  /** Read from CSS once per theme rather than on every painted frame. */
  const palette = useRef<Palette>({});

  /** Positions moved — the hit grid goes stale with them. One O(n) sweep per
   *  position write, so pointer queries never walk the node list. */
  const refreshGrid = useCallback(() => {
    gridRef.current = buildHitGrid(simNodes.current);
  }, []);

  /* ── Painting ────────────────────────────────────────────────────────── */
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const { w, h } = sizeRef.current;
    const dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const { x: tx, y: ty, k } = view.current;
    ctx.translate(tx, ty);
    ctx.scale(k, k);

    const paint = (key: string): string => palette.current[key] ?? palette.current.__fallback ?? '#7a766f';

    const dimming = highlight.size > 0;
    const lit = (id: string) => !dimming || highlight.has(id);

    // Edges first, underneath. Hairlines — an edge is a relationship, not a pipe.
    ctx.lineWidth = 1 / k;
    for (const e of simEdges.current) {
      const a = e.source;
      const b = e.target;
      // Edge endpoints are resolved to node objects when the model lands;
      // until then there is nothing to draw between.
      if (typeof a === 'string' || typeof b === 'string') continue;
      const on = lit(a.id) && lit(b.id);
      ctx.globalAlpha = on ? (e.inferred ? 0.18 : 0.34) : DIM * 0.5;
      ctx.strokeStyle = on && dimming ? paint('__accent') : paint('__hair');
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    const showLabels = simNodes.current.length <= labelThreshold || k > 1.6;

    for (const n of simNodes.current) {
      const on = lit(n.id);
      const r = radiusOf(n);
      ctx.globalAlpha = on ? 1 : DIM;
      ctx.fillStyle = n.sharing === 'incoming'
        ? paint('__sharedIn')
        : n.sharing === 'outgoing' ? paint('__sharedOut') : paint(n.area);
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.fill();

      if (n.sharing) {
        ctx.strokeStyle = paint(n.sharing === 'incoming' ? '__sharedIn' : '__sharedOut');
        ctx.lineWidth = 1.25 / k;
        ctx.setLineDash(n.sharing === 'incoming' ? [2 / k, 2 / k] : []);
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 2 / k, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      const ringed = n.id === selectedId || n.id === hoverId;
      if (ringed) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = paint('__ink');
        ctx.lineWidth = 1.5 / k;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 3 / k, 0, Math.PI * 2);
        ctx.stroke();
      }

      if ((showLabels && on) || ringed) {
        ctx.globalAlpha = on ? 0.85 : DIM;
        ctx.fillStyle = paint('__label');
        ctx.font = `${String(10 / k)}px ui-sans-serif, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(clip(n.title), n.x, n.y + r + 3 / k);
      }
    }

    ctx.restore();
  }, [highlight, selectedId, hoverId, labelThreshold]);

  // Canvas colours are read from CSS custom properties once, because reading
  // them per frame is a layout query per frame. `theme` is a dependency so a
  // switch re-reads them — the canvas is the one surface CSS cannot repaint on
  // its own, and a light page with a charcoal graph on it is unmistakable.
  const theme = useTheme((s) => s.theme);
  useEffect(() => {
    palette.current = resolvePalette();
    drawRef.current();
  }, [theme]);
  useEffect(() => {
    drawRef.current = draw;
    draw();
  }, [draw]);

  /* ── The physics worker ──────────────────────────────────────────────── */
  const getWorker = useCallback((): Worker | null => {
    if (workerDeadRef.current || typeof Worker === 'undefined') return null;
    if (!workerRef.current) {
      try {
        const w = new Worker(new URL('./simulation.worker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (event: MessageEvent<WorkerOut>) => {
          const { gen, positions } = event.data;
          // From a superseded run: a newer `start` is already in flight.
          if (gen !== genRef.current) return;
          const ns = simNodes.current;
          for (let i = 0; i < ns.length; i++) {
            const n = ns[i];
            if (!n) continue;
            n.x = positions[i * 2] ?? n.x;
            n.y = positions[i * 2 + 1] ?? n.y;
          }
          refreshGrid();
          // Reads the ref rather than closing over `draw`: the worker outlives
          // several `draw` identities (every hover makes a new one), and a
          // stale closure would paint the previous frame's highlight.
          drawRef.current();
        };
        w.onerror = (event) => {
          event.preventDefault();
          log.error('Graph physics worker failed; using main-thread layout.', event.message);
          w.onmessage = null;
          w.onerror = null;
          w.terminate();
          if (workerRef.current === w) workerRef.current = null;
          workerDeadRef.current = true;
          genRef.current += 1;
          simRef.current?.stop();
          const sim = buildSimulation(simNodes.current, simEdges.current);
          sim.on('tick', () => {
            refreshGrid();
            drawRef.current();
          });
          simRef.current = sim;
          if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) settleSync(sim);
        };
        workerRef.current = w;
      } catch {
        workerDeadRef.current = true;
        return null;
      }
    }
    return workerRef.current;
  }, [refreshGrid]);

  useEffect(
    () => () => {
      const worker = workerRef.current;
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
      }
      workerRef.current = null;
      simRef.current?.stop();
      simRef.current = null;
    },
    [],
  );

  /* ── Simulation ──────────────────────────────────────────────────────── */
  useEffect(() => {
    simRef.current?.stop();
    simRef.current = null;

    // Copies: the physics writes into these, never into the model. Edge
    // endpoints are resolved to those copies here so the painter never depends
    // on where the physics runs (d3's forceLink used to do this on tick one).
    const nodes = model.nodes.map((n) => ({ ...n }));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edges: GraphEdge[] = model.edges.map((e) => ({
      ...e,
      source: typeof e.source === 'string' ? (byId.get(e.source) ?? e.source) : e.source,
      target: typeof e.target === 'string' ? (byId.get(e.target) ?? e.target) : e.target,
    }));
    simNodes.current = nodes;
    simEdges.current = edges;

    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const worker = reduced ? null : getWorker();

    if (worker) {
      // The physics reads identity, position and degree only — titles and
      // areas never influence a force, so they never cross the boundary
      // (simulation.ts). Positions stream back by index, same order as sent.
      simRef.current = null;
      worker.postMessage({
        type: 'start',
        gen: ++genRef.current,
        nodes: nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, degree: n.degree })),
        edges: edges.map((e) => ({
          source: typeof e.source === 'string' ? e.source : e.source.id,
          target: typeof e.target === 'string' ? e.target : e.target.id,
        })),
      });
      refreshGrid();
      drawRef.current();
      return;
    }

    // Main-thread fallbacks: reduced motion (one synchronous settle — the
    // layout arrives already still, identical to what the worker would have
    // computed) or a browser without module workers (settle-then-stop as
    // before, on d3's own timer).
    const sim = buildSimulation(nodes, edges);
    sim.on('tick', () => {
      refreshGrid();
      drawRef.current();
    });
    simRef.current = sim;
    if (reduced) settleSync(sim);

    refreshGrid();
    drawRef.current();

    return () => {
      sim.stop();
      simRef.current = null;
    };
  }, [model, getWorker, refreshGrid]);

  /* ── Size ────────────────────────────────────────────────────────────── */
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      sizeRef.current = { w: rect.width, h: rect.height };
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      canvas.style.width = `${String(rect.width)}px`;
      canvas.style.height = `${String(rect.height)}px`;
      // Origin at the middle: the simulation is centred on (0,0).
      view.current.x = rect.width / 2;
      view.current.y = rect.height / 2;
      drawRef.current();
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    return () => {
      ro.disconnect();
    };
  }, []);

  /* ── Pointer ─────────────────────────────────────────────────────────── */
  const toWorld = (clientX: number, clientY: number): [number, number] => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return [0, 0];
    const { x, y, k } = view.current;
    return [(clientX - rect.left - x) / k, (clientY - rect.top - y) / k];
  };

  const nodeAt = (wx: number, wy: number): GraphNode | null =>
    // 10px of slack at any zoom — DESIGN.md §6's "larger hit targets", and
    // most of why this is usable with a thumb.
    gridRef.current?.nearest(wx, wy, 10 / view.current.k) ?? null;

  /** A drag impulse: d3's alphaTarget semantics, whichever thread owns the
   *  physics. Positive targets start the loop; zero just lets a running one
   *  decay back to settled. */
  const reheat = (target: number) => {
    const sim = simRef.current;
    if (sim) {
      sim.alphaTarget(target);
      if (target > 0) sim.restart();
    } else {
      workerRef.current?.postMessage({ type: 'reheat', target });
    }
  };

  /** Zoom about a fixed screen point, so whatever is under the cursor — or
   *  under the midpoint of two fingers — stays under it. */
  const zoomAbout = (px: number, py: number, factor: number) => {
    const v = view.current;
    const next = Math.min(4, Math.max(0.2, v.k * factor));
    v.x = px - ((px - v.x) / v.k) * next;
    v.y = py - ((py - v.y) / v.k) * next;
    v.k = next;
    drawRef.current();
  };

  const zoomCentre = (factor: number) => {
    const { w, h } = sizeRef.current;
    zoomAbout(w / 2, h / 2, factor);
  };

  /** Back to the centre at 1×, with every pinned node released — on this
   *  thread's copies and on whichever side owns the physics. */
  const resetView = () => {
    const { w, h } = sizeRef.current;
    view.current = { x: w / 2, y: h / 2, k: 1 };
    unpinAll(simNodes.current);
    const sim = simRef.current;
    if (sim) {
      sim.alphaTarget(0).alpha(0.7).restart();
    } else {
      workerRef.current?.postMessage({ type: 'unpinAll' });
    }
    drawRef.current();
  };

  const pinchSpan = (): number | null => {
    const [a, b] = [...pointers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null;
  };

  return (
    <div ref={wrapRef} className="relative w-full h-full touch-none">
      <canvas
        ref={canvasRef}
        className={cx('block w-full h-full', hoverId ? 'cursor-pointer' : 'cursor-grab')}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pointers.current.size === 2) {
            // A second finger means pinch, not drag.
            drag.current = null;
            pinchDist.current = pinchSpan();
            return;
          }
          const [wx, wy] = toWorld(e.clientX, e.clientY);
          drag.current = {
            start: [e.clientX, e.clientY],
            last: [e.clientX, e.clientY],
            node: nodeAt(wx, wy),
            moved: false,
          };
        }}
        onPointerMove={(e) => {
          const tracked = pointers.current.get(e.pointerId);
          if (tracked) {
            tracked.x = e.clientX;
            tracked.y = e.clientY;
          }

          if (pointers.current.size === 2) {
            const next = pinchSpan();
            const prev = pinchDist.current;
            const rect = canvasRef.current?.getBoundingClientRect();
            const [a, b] = [...pointers.current.values()];
            if (next && prev && prev > 0 && rect && a && b) {
              zoomAbout((a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top, next / prev);
            }
            pinchDist.current = next;
            return;
          }

          const d = drag.current;
          if (!d) {
            const [wx, wy] = toWorld(e.clientX, e.clientY);
            setHoverId(nodeAt(wx, wy)?.id ?? null);
            return;
          }

          const dx = e.clientX - d.last[0];
          const dy = e.clientY - d.last[1];
          d.last = [e.clientX, e.clientY];

          // Measured from where the press began, not from the previous frame:
          // per-frame distance makes a slow drag read as a click.
          if (!d.moved && Math.hypot(e.clientX - d.start[0], e.clientY - d.start[1]) > CLICK_SLOP) {
            d.moved = true;
            if (d.node) {
              // Only now is this really a drag, so only now reheat the physics.
              reheat(0.2);
              d.node.fx = d.node.x;
              d.node.fy = d.node.y;
            }
          }
          if (!d.moved) return;

          if (d.node) {
            const fx = (d.node.fx ?? d.node.x) + dx / view.current.k;
            const fy = (d.node.fy ?? d.node.y) + dy / view.current.k;
            // The worker will converge to this position over its next ticks,
            // but the node under the pointer moves this frame — a drag that
            // waits on a message round-trip is exactly the INP failure this
            // worker exists to prevent.
            d.node.fx = fx;
            d.node.fy = fy;
            d.node.x = fx;
            d.node.y = fy;
            if (!simRef.current) {
              workerRef.current?.postMessage({ type: 'pin', id: d.node.id, x: fx, y: fy });
            }
            refreshGrid();
            drawRef.current();
          } else {
            view.current.x += dx;
            view.current.y += dy;
            drawRef.current();
          }
        }}
        onPointerUp={(e) => {
          pointers.current.delete(e.pointerId);
          if (pointers.current.size < 2) pinchDist.current = null;
          const d = drag.current;
          drag.current = null;
          if (!d) return;

          if (d.moved) {
            // Dropped where it was left, and pinned there. Dragging a node
            // somewhere is a statement about where it belongs; springing back
            // would throw that away. "Reset view" unpins everything.
            reheat(0);
            return;
          }
          onSelect(d.node && d.node.id !== selectedId ? d.node.id : null);
        }}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          pinchDist.current = null;
          const activeDrag = drag.current;
          drag.current = null;
          if (activeDrag?.moved && activeDrag.node) reheat(0);
        }}
        onLostPointerCapture={(e) => {
          pointers.current.delete(e.pointerId);
          pinchDist.current = null;
          const activeDrag = drag.current;
          drag.current = null;
          if (activeDrag?.moved && activeDrag.node) reheat(0);
        }}
        onDoubleClick={(e) => {
          const [wx, wy] = toWorld(e.clientX, e.clientY);
          const hit = nodeAt(wx, wy);
          if (hit) onOpen(hit.id);
        }}
        onWheel={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          zoomAbout(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.12 : 0.89);
        }}
      />

      {/* Zoom without a wheel, and a way back when something has been dragged
          off screen. */}
      <div className="absolute right-3 bottom-3 flex flex-col gap-1">
        <IconButton
          label="Zoom in"
          size="sm"
          className="bg-base/90 border-hair"
          onClick={() => {
            zoomCentre(1.25);
          }}
        >
          <Plus size={13} strokeWidth={1.5} />
        </IconButton>
        <IconButton
          label="Zoom out"
          size="sm"
          className="bg-base/90 border-hair"
          onClick={() => {
            zoomCentre(0.8);
          }}
        >
          <Minus size={13} strokeWidth={1.5} />
        </IconButton>
        <IconButton
          label="Reset view"
          size="sm"
          className="bg-base/90 border-hair"
          onClick={resetView}
        >
          <Maximize2 size={12} strokeWidth={1.5} />
        </IconButton>
      </div>

      {hoverId && <HoverLabel nodes={model.nodes} id={hoverId} />}
    </div>
  );
}

function HoverLabel({ nodes, id }: { nodes: readonly GraphNode[]; id: string }) {
  const node = nodes.find((n) => n.id === id);
  if (!node) return null;
  const { degree } = node;
  return (
    <div className="pointer-events-none absolute left-3 bottom-3 max-w-[min(340px,70%)] rounded-xs border border-hair bg-base/95 px-3 py-2 backdrop-blur-sm">
      <p className="truncate text-sm text-ink-hi">{node.title}</p>
      <p className="text-2xs text-ink-faint">
        {node.type} ·{' '}
        {degree === 0 ? 'no connections' : `${String(degree)} connection${degree === 1 ? '' : 's'}`}
        {' · double-click to open'}
      </p>
    </div>
  );
}

const clip = (t: string): string => (t.length > 26 ? `${t.slice(0, 25)}…` : t);

/** "Reset view" releases every drag pin. Module scope so the React Compiler
 *  doesn't tie the mutation to a hook argument (CLAUDE.md §Data's known
 *  incompatibilities: no new ones). */
function unpinAll(nodes: GraphNode[]): void {
  for (const n of nodes) {
    n.fx = null;
    n.fy = null;
  }
}
