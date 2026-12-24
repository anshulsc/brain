import { describe, expect, it } from 'vitest';
import { defaultOrbBounds, draggedOrbBounds, fitOrbBounds, resizedOrbBounds } from './orbGeometry.js';

const area = { x: 0, y: 0, width: 1440, height: 900 };

describe('orb geometry', () => {
  it('starts inside the lower-right of the work area', () => {
    expect(defaultOrbBounds(area)).toEqual({ x: 1296, y: 708, width: 120, height: 120 });
  });

  it('expands around the orb and restores its collapsed position', () => {
    const collapsed = { x: 500, y: 100, width: 120, height: 120 };
    expect(resizedOrbBounds(collapsed, 'expanded', area)).toEqual({ x: 360, y: 100, width: 400, height: 532 });
    expect(resizedOrbBounds(collapsed, 'compact', area)).toEqual({ x: 360, y: 100, width: 400, height: 364 });
    expect(resizedOrbBounds(collapsed, 'collapsed', area)).toEqual(collapsed);
  });

  it('keeps the expanded cloud on the current display', () => {
    const expanded = resizedOrbBounds(defaultOrbBounds(area), 'expanded', area);
    expect(expanded.x + expanded.width).toBeLessThanOrEqual(area.width);
    expect(expanded.y + expanded.height).toBeLessThanOrEqual(area.height);
    expect(fitOrbBounds({ x: -100, y: 9999, width: 88, height: 88 }, area)).toEqual({ x: 0, y: 812, width: 88, height: 88 });
  });

  it('drags from any pointer position while keeping a visible handle', () => {
    const origin = { x: 500, y: 100, width: 88, height: 88 };
    expect(draggedOrbBounds(origin, { x: 600, y: 150 }, { x: 900, y: 400 }, area)).toMatchObject({ x: 800, y: 350 });
    expect(draggedOrbBounds(origin, { x: 600, y: 150 }, { x: -5000, y: 3000 }, area)).toMatchObject({ x: -40, y: 852 });
    expect(draggedOrbBounds(origin, { x: 600, y: 150 }, { x: 5000, y: -5000 }, area)).toMatchObject({ x: 1392, y: 0 });
  });
});
