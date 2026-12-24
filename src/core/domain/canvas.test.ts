import { describe, expect, it } from 'vitest';

import {
  MAX_ZOOM,
  MIN_ZOOM,
  cardsInFrame,
  cardsInMarquee,
  clampZoom,
  connectorGeometry,
  createEmptyBoard,
  exportFrameToSpec,
  fitViewportToBoard,
  hitTestCard,
  parseCanvasBoard,
  screenToWorld,
  serializeCanvasBoard,
  snapCoordinate,
  worldToScreen,
  zoomAroundPoint,
  type CanvasCard,
  type CanvasFrame,
} from '@/core/domain/canvas';
import type { BrainNode } from '@/types/node';

const stamp = new Date('2026-08-16T12:00:00Z');

function makeCard(over: Partial<CanvasCard> = {}): CanvasCard {
  return {
    id: 'c1',
    kind: 'sticky',
    x: 100,
    y: 100,
    width: 240,
    height: 140,
    title: 'Card 1',
    ...over,
  };
}

describe('canvas schema & math', () => {
  it('roundtrips a board cleanly through Zod serialization and rejects malformed payloads', () => {
    const board = createEmptyBoard('board-1', 'Architecture Map');
    board.cards.push(makeCard({ id: 'c1', kind: 'node', nodeId: 'n1', title: 'Graph Engine', area: 'craft' }));
    board.frames.push({ id: 'f1', title: 'Wave D', x: 40, y: 40, width: 600, height: 400, area: 'research' });
    board.connectors.push({ id: 'e1', fromCardId: 'c1', toCardId: 'c1', label: 'self', rel: 'relates_to' });

    const json = serializeCanvasBoard(board);
    const parsed = parseCanvasBoard(json);
    expect(parsed).toEqual(board);
    expect(parseCanvasBoard('{invalid')).toBeNull();
    expect(parseCanvasBoard({ version: 999 })).toBeNull();
  });

  it('transforms screen/world coordinates and anchors zoom around the pointer', () => {
    const vp = { x: 120, y: -40, zoom: 1.5 };
    const world = screenToWorld({ x: 420, y: 260 }, vp);
    expect(world).toEqual({ x: 200, y: 200 });
    expect(worldToScreen(world, vp)).toEqual({ x: 420, y: 260 });

    const zoomed = zoomAroundPoint(vp, { x: 420, y: 260 }, 2.0);
    const worldAfter = screenToWorld({ x: 420, y: 260 }, zoomed);
    expect(worldAfter.x).toBeCloseTo(200, 4);
    expect(worldAfter.y).toBeCloseTo(200, 4);

    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(10)).toBe(MAX_ZOOM);
    expect(snapCoordinate(37, 24, true)).toBe(48);
    expect(snapCoordinate(37, 24, false)).toBe(37);
  });

  it('hit-tests top-most card, computes marquee/frame membership, connector Bezier, and fit viewport', () => {
    const back = makeCard({ id: 'back', x: 0, y: 0, width: 200, height: 120, zIndex: 1 });
    const front = makeCard({ id: 'front', x: 80, y: 40, width: 200, height: 120, zIndex: 5 });
    const far = makeCard({ id: 'far', x: 800, y: 600, width: 200, height: 120, zIndex: 2 });

    expect(hitTestCard({ x: 100, y: 60 }, [back, front, far])?.id).toBe('front');
    expect(hitTestCard({ x: 10, y: 10 }, [back, front, far])?.id).toBe('back');
    expect(hitTestCard({ x: 500, y: 500 }, [back, front, far])).toBeNull();

    expect(cardsInMarquee({ x: 300, y: 200, width: -250, height: -180 }, [back, front, far]).map((c) => c.id)).toEqual([
      'back',
      'front',
    ]);

    const geom = connectorGeometry(back, far);
    expect(geom.path.startsWith('M ')).toBe(true);
    expect(geom.path).toContain(' C ');

    const fit = fitViewportToBoard({ cards: [back, far], frames: [] }, { width: 1000, height: 800 });
    expect(fit.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
    expect(fit.zoom).toBeLessThanOrEqual(MAX_ZOOM);
  });

  it('exports a titled frame and its contained cards/connectors into an Agent Studio spec', () => {
    const frame: CanvasFrame = {
      id: 'f1',
      title: 'Hybrid Search Implementation',
      x: 0,
      y: 0,
      width: 700,
      height: 500,
    };
    const cNode = makeCard({ id: 'c-node', kind: 'node', nodeId: 'n-search', x: 40, y: 60, title: 'Search Engine' });
    const cRef = makeCard({
      id: 'c-ref',
      kind: 'reference',
      x: 340,
      y: 60,
      title: 'BM25 module',
      refPath: 'src/core/domain/search.ts',
      refLine: 42,
      body: 'Tune field weights',
    });
    const cOut = makeCard({ id: 'c-out', kind: 'sticky', x: 900, y: 900, title: 'Outside' });

    const nodesById = new Map<string, BrainNode>([
      [
        'n-search',
        {
          id: 'n-search',
          type: 'project',
          title: 'Unified Hybrid Search',
          summary: 'BM25 + TF-IDF cosine similarity',
          areas: ['craft'],
          tags: [],
          fields: {},
          pinned: false,
          archived: false,
          createdAt: stamp as unknown as BrainNode['createdAt'],
          updatedAt: stamp as unknown as BrainNode['updatedAt'],
        },
      ],
    ]);

    expect(cardsInFrame(frame, [cNode, cRef, cOut]).map((c) => c.id)).toEqual(['c-node', 'c-ref']);

    const exported = exportFrameToSpec(
      frame,
      {
        cards: [cNode, cRef, cOut],
        connectors: [{ id: 'conn-1', fromCardId: 'c-node', toCardId: 'c-ref', label: 'implemented in' }],
      },
      nodesById,
    );

    expect(exported.title).toBe('Hybrid Search Implementation');
    expect(exported.linkedNodeIds).toEqual(['n-search']);
    expect(exported.referencePaths).toEqual(['src/core/domain/search.ts:42']);
    expect(exported.markdown).toContain('# Spec: Hybrid Search Implementation');
    expect(exported.markdown).toContain('[[Unified Hybrid Search]]');
    expect(exported.markdown).toContain('`src/core/domain/search.ts:42`');
    expect(exported.markdown).toContain('implemented in');
    expect(exported.markdown).not.toContain('Outside');
  });
});
