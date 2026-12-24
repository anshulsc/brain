import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Minus, Plus } from 'lucide-react';

import { IconButton } from '@/components/ui/Button';
import { AREA_LABEL, resolvePalette, type Palette } from '@/core/domain/areas';
import type { Fruit, GardenModel } from '@/core/domain/garden';
import { useTheme } from '@/core/state/theme';
import { cx } from '@/core/utils/cx';
import type { NodeType } from '@/types/node';

/**
 * The garden, on a canvas.
 *
 * Canvas for the same reason the graph is canvas: a full garden is several
 * thousand branch segments, and that is several thousand DOM nodes and a style
 * recalculation per frame if it is SVG.
 *
 * Nothing here animates on its own. `cut` is a date, owned by the route and
 * moved by the scrubber; everything with a later date is simply not painted.
 * That is the whole growth mechanism — no simulation, no idle loop, no
 * permanent breathing (DESIGN.md §5), and a garden left open on a second
 * monitor costs nothing.
 */
interface Props {
  model: GardenModel;
  /** Ids to keep at full strength; everything else dims. Empty = no dimming. */
  lit: ReadonlySet<string>;
  /** Nothing dated after this exists yet. */
  cut: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
}

const DIM = 0.14;
const CLICK_SLOP = 3;
/** How long a fruit takes to swell in, as a fraction of the whole span. */
const RIPEN = 0.012;

/** Type is carried by shape, area by colour — never both by colour
 *  (DATAMODEL.md §2). Five shapes, because a sixth is not legible at 6px. */
type Shape = 'round' | 'diamond' | 'square' | 'wedge' | 'ring';

const SHAPE: Record<NodeType, Shape> = {
  idea: 'diamond',
  task: 'square',
  habit: 'square',
  ritual: 'square',
  project: 'wedge',
  application: 'wedge',
  course: 'wedge',
  person: 'ring',
  paper: 'round',
  note: 'round',
  link: 'round',
  book: 'round',
  watch: 'round',
  document: 'round',
  area: 'ring',
};

export function GardenCanvas({ model, lit, cut, selectedId, onSelect, onOpen }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);

  /** Pan and zoom, in a ref: they change every frame of a drag and must not
   *  each cost a React render. */
  const view = useRef({ x: 0, y: 0, k: 1 });
  const sizeRef = useRef({ w: 0, h: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchDist = useRef<number | null>(null);
  const drag = useRef<{ start: [number, number]; last: [number, number]; moved: boolean } | null>(
    null,
  );
  const drawRef = useRef<() => void>(() => undefined);
  const palette = useRef<Palette>({});
  /** Once the view has been moved by hand, a resize must not throw it away. */
  const moved = useRef(false);

  const fit = useCallback(() => {
    const { w, h } = sizeRef.current;
    const { minX, minY, maxX, maxY } = model.bounds;
    const worldW = Math.max(1, maxX - minX);
    const worldH = Math.max(1, maxY - minY);
    // Never magnified past life size: a garden of three nodes blown up to fill
    // a 27-inch screen looks like an error, not an achievement.
    const k = Math.min(1.15, Math.min(w / worldW, h / worldH) * 0.94);
    view.current = {
      k,
      x: (w - worldW * k) / 2 - minX * k,
      y: (h - worldH * k) / 2 - minY * k,
    };
  }, [model]);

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
    const dimming = lit.size > 0;
    const span = Math.max(1, model.range.to - model.range.from);

    // The ground. One hairline per terrace, and the only straight line here.
    ctx.strokeStyle = paint('__hair');
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = 1 / k;
    for (const row of model.rows) {
      ctx.beginPath();
      ctx.moveTo(row.from, row.y);
      ctx.lineTo(row.to, row.y);
      ctx.stroke();
    }

    const showLabels = k > 1.3;

    for (const plot of model.plots) {
      const colour = paint(plot.area);
      const live = plot.fruit.filter((f) => f.at <= cut);
      // A tree nobody has filtered for fades as a whole — dimming only its
      // fruit would leave a lit skeleton, which reads as the opposite.
      const anyLit = !dimming || live.some((f) => lit.has(f.id));
      const wood = anyLit ? 1 : DIM;

      ctx.lineCap = 'round';
      for (const b of plot.branches) {
        if (b.at > cut) continue;
        // Thick, low wood carries more colour than a twig — the trunk is the
        // part that says which area this is from across the room.
        ctx.globalAlpha = wood * Math.min(0.9, 0.26 + b.width * 0.13);
        ctx.strokeStyle = colour;
        ctx.lineWidth = Math.max(0.4, b.width);
        ctx.beginPath();
        ctx.moveTo(b.x1, b.y1);
        ctx.quadraticCurveTo(b.cx, b.cy, b.x2, b.y2);
        ctx.stroke();
      }

      ctx.fillStyle = colour;
      for (const leaf of plot.leaves) {
        if (leaf.at > cut) continue;
        ctx.globalAlpha = wood * 0.22;
        ctx.beginPath();
        ctx.arc(leaf.x, leaf.y, leaf.r, 0, Math.PI * 2);
        ctx.fill();
      }

      for (const f of live) {
        const on = !dimming || lit.has(f.id);
        // Swell in as the scrubber passes: a fruit that pops into existence at
        // full size reads as a glitch.
        const ripe = Math.min(1, (cut - f.at) / (span * RIPEN));
        const r = f.r * (0.35 + 0.65 * ripe * ripe);
        ctx.globalAlpha = on ? 1 : DIM;
        ctx.fillStyle = colour;
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1.4 / k;
        traceFruit(ctx, f, r);

        const ringed = f.id === selectedId || f.id === hoverId;
        if (ringed) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = paint('__ink');
          ctx.lineWidth = 1.5 / k;
          ctx.beginPath();
          ctx.arc(f.x, f.y, r + 3.5 / k, 0, Math.PI * 2);
          ctx.stroke();
        }

        if ((showLabels && on) || ringed) {
          ctx.globalAlpha = on ? 0.8 : DIM;
          ctx.fillStyle = paint('__label');
          ctx.font = `${String(10 / k)}px ui-sans-serif, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(clip(f.title), f.x, f.y + r + 4 / k);
        }
      }

      // The area's name, on the ground under its trunk. Always legible: this
      // is the one label that makes the garden readable rather than pretty.
      ctx.globalAlpha = anyLit ? 0.75 : DIM;
      ctx.fillStyle = paint('__faint');
      ctx.font = `${String(9 / k)}px ui-monospace, SFMono-Regular, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(
        `${AREA_LABEL[plot.area].toLowerCase()} · ${String(live.length)}`,
        plot.x,
        plot.y + 8 / k,
      );
    }

    ctx.restore();
  }, [model, lit, cut, selectedId, hoverId]);

  // Read the palette once per theme. `theme` is a dependency because the
  // canvas is the one surface CSS cannot repaint on its own.
  const theme = useTheme((s) => s.theme);
  useEffect(() => {
    palette.current = resolvePalette();
    drawRef.current();
  }, [theme]);
  useEffect(() => {
    drawRef.current = draw;
    draw();
  }, [draw]);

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
      if (!moved.current) fit();
      drawRef.current();
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    return () => {
      ro.disconnect();
    };
  }, [fit]);

  // A garden that has grown a new tree is a different shape; refit unless the
  // view is the owner's, in which case leave it exactly where it was left.
  useEffect(() => {
    if (moved.current) return;
    fit();
    drawRef.current();
  }, [fit]);

  /* ── Pointer ─────────────────────────────────────────────────────────── */
  const toWorld = (clientX: number, clientY: number): [number, number] => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return [0, 0];
    const { x, y, k } = view.current;
    return [(clientX - rect.left - x) / k, (clientY - rect.top - y) / k];
  };

  const fruitAt = (wx: number, wy: number): Fruit | null => {
    let best: Fruit | null = null;
    let bestDist = Infinity;
    for (const plot of model.plots) {
      for (const f of plot.fruit) {
        if (f.at > cut) continue;
        const d = Math.hypot(f.x - wx, f.y - wy);
        // 10px of slack at any zoom — the same thumb-sized target the graph
        // uses (DESIGN.md §6).
        if (d < f.r + 10 / view.current.k && d < bestDist) {
          best = f;
          bestDist = d;
        }
      }
    }
    return best;
  };

  const zoomAbout = (px: number, py: number, factor: number) => {
    const v = view.current;
    const next = Math.min(6, Math.max(0.15, v.k * factor));
    v.x = px - ((px - v.x) / v.k) * next;
    v.y = py - ((py - v.y) / v.k) * next;
    v.k = next;
    moved.current = true;
    drawRef.current();
  };

  const zoomCentre = (factor: number) => {
    const { w, h } = sizeRef.current;
    zoomAbout(w / 2, h / 2, factor);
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
            drag.current = null;
            pinchDist.current = pinchSpan();
            return;
          }
          drag.current = {
            start: [e.clientX, e.clientY],
            last: [e.clientX, e.clientY],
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
            setHoverId(fruitAt(wx, wy)?.id ?? null);
            return;
          }

          const dx = e.clientX - d.last[0];
          const dy = e.clientY - d.last[1];
          d.last = [e.clientX, e.clientY];

          // Measured from where the press began: per-frame distance makes a
          // slow drag read as a click.
          if (!d.moved && Math.hypot(e.clientX - d.start[0], e.clientY - d.start[1]) > CLICK_SLOP) {
            d.moved = true;
          }
          if (!d.moved) return;

          // Trees are rooted. There is nothing to drag but the view itself,
          // which is the honest difference between this and the graph.
          view.current.x += dx;
          view.current.y += dy;
          moved.current = true;
          drawRef.current();
        }}
        onPointerUp={(e) => {
          pointers.current.delete(e.pointerId);
          if (pointers.current.size < 2) pinchDist.current = null;
          const d = drag.current;
          drag.current = null;
          if (!d || d.moved) return;
          const [wx, wy] = toWorld(e.clientX, e.clientY);
          const hit = fruitAt(wx, wy);
          onSelect(hit && hit.id !== selectedId ? hit.id : null);
        }}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          pinchDist.current = null;
          drag.current = null;
        }}
        onLostPointerCapture={(e) => {
          pointers.current.delete(e.pointerId);
          pinchDist.current = null;
          drag.current = null;
        }}
        onDoubleClick={(e) => {
          const [wx, wy] = toWorld(e.clientX, e.clientY);
          const hit = fruitAt(wx, wy);
          if (hit) onOpen(hit.id);
        }}
        onWheel={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          zoomAbout(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.12 : 0.89);
        }}
      />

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
          label="Fit the garden"
          size="sm"
          className="bg-base/90 border-hair"
          onClick={() => {
            moved.current = false;
            fit();
            drawRef.current();
          }}
        >
          <Maximize2 size={12} strokeWidth={1.5} />
        </IconButton>
      </div>
    </div>
  );
}

/** Fill the fruit in the shape its type wears. */
function traceFruit(ctx: CanvasRenderingContext2D, f: Fruit, r: number): void {
  const shape = SHAPE[f.type];
  ctx.beginPath();
  if (shape === 'diamond') {
    ctx.moveTo(f.x, f.y - r * 1.25);
    ctx.lineTo(f.x + r * 1.1, f.y);
    ctx.lineTo(f.x, f.y + r * 1.25);
    ctx.lineTo(f.x - r * 1.1, f.y);
    ctx.closePath();
    ctx.fill();
  } else if (shape === 'square') {
    const s = r * 0.92;
    ctx.rect(f.x - s, f.y - s, s * 2, s * 2);
    ctx.fill();
  } else if (shape === 'wedge') {
    ctx.moveTo(f.x, f.y - r * 1.3);
    ctx.lineTo(f.x + r * 1.15, f.y + r * 0.85);
    ctx.lineTo(f.x - r * 1.15, f.y + r * 0.85);
    ctx.closePath();
    ctx.fill();
  } else if (shape === 'ring') {
    ctx.arc(f.x, f.y, Math.max(0.8, r - 0.8), 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

const clip = (t: string): string => (t.length > 26 ? `${t.slice(0, 25)}…` : t);
