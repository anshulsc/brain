/**
 * Infinite Spatial Canvas domain engine (FEAT-24).
 *
 * Pure TypeScript + Zod v4 (named imports only!) schema for spatial boards
 * persisted as Brain `document` nodes (`tags: ['canvas']`, `fields.canvasJson`),
 * coordinate/viewport transforms, hit-testing, curved SVG connector geometry,
 * and Frame-to-Spec exporter for Agent Studio.
 */
import {
  array,
  boolean,
  literal,
  number,
  object,
  string,
  enum as zenum,
  type infer as Infer,
} from 'zod';

import { EDGE_RELS } from '@/types/edge';
import { AREA_IDS, type BrainNode } from '@/types/node';

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2.0;
export const DEFAULT_GRID_SIZE = 24;

export const CANVAS_CARD_KINDS = ['node', 'sticky', 'reference', 'agent_run'] as const;
export type CanvasCardKind = (typeof CANVAS_CARD_KINDS)[number];

const areaIdSchema = zenum(AREA_IDS);
const edgeRelSchema = zenum(EDGE_RELS);

export const canvasViewportSchema = object({
  x: number(),
  y: number(),
  zoom: number().min(MIN_ZOOM).max(MAX_ZOOM),
});

export const canvasCardSchema = object({
  id: string().min(1),
  kind: zenum(CANVAS_CARD_KINDS),
  x: number(),
  y: number(),
  width: number().min(120).max(1600),
  height: number().min(72).max(1600),
  title: string().max(300),
  body: string().max(20_000).optional(),
  /** Linked Brain node id for `kind === 'node'`. */
  nodeId: string().min(1).optional(),
  area: areaIdSchema.optional(),
  /** Workspace file path or PDF identifier for `kind === 'reference'`. */
  refPath: string().max(500).optional(),
  /** Line number or PDF page number for `kind === 'reference'`. */
  refLine: number().int().positive().optional(),
  /** Orchestration run id + status badge for `kind === 'agent_run'`. */
  runId: string().min(1).optional(),
  runStatus: string().max(60).optional(),
  zIndex: number().int().optional(),
});

export const canvasConnectorSchema = object({
  id: string().min(1),
  fromCardId: string().min(1),
  toCardId: string().min(1),
  label: string().max(120).optional(),
  rel: edgeRelSchema.optional(),
  syncedToGraph: boolean().optional(),
});

export const canvasFrameSchema = object({
  id: string().min(1),
  title: string().min(1).max(200),
  x: number(),
  y: number(),
  width: number().min(200).max(4000),
  height: number().min(160).max(4000),
  area: areaIdSchema.optional(),
});

export const canvasBoardSchema = object({
  version: literal(1),
  id: string().min(1),
  title: string().min(1).max(200),
  cards: array(canvasCardSchema),
  connectors: array(canvasConnectorSchema),
  frames: array(canvasFrameSchema),
  viewport: canvasViewportSchema,
  snapToGrid: boolean(),
  gridSize: number().int().min(8).max(96),
  updatedAt: string(),
});

export type CanvasViewport = Infer<typeof canvasViewportSchema>;
export type CanvasCard = Infer<typeof canvasCardSchema>;
export type CanvasConnector = Infer<typeof canvasConnectorSchema>;
export type CanvasFrame = Infer<typeof canvasFrameSchema>;
export type CanvasBoard = Infer<typeof canvasBoardSchema>;

export interface Point2D {
  x: number;
  y: number;
}

export interface Rect2D {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function createEmptyBoard(id: string, title = 'Untitled Canvas'): CanvasBoard {
  return {
    version: 1,
    id,
    title,
    cards: [],
    connectors: [],
    frames: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    snapToGrid: true,
    gridSize: DEFAULT_GRID_SIZE,
    updatedAt: new Date().toISOString(),
  };
}

/** Validate raw JSON string or object into a typed `CanvasBoard`, or null if invalid. */
export function parseCanvasBoard(raw: unknown): CanvasBoard | null {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  const parsed = canvasBoardSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function serializeCanvasBoard(board: CanvasBoard): string {
  return JSON.stringify(board);
}

/* ── Coordinate & Viewport Math ─────────────────────────────────────────── */

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(zoom.toFixed(3))));
}

/** Convert container-relative screen pixels to infinite world coordinates. */
export function screenToWorld(point: Point2D, viewport: CanvasViewport): Point2D {
  return {
    x: (point.x - viewport.x) / viewport.zoom,
    y: (point.y - viewport.y) / viewport.zoom,
  };
}

/** Convert infinite world coordinates to container-relative screen pixels. */
export function worldToScreen(point: Point2D, viewport: CanvasViewport): Point2D {
  return {
    x: point.x * viewport.zoom + viewport.x,
    y: point.y * viewport.zoom + viewport.y,
  };
}

/**
 * Zoom around a specific screen point (e.g. cursor position) so the world point
 * under the pointer stays anchored with zero drift.
 */
export function zoomAroundPoint(
  viewport: CanvasViewport,
  screenPoint: Point2D,
  targetZoom: number,
): CanvasViewport {
  const nextZoom = clampZoom(targetZoom);
  const worldBefore = screenToWorld(screenPoint, viewport);
  return {
    x: screenPoint.x - worldBefore.x * nextZoom,
    y: screenPoint.y - worldBefore.y * nextZoom,
    zoom: nextZoom,
  };
}

export function snapCoordinate(value: number, gridSize: number, enabled: boolean): number {
  if (!enabled || gridSize <= 0) return Math.round(value);
  return Math.round(value / gridSize) * gridSize;
}

/** Hit-test cards at a world point, returning the top-most (highest zIndex/order) card. */
export function hitTestCard(worldPoint: Point2D, cards: readonly CanvasCard[]): CanvasCard | null {
  let winner: CanvasCard | null = null;
  let bestZ = -Infinity;

  for (let i = 0; i < cards.length; i += 1) {
    const c = cards[i];
    if (!c) continue;
    if (
      worldPoint.x >= c.x &&
      worldPoint.x <= c.x + c.width &&
      worldPoint.y >= c.y &&
      worldPoint.y <= c.y + c.height
    ) {
      const z = c.zIndex ?? i;
      if (z >= bestZ) {
        bestZ = z;
        winner = c;
      }
    }
  }
  return winner;
}

function rectsIntersect(a: Rect2D, b: Rect2D): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

/** Return cards intersecting a selection marquee rect in world coordinates. */
export function cardsInMarquee(rect: Rect2D, cards: readonly CanvasCard[]): CanvasCard[] {
  const norm: Rect2D = {
    x: rect.width < 0 ? rect.x + rect.width : rect.x,
    y: rect.height < 0 ? rect.y + rect.height : rect.y,
    width: Math.abs(rect.width),
    height: Math.abs(rect.height),
  };
  return cards.filter((c) => rectsIntersect(norm, c));
}

/** Return cards whose center lies inside `frame`. */
export function cardsInFrame(frame: CanvasFrame, cards: readonly CanvasCard[]): CanvasCard[] {
  return cards.filter((c) => {
    const cx = c.x + c.width / 2;
    const cy = c.y + c.height / 2;
    return (
      cx >= frame.x &&
      cx <= frame.x + frame.width &&
      cy >= frame.y &&
      cy <= frame.y + frame.height
    );
  });
}

/** Compute bounding viewport that fits all cards and frames inside `container`. */
export function fitViewportToBoard(
  board: Pick<CanvasBoard, 'cards' | 'frames'>,
  container: { width: number; height: number },
  padding = 64,
): CanvasViewport {
  const items: Rect2D[] = [...board.frames, ...board.cards];
  if (items.length === 0 || container.width <= 0 || container.height <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const r of items) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }

  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const availW = Math.max(100, container.width - padding * 2);
  const availH = Math.max(100, container.height - padding * 2);
  const zoom = clampZoom(Math.min(availW / contentW, availH / contentH, 1.1));

  const x = (container.width - contentW * zoom) / 2 - minX * zoom;
  const y = (container.height - contentH * zoom) / 2 - minY * zoom;

  return { x: Math.round(x), y: Math.round(y), zoom };
}

export interface ConnectorGeometry {
  from: Point2D;
  to: Point2D;
  midpoint: Point2D;
  path: string;
}

/** Pick clean edge anchor points between two cards and build a smooth cubic Bezier SVG path. */
export function connectorGeometry(fromCard: CanvasCard, toCard: CanvasCard): ConnectorGeometry {
  const fc = { x: fromCard.x + fromCard.width / 2, y: fromCard.y + fromCard.height / 2 };
  const tc = { x: toCard.x + toCard.width / 2, y: toCard.y + toCard.height / 2 };
  const dx = tc.x - fc.x;
  const dy = tc.y - fc.y;

  let from: Point2D;
  let to: Point2D;
  let c1: Point2D;
  let c2: Point2D;

  if (Math.abs(dx) >= Math.abs(dy)) {
    const dir = dx >= 0 ? 1 : -1;
    from = { x: fc.x + (dir * fromCard.width) / 2, y: fc.y };
    to = { x: tc.x - (dir * toCard.width) / 2, y: tc.y };
    const curve = Math.max(48, Math.abs(to.x - from.x) * 0.42);
    c1 = { x: from.x + dir * curve, y: from.y };
    c2 = { x: to.x - dir * curve, y: to.y };
  } else {
    const dir = dy >= 0 ? 1 : -1;
    from = { x: fc.x, y: fc.y + (dir * fromCard.height) / 2 };
    to = { x: tc.x, y: tc.y - (dir * toCard.height) / 2 };
    const curve = Math.max(48, Math.abs(to.y - from.y) * 0.42);
    c1 = { x: from.x, y: from.y + dir * curve };
    c2 = { x: to.x, y: to.y - dir * curve };
  }

  const midpoint: Point2D = {
    x: 0.125 * from.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * to.x,
    y: 0.125 * from.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * to.y,
  };

  const path = `M ${String(Math.round(from.x))} ${String(Math.round(from.y))} C ${String(Math.round(c1.x))} ${String(Math.round(c1.y))}, ${String(Math.round(c2.x))} ${String(Math.round(c2.y))}, ${String(Math.round(to.x))} ${String(Math.round(to.y))}`;
  return { from, to, midpoint, path };
}

/* ── Frame-to-Spec Exporter (FEAT-24 → Agent Studio) ────────────────────── */

export interface FrameSpecExport {
  title: string;
  markdown: string;
  cardIds: string[];
  linkedNodeIds: string[];
  referencePaths: string[];
}

/**
 * Compile all cards and internal connectors inside a titled spatial Frame into
 * a crisp Markdown spec ready to launch in Agent Studio.
 */
export function exportFrameToSpec(
  frame: CanvasFrame,
  board: Pick<CanvasBoard, 'cards' | 'connectors'>,
  nodesById?: ReadonlyMap<string, BrainNode>,
): FrameSpecExport {
  const contained = cardsInFrame(frame, board.cards).sort((a, b) => a.y - b.y || a.x - b.x);
  const containedIds = new Set(contained.map((c) => c.id));
  const cardById = new Map(contained.map((c) => [c.id, c]));

  const linkedNodeIds: string[] = [];
  const referencePaths: string[] = [];

  const lines: string[] = [
    `# Spec: ${frame.title}`,
    '',
    `Exported from Spatial Canvas frame (${String(contained.length)} ${contained.length === 1 ? 'card' : 'cards'}).`,
    '',
  ];

  if (contained.length > 0) {
    lines.push('## Context Cards');
    for (const card of contained) {
      if (card.kind === 'node' && card.nodeId) {
        linkedNodeIds.push(card.nodeId);
        const live = nodesById?.get(card.nodeId);
        const heading = live?.title ?? card.title;
        lines.push(`### [[${heading}]] (${live?.type ?? 'node'})`);
        if (live?.summary) lines.push(live.summary);
        else if (card.body) lines.push(card.body);
        if (live?.body) {
          lines.push(live.body.slice(0, 600));
        }
        lines.push('');
      } else if (card.kind === 'reference') {
        const refTarget = card.refPath
          ? card.refLine
            ? `${card.refPath}:${String(card.refLine)}`
            : card.refPath
          : card.title;
        if (card.refPath) referencePaths.push(refTarget);
        lines.push(`### Reference: ${card.title}`);
        lines.push(`- Target: \`${refTarget}\``);
        if (card.body) lines.push(`- Notes: ${card.body}`);
        lines.push('');
      } else if (card.kind === 'agent_run') {
        lines.push(`### Agent Run: ${card.title}`);
        if (card.runStatus) lines.push(`- Status: ${card.runStatus}`);
        if (card.body) lines.push(card.body);
        lines.push('');
      } else {
        lines.push(`### Note: ${card.title || 'Sticky Note'}`);
        if (card.body) lines.push(card.body);
        lines.push('');
      }
    }
  }

  const internalConnectors = board.connectors.filter(
    (conn) => containedIds.has(conn.fromCardId) && containedIds.has(conn.toCardId),
  );
  if (internalConnectors.length > 0) {
    lines.push('## Relationships');
    for (const conn of internalConnectors) {
      const fromTitle = cardById.get(conn.fromCardId)?.title ?? conn.fromCardId;
      const toTitle = cardById.get(conn.toCardId)?.title ?? conn.toCardId;
      const label = conn.label ?? conn.rel ?? 'connects to';
      lines.push(`- ${fromTitle} — *${label}* → ${toTitle}`);
    }
    lines.push('');
  }

  return {
    title: frame.title,
    markdown: lines.join('\n').trim(),
    cardIds: contained.map((c) => c.id),
    linkedNodeIds,
    referencePaths,
  };
}
