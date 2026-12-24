import { describe, expect, it } from 'vitest';

import { buildGarden, fruitRadius } from '@/core/domain/garden';
import { AREA_IDS, type AreaId, type BrainNode } from '@/types/node';

const day = 86_400_000;
const t0 = Date.UTC(2025, 0, 1);

/** A node with only the fields the garden reads; the rest are plausible. */
function node(id: string, over: Partial<BrainNode> = {}): BrainNode {
  return {
    id,
    type: 'note',
    title: id,
    areas: ['admin'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: new Date(t0) as unknown as BrainNode['createdAt'],
    updatedAt: new Date(t0) as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

/** `count` nodes in one area, one per day. */
function crop(area: AreaId, count: number, offset = 0): BrainNode[] {
  return Array.from({ length: count }, (_, i) =>
    node(`${area}-${String(i)}`, {
      areas: [area],
      createdAt: new Date(t0 + (offset + i) * day) as unknown as BrainNode['createdAt'],
    }),
  );
}

describe('buildGarden', () => {
  it('hangs every node on the tree, however full the area', () => {
    for (const count of [1, 7, 60, 400]) {
      const garden = buildGarden(crop('research', count));
      expect(garden.total).toBe(count);
      const ids = new Set(garden.plots.flatMap((p) => p.fruit.map((f) => f.id)));
      expect(ids.size, `${String(count)} nodes`).toBe(count);
    }
  });

  it('draws the same garden twice — the shape is a fact about the data', () => {
    const nodes = [...crop('research', 12), ...crop('health', 5)];
    expect(buildGarden(nodes)).toEqual(buildGarden(nodes));
    // And the order the nodes arrive in is not part of the data.
    expect(buildGarden([...nodes].reverse())).toEqual(buildGarden(nodes));
  });

  it('keeps one area’s tree out of another area’s business', () => {
    const research = crop('research', 12);
    const before = buildGarden(research).plots[0];
    const after = buildGarden([...research, ...crop('health', 30)]).plots[0];
    // Same tree, standing in the same place: research is first in AREA_IDS, so
    // packing cannot have moved it either.
    expect(after?.branches).toEqual(before?.branches);
    expect(after?.fruit).toEqual(before?.fruit);
  });

  it('never sprouts a branch before the wood that carries it', () => {
    const garden = buildGarden([...crop('research', 40), ...crop('craft', 9, 200)]);
    for (const plot of garden.plots) {
      for (const branch of plot.branches) {
        expect(Number.isFinite(branch.at)).toBe(true);
        if (branch.parent < 0) continue;
        const parent = plot.branches[branch.parent];
        expect(parent).toBeDefined();
        expect(branch.at).toBeGreaterThanOrEqual(parent?.at ?? 0);
      }
    }
  });

  it('grows outward in time — the oldest node sits nearest the trunk', () => {
    const plot = buildGarden(crop('research', 24)).plots[0];
    const first = plot?.fruit.find((f) => f.id === 'research-0');
    const last = plot?.fruit.find((f) => f.id === 'research-23');
    // y is negative upward, so the older fruit hangs lower.
    expect(first?.y).toBeGreaterThan(last?.y ?? 0);
  });

  it('stands the trees apart rather than through each other', () => {
    const garden = buildGarden([
      ...crop('research', 20),
      ...crop('health', 14),
      ...crop('craft', 6),
    ]);
    expect(garden.plots).toHaveLength(3);
    // Only within a terrace: two trees on different ground lines are free to
    // stand at the same x.
    const rows = new Map<number, number>();
    for (const plot of garden.plots) {
      const left = Math.min(...plot.branches.map((b) => Math.min(b.x1, b.x2)));
      const right = Math.max(...plot.branches.map((b) => Math.max(b.x1, b.x2)));
      expect(left).toBeGreaterThan(rows.get(plot.y) ?? -Infinity);
      rows.set(plot.y, right);
    }
  });

  it('terraces a wide garden and keeps a small one on one line', () => {
    const small = buildGarden([...crop('research', 4), ...crop('health', 3)]);
    expect(small.rows).toHaveLength(1);
    expect(new Set(small.plots.map((p) => p.y)).size).toBe(1);

    const big = buildGarden(
      AREA_IDS.flatMap((area, i) => crop(area, 12 + i * 4)),
    );
    expect(big.rows.length).toBeGreaterThan(1);
    // Every tree stands on a terrace the model declares.
    const grounds = new Set(big.rows.map((r) => r.y));
    for (const plot of big.plots) expect(grounds.has(plot.y)).toBe(true);
    // And the whole thing is roughly screen-shaped rather than a strip.
    const w = big.bounds.maxX - big.bounds.minX;
    const h = big.bounds.maxY - big.bounds.minY;
    expect(w / h).toBeLessThan(4);
  });

  it('plants in AREA_IDS order and skips the empty areas', () => {
    const garden = buildGarden([...crop('people', 3), ...crop('learning', 3)]);
    expect(garden.plots.map((p) => p.area)).toEqual(['learning', 'people']);
  });

  it('spans every date, and treats an undated node as always having been there', () => {
    const garden = buildGarden([
      ...crop('research', 5),
      node('undated', {
        areas: ['research'],
        createdAt: undefined as unknown as BrainNode['createdAt'],
        updatedAt: undefined as unknown as BrainNode['updatedAt'],
      }),
    ]);
    expect(garden.total).toBe(6);
    expect(garden.range.from).toBe(t0);
    expect(garden.range.to).toBe(t0 + 4 * day);
    const undated = garden.plots[0]?.fruit.find((f) => f.id === 'undated');
    expect(undated?.at).toBe(t0);
  });

  it('leaves room round the edge so fit-to-view cannot crop a fruit', () => {
    const garden = buildGarden(crop('research', 30));
    const plot = garden.plots[0];
    for (const f of plot?.fruit ?? []) {
      expect(f.x - f.r).toBeGreaterThan(garden.bounds.minX);
      expect(f.y - f.r).toBeGreaterThan(garden.bounds.minY);
    }
  });

  it('grows an empty garden without throwing', () => {
    const garden = buildGarden([]);
    expect(garden.plots).toHaveLength(0);
    expect(garden.total).toBe(0);
    expect(garden.range.to).toBeGreaterThan(garden.range.from);
  });
});

describe('fruitRadius', () => {
  it('sizes by degree, and caps so a hub does not eat the canopy', () => {
    expect(fruitRadius(0)).toBeLessThan(fruitRadius(4));
    expect(fruitRadius(4)).toBeLessThan(fruitRadius(20));
    expect(fruitRadius(400)).toBe(fruitRadius(9000));
  });
});
